import type { Table } from 'dexie';
import type { SyncQueueItem } from '../contracts.ts';
import {
  ENTITY_TABLE_MAP,
  getActiveDb,
  getDbForUser,
  type SchoolHubDexieDatabase,
} from '../database/webDb.ts';

const DEFAULT_BASE_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 60_000;
const DEFAULT_MAX_RETRIES = 5;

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

export class SyncOutboxManager {
  /**
   * Returns ready-to-push pending operations strictly owned by `userId`,
   * ordered by monotonic local `seq` rather than the device clock.
   *
   * Per-entity FIFO ordering guarantee (A4):
   * If an earlier operation (lower `seq`) for the same `entity_type + entity_id`
   * is still `pending`, `processing`, `failed`, or waiting for backoff retry,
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
        // Earlier op is still processing or failed — block subsequent ops for this entity
        blockedEntities.add(entityKey);
        continue;
      }

      if (item.next_retry_at) {
        const retryAtMs = Date.parse(item.next_retry_at);
        if (!Number.isNaN(retryAtMs) && retryAtMs > nowMs) {
          // Earlier op is waiting for backoff retry — block subsequent ops for this entity
          blockedEntities.add(entityKey);
          continue;
        }
      }

      ready.push(item);
      // Only return the earliest ready operation per entity per batch so ordering is strictly preserved
      blockedEntities.add(entityKey);
    }

    return ready;
  }

  /**
   * Compare-and-set transition: `pending` -> `processing`.
   * Returns `true` if the transition succeeded, or `false` if the operation
   * is missing or no longer in `pending` state.
   */
  async markProcessing(operationId: string, userId?: string): Promise<boolean> {
    const db = resolveDb(userId);
    return await db.transaction('rw', db.sync_queue, async () => {
      const item = await db.sync_queue.get(operationId);
      if (!item || item.status !== 'pending') {
        return false;
      }
      await db.sync_queue.update(operationId, { status: 'processing' });
      return true;
    });
  }

  async markCompleted(operationId: string, userId?: string): Promise<void> {
    const db = resolveDb(userId);
    await db.sync_queue.delete(operationId);
  }

  /**
   * Resets an operation back to `pending` WITHOUT incrementing `retry_count`
   * (used for offline/network interruptions, 401 session pause, and account switches).
   */
  async resetToPending(
    operationId: string,
    errorMessage?: string,
    userId?: string,
  ): Promise<void> {
    const db = resolveDb(userId);
    await db.sync_queue.update(operationId, {
      status: 'pending',
      error_message: errorMessage ?? null,
    });
  }

  /**
   * Resets any stuck `processing` operations owned by `userId` back to `pending`.
   * Called both when leaving a user session and when authenticating a user on startup.
   */
  async pauseProcessingOperationsForUser(userId: string): Promise<number> {
    if (!userId.trim()) {
      return 0;
    }
    const db = getDbForUser(userId);
    const items = await db.sync_queue
      .where('owner_user_id')
      .equals(userId)
      .toArray();

    const stuck = items.filter((item) => item.status === 'processing');
    await Promise.all(
      stuck.map((item) =>
        db.sync_queue.update(item.operation_id, {
          status: 'pending',
        }),
      ),
    );
    return stuck.length;
  }

  /**
   * Records a failed push attempt. Uses exponential backoff with ±20% jitter,
   * capped at `60_000`ms. Transitions to permanent `failed` when `fatal` is true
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
      const delayMs = Math.min(Math.round(rawDelayMs * jitterFactor), MAX_BACKOFF_MS);
      nextRetryAt = new Date(Date.now() + delayMs).toISOString();
    }

    await db.sync_queue.update(operationId, {
      status,
      retry_count: retryCount,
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
        next_retry_at: null,
        error_message: null,
      });
    }
    return true;
  }

  async discardFailedOperation(
    userId: string,
    operationId: string,
  ): Promise<{ discarded: boolean; reverted: boolean }> {
    if (!userId.trim()) {
      return { discarded: false, reverted: false };
    }
    const db = getDbForUser(userId);
    const item = await db.sync_queue.get(operationId);
    if (!item || item.owner_user_id !== userId) {
      return { discarded: false, reverted: false };
    }

    const tableName = ENTITY_TABLE_MAP[item.entity_type];
    let reverted = false;

    if (tableName) {
      const table = db[tableName] as unknown as Table<Record<string, unknown>, string>;
      await db.transaction('rw', [table, db.sync_queue], async () => {
        await db.sync_queue.delete(operationId);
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
      });
    } else {
      await db.sync_queue.delete(operationId);
    }

    return { discarded: true, reverted };
  }

  async getQueueStats(userId: string): Promise<{
    pending: number;
    failed: number;
    processing: number;
  }> {
    if (!userId.trim()) {
      return { pending: 0, failed: 0, processing: 0 };
    }
    const db = getDbForUser(userId);
    const all = await db.sync_queue.where('owner_user_id').equals(userId).toArray();

    return {
      pending: all.filter((i) => i.status === 'pending').length,
      failed: all.filter((i) => i.status === 'failed').length,
      processing: all.filter((i) => i.status === 'processing').length,
    };
  }
}

export const syncOutboxManager = new SyncOutboxManager();
