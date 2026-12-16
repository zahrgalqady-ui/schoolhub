import type { Table } from 'dexie';
import type { OperationType, SyncQueueItem } from '../contracts.ts';
import {
  ENTITY_TABLE_MAP,
  getActiveDb,
  getDbForUser,
  type SchoolHubDexieDatabase,
} from '../database/webDb.ts';

const DEFAULT_BASE_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 60_000;
const DEFAULT_MAX_RETRIES = 5;
export const DEFAULT_STALE_PROCESSING_THRESHOLD_MS = 2 * 60 * 1000; // 2 minutes

function resolveDb(userId?: string): SchoolHubDexieDatabase {
  return userId?.trim() ? getDbForUser(userId) : getActiveDb();
}

function compareBySeq(a: SyncQueueItem, b: SyncQueueItem): number {
  const seqA = typeof a.seq === 'number' ? a.seq : 0;
  const seqB = typeof b.seq === 'number' ? b.seq : 0;
  if (seqA !== seqB) {
    return seqA - seqB;
  }
  return a.operation_id.localeCompare(b.operation_id);
}

/**
 * Coalesces multiple queued operations for the same entity after an inbound 3-way merge (R4).
 * - `INSERT + UPDATE... => INSERT`
 * - `UPDATE + UPDATE... => UPDATE`
 * Keeps the earliest `seq`, rewrites `payload`, `base_version`, and `base_payload`,
 * and deletes the remaining superseded operations.
 * Caller MUST invoke inside an active rw transaction covering `db.sync_queue`.
 */
export async function coalesceQueuedEntityOperations(
  db: SchoolHubDexieDatabase,
  queuedForEntity: SyncQueueItem[],
  mergedPayload: Record<string, unknown>,
  remoteVersion: number,
  remotePayload: Record<string, unknown>,
): Promise<SyncQueueItem | null> {
  if (queuedForEntity.length === 0) {
    return null;
  }

  const sorted = [...queuedForEntity].sort(compareBySeq);
  const earliest = sorted[0];
  const hasRestore = sorted.some((op) => op.operation_type === 'RESTORE');
  if (hasRestore) {
    throw new Error(
      'Local RESTORE operations are forbidden; restore must be explicitly authorized online by the server.',
    );
  }
  const hasArchive = sorted.some((op) => op.operation_type === 'ARCHIVE');
  const hasDelete = sorted.some((op) => op.operation_type === 'DELETE');
  const hasInsert = sorted.some((op) => op.operation_type === 'INSERT');
  const coalescedType: OperationType = hasArchive
    ? 'ARCHIVE'
    : hasDelete
      ? 'DELETE'
      : hasInsert
        ? 'INSERT'
        : 'UPDATE';

  const updated: SyncQueueItem = {
    ...earliest,
    operation_type: coalescedType,
    payload: JSON.stringify(mergedPayload),
    base_version: remoteVersion,
    base_payload: JSON.stringify(remotePayload),
  };

  await db.sync_queue.put(updated);
  for (let i = 1; i < sorted.length; i += 1) {
    await db.sync_queue.delete(sorted[i].operation_id);
  }
  return updated;
}

export class SyncOutboxManager {
  /**
   * Returns ready-to-push pending operations strictly owned by `userId`,
   * ordered by monotonic local `seq` rather than the device clock.
   *
   * Per-entity FIFO ordering guarantee:
   * If an earlier operation (lower `seq`) for the same `entity_type + entity_id`
   * is `pending` (waiting retry), `processing`, `failed`, or `blocked` (conflict),
   * later operations for that entity are held back and NOT returned.
   */
  async getPendingOperationsForUser(
    userId: string,
    nowIso: string = new Date().toISOString(),
  ): Promise<SyncQueueItem[]> {
    if (!userId.trim()) {
      return [];
    }
    const db = getDbForUser(userId);
    const nowMs = Date.parse(nowIso);
    const allUserItems = await db.sync_queue
      .where('owner_user_id')
      .equals(userId)
      .toArray();

    allUserItems.sort(compareBySeq);

    const blockedEntities = new Set<string>();
    const ready: SyncQueueItem[] = [];

    for (const item of allUserItems) {
      const entityKey = `${item.entity_type}::${item.entity_id}`;

      if (blockedEntities.has(entityKey)) {
        continue;
      }

      if (item.status !== 'pending') {
        // Earlier op is processing, failed, or blocked (conflict) — block subsequent ops
        blockedEntities.add(entityKey);
        continue;
      }

      if (item.next_retry_at) {
        const retryAtMs = Date.parse(item.next_retry_at);
        if (!Number.isNaN(retryAtMs) && retryAtMs > nowMs) {
          // Earlier op is waiting for backoff retry — block subsequent ops
          blockedEntities.add(entityKey);
          continue;
        }
      }

      ready.push(item);
      // Only return the earliest ready operation per entity per batch
      blockedEntities.add(entityKey);
    }

    return ready;
  }

  /**
   * Compare-and-set transition: `pending` -> `processing`.
   * Records `processing_started_at` so stale locks from crashed tabs can be detected (R5).
   */
  async markProcessing(
    operationId: string,
    userId?: string,
    nowIso: string = new Date().toISOString(),
  ): Promise<boolean> {
    const db = resolveDb(userId);
    return await db.transaction('rw', db.sync_queue, async () => {
      const item = await db.sync_queue.get(operationId);
      if (!item || item.status !== 'pending') {
        return false;
      }
      await db.sync_queue.update(operationId, {
        status: 'processing',
        processing_started_at: nowIso,
      });
      return true;
    });
  }

  async markCompleted(operationId: string, userId?: string): Promise<void> {
    const db = resolveDb(userId);
    await db.sync_queue.delete(operationId);
  }

  /**
   * Resets an operation back to `pending` WITHOUT incrementing `retry_count`
   * (used for offline interruptions, 401 session pause, and local ack failures).
   */
  async resetToPending(
    operationId: string,
    errorMessage?: string,
    userId?: string,
  ): Promise<void> {
    const db = resolveDb(userId);
    await db.sync_queue.update(operationId, {
      status: 'pending',
      processing_started_at: null,
      error_message: errorMessage ?? null,
    });
  }

  /**
   * Resets `processing` operations owned by `userId` that are older than
   * `staleThresholdMs` (default 2 minutes) so another live tab's in-flight
   * operations are never stolen (R5).
   */
  async pauseProcessingOperationsForUser(
    userId: string,
    options?: { staleThresholdMs?: number; nowMs?: number },
  ): Promise<number> {
    if (!userId.trim()) {
      return 0;
    }
    const staleThresholdMs =
      options?.staleThresholdMs ?? DEFAULT_STALE_PROCESSING_THRESHOLD_MS;
    const nowMs = options?.nowMs ?? Date.now();
    const db = getDbForUser(userId);
    const items = await db.sync_queue
      .where('owner_user_id')
      .equals(userId)
      .toArray();

    const stuck = items.filter((item) => {
      if (item.status !== 'processing') return false;
      if (staleThresholdMs <= 0) return true;
      if (!item.processing_started_at) return true;
      const startedMs = Date.parse(item.processing_started_at);
      if (Number.isNaN(startedMs)) return true;
      return nowMs - startedMs >= staleThresholdMs;
    });

    await Promise.all(
      stuck.map((item) =>
        db.sync_queue.update(item.operation_id, {
          status: 'pending',
          processing_started_at: null,
        }),
      ),
    );
    return stuck.length;
  }

  /**
   * Marks all queued operations for an entity as `blocked` (R1).
   * Must be used inside or outside a transaction when a conflict is recorded.
   */
  async blockOperationsForEntity(
    userId: string,
    entityType: string,
    entityId: string,
    errorMessage?: string,
  ): Promise<number> {
    if (!userId.trim()) return 0;
    const db = getDbForUser(userId);
    const items = await db.sync_queue
      .where('[entity_type+entity_id]')
      .equals([entityType, entityId])
      .toArray();
    for (const item of items) {
      await db.sync_queue.update(item.operation_id, {
        status: 'blocked',
        processing_started_at: null,
        ...(errorMessage ? { error_message: errorMessage } : {}),
      });
    }
    return items.length;
  }

  /**
   * Records a failed push attempt. Uses exponential backoff with ±20% jitter,
   * capped at `60_000`ms, and respects server-provided `retryAfterMs` (HTTP 429)
   * as a minimum delay. Transitions to permanent `failed` when `fatal` is true
   * or `retryCount >= maxRetries`.
   */
  async markFailed(
    operationId: string,
    errorMessage: string,
    options?: {
      baseBackoffMs?: number;
      maxRetries?: number;
      fatal?: boolean;
      userId?: string;
      jitterFn?: () => number;
      retryAfterMs?: number;
    },
  ): Promise<{ status: 'pending' | 'failed'; retryCount: number; nextRetryAt: string | null }> {
    const db = resolveDb(options?.userId);
    const item = await db.sync_queue.get(operationId);
    if (!item) {
      return { status: 'failed', retryCount: 0, nextRetryAt: null };
    }

    const maxRetries = options?.maxRetries ?? DEFAULT_MAX_RETRIES;
    const baseBackoffMs = options?.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS;
    const retryCount = (item.retry_count || 0) + 1;
    const isPermanent = Boolean(options?.fatal) || retryCount >= maxRetries;
    const status: 'pending' | 'failed' = isPermanent ? 'failed' : 'pending';

    let nextRetryAt: string | null = null;
    if (!isPermanent) {
      const rawDelayMs = Math.min(
        baseBackoffMs * Math.pow(2, Math.max(0, retryCount - 1)),
        MAX_BACKOFF_MS,
      );
      const rand = options?.jitterFn ? options.jitterFn() : Math.random();
      const jitterFactor = 0.8 + Math.max(0, Math.min(1, rand)) * 0.4; // [0.8, 1.2] = ±20%
      const jitteredDelayMs = Math.min(Math.round(rawDelayMs * jitterFactor), MAX_BACKOFF_MS);
      const minRetryAfter =
        typeof options?.retryAfterMs === 'number' && options.retryAfterMs > 0
          ? options.retryAfterMs
          : 0;
      const delayMs = Math.max(jitteredDelayMs, minRetryAfter);
      nextRetryAt = new Date(Date.now() + delayMs).toISOString();
    }

    await db.sync_queue.update(operationId, {
      status,
      retry_count: retryCount,
      processing_started_at: null,
      error_message: errorMessage,
      next_retry_at: nextRetryAt,
    });

    return { status, retryCount, nextRetryAt };
  }

  async getFailedOperationsForUser(userId: string): Promise<SyncQueueItem[]> {
    if (!userId.trim()) {
      return [];
    }
    const db = getDbForUser(userId);
    const items = await db.sync_queue
      .where('owner_user_id')
      .equals(userId)
      .toArray();
    return items.filter((item) => item.status === 'failed').sort(compareBySeq);
  }

  async retryFailedOperation(userId: string, operationId: string): Promise<boolean> {
    if (!userId.trim()) {
      return false;
    }
    const db = getDbForUser(userId);
    const item = await db.sync_queue.get(operationId);
    if (!item || item.owner_user_id !== userId || item.status !== 'failed') {
      return false;
    }

    const tableName = ENTITY_TABLE_MAP[item.entity_type];
    if (tableName) {
      const table = db[tableName] as unknown as Table<Record<string, unknown>, string>;
      await db.transaction('rw', [table, db.sync_queue], async () => {
        await db.sync_queue.update(operationId, {
          status: 'pending',
          retry_count: 0,
          processing_started_at: null,
          next_retry_at: null,
          error_message: null,
        });
        const localRecord = await table.get(item.entity_id);
        if (localRecord) {
          await table.update(item.entity_id, { sync_status: 'pending' });
        }
      });
    } else {
      await db.sync_queue.update(operationId, {
        status: 'pending',
        retry_count: 0,
        processing_started_at: null,
        next_retry_at: null,
        error_message: null,
      });
    }
    return true;
  }

  /**
   * R6: Discards a failed operation AND all later queued operations (higher `seq`)
   * for the same entity (since they depend on the discarded one), then reverts
   * the local record to `base_payload` (or removes it) when nothing remains.
   */
  async discardFailedOperation(
    userId: string,
    operationId: string,
  ): Promise<{ discarded: boolean; reverted: boolean; discardedCount: number }> {
    if (!userId.trim()) {
      return { discarded: false, reverted: false, discardedCount: 0 };
    }
    const db = getDbForUser(userId);
    const item = await db.sync_queue.get(operationId);
    if (!item || item.owner_user_id !== userId) {
      return { discarded: false, reverted: false, discardedCount: 0 };
    }

    const tableName = ENTITY_TABLE_MAP[item.entity_type];
    let reverted = false;
    let discardedCount = 0;

    const performDiscard = async () => {
      const entityOps = (
        await db.sync_queue
          .where('[entity_type+entity_id]')
          .equals([item.entity_type, item.entity_id])
          .toArray()
      ).sort(compareBySeq);

      const toDelete = entityOps.filter((op) => op.seq >= item.seq);
      for (const op of toDelete) {
        await db.sync_queue.delete(op.operation_id);
        discardedCount += 1;
      }

      if (tableName) {
        const table = db[tableName] as unknown as Table<Record<string, unknown>, string>;
        const remaining = await db.sync_queue
          .where('[entity_type+entity_id]')
          .equals([item.entity_type, item.entity_id])
          .count();
        if (remaining === 0) {
          if (item.base_payload) {
            try {
              const baseRecord = JSON.parse(item.base_payload) as Record<string, unknown>;
              await table.put({
                ...baseRecord,
                sync_status: 'synced',
              });
              reverted = true;
            } catch {
              await table.update(item.entity_id, { sync_status: 'conflict' });
            }
          } else {
            await table.delete(item.entity_id);
            reverted = true;
          }
        }
      }
    };

    if (tableName) {
      const table = db[tableName] as unknown as Table<Record<string, unknown>, string>;
      await db.transaction('rw', [table, db.sync_queue], performDiscard);
    } else {
      await db.transaction('rw', [db.sync_queue], performDiscard);
    }

    return { discarded: true, reverted, discardedCount };
  }

  async getQueueStats(userId: string): Promise<{
    pending: number;
    failed: number;
    processing: number;
    blocked: number;
  }> {
    if (!userId.trim()) {
      return { pending: 0, failed: 0, processing: 0, blocked: 0 };
    }
    const db = getDbForUser(userId);
    const all = await db.sync_queue.where('owner_user_id').equals(userId).toArray();

    return {
      pending: all.filter((i) => i.status === 'pending').length,
      failed: all.filter((i) => i.status === 'failed').length,
      processing: all.filter((i) => i.status === 'processing').length,
      blocked: all.filter((i) => i.status === 'blocked').length,
    };
  }
}

export const syncOutboxManager = new SyncOutboxManager();
