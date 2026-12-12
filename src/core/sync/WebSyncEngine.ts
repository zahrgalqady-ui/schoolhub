import type { Table } from 'dexie';
import {
  UnsupportedEntityError,
  type OutboundPushResult,
  type SyncConflictRecord,
  type SyncQueueItem,
  type SyncTransport,
} from '../contracts.ts';
import {
  assertSupportedEntityType,
  deleteDbForUser,
  ENTITY_TABLE_MAP,
  getDbForUser,
  setActiveDbUser,
  type SchoolHubDexieDatabase,
} from '../database/webDb.ts';
import { conflictResolver } from './ConflictResolver.ts';
import { syncOutboxManager } from './SyncOutboxManager.ts';

export interface OutboundSyncSummary {
  attempted: number;
  synced: number;
  replayed: number;
  conflicts: number;
  retried: number;
  failed: number;
  pausedForAuth: boolean;
  pausedOffline: boolean;
}

export interface InboundSyncSummary {
  entityType: string;
  pagesFetched: number;
  applied: number;
  tombstonesApplied: number;
  skippedPendingLocal: number;
  conflictsRecorded: number;
  resolvedRemoteConflicts: number;
  removedLocally: number;
  cursor: string | null;
}

export interface LogoutResult {
  unsentCount: number;
  cleared: boolean;
}

export interface WebSyncEngineOptions {
  pageSize?: number;
  maxPagesPerRun?: number;
  baseBackoffMs?: number;
  maxRetries?: number;
  isOnline?: () => boolean;
}

function makeCursorKey(userId: string, entityType: string): string {
  return `${userId}::${entityType}`;
}

function defaultIsOnline(): boolean {
  if (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean') {
    return navigator.onLine;
  }
  return true;
}

function isNetworkError(error: unknown): boolean {
  if (!error) return false;
  if (error instanceof TypeError) return true;
  const msg = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  return (
    msg.includes('network') ||
    msg.includes('fetch') ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('offline') ||
    msg.includes('econnreset') ||
    msg.includes('econnrefused') ||
    msg.includes('enotfound') ||
    msg.includes('failed to fetch')
  );
}

function parseJsonSafe(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export class WebSyncEngine {
  private readonly transport: SyncTransport;
  private readonly pageSize: number;
  private readonly maxPagesPerRun: number;
  private readonly baseBackoffMs: number;
  private readonly maxRetries: number;
  private readonly isOnlineFn: () => boolean;
  private activeUserId: string | null = null;
  private syncEpoch = 0;
  private runChain: Promise<void> = Promise.resolve();
  private onlineListener: (() => void) | null = null;

  constructor(transport: SyncTransport, options?: WebSyncEngineOptions) {
    this.transport = transport;
    this.pageSize = options?.pageSize ?? 50;
    this.maxPagesPerRun = options?.maxPagesPerRun ?? 20;
    this.baseBackoffMs = options?.baseBackoffMs ?? 1000;
    this.maxRetries = options?.maxRetries ?? 5;
    this.isOnlineFn = options?.isOnline ?? defaultIsOnline;
  }

  /**
   * Serializes sync runs through a promise-based mutex so `runOutboundSync`,
   * `runInboundSync`, and `performFullSyncRecovery` never execute concurrently.
   */
  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.runChain.then(fn, fn);
    this.runChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /**
   * Attaches browser `online` listener to automatically resume outbound sync
   * after connectivity returns. Safe to call in Node.js (no-op when `window` is undefined).
   */
  startAutoSyncListeners(): void {
    if (typeof window === 'undefined' || this.onlineListener) {
      return;
    }
    this.onlineListener = () => {
      if (this.activeUserId) {
        void this.runOutboundSync();
      }
    };
    window.addEventListener('online', this.onlineListener);
  }

  stopAutoSyncListeners(): void {
    if (typeof window === 'undefined' || !this.onlineListener) {
      return;
    }
    window.removeEventListener('online', this.onlineListener);
    this.onlineListener = null;
  }

  /**
   * Switches the authoritative authenticated identity for synchronization.
   * - Opens the user's isolated Dexie database (`schoolhub_<userId>`), or the
   *   neutral DB when `userId` is `null`.
   * - Increments `syncEpoch` so any in-flight work from a previous account stops.
   * - Resets any stuck `processing` operations for BOTH the previous user and
   *   the newly authenticated user (crash/restart recovery — A1).
   */
  async setAuthenticatedUser(userId: string | null): Promise<void> {
    const previous = this.activeUserId;
    const normalized = userId?.trim() || null;

    if (previous !== normalized) {
      this.syncEpoch += 1;
      this.activeUserId = normalized;
    }

    if (previous && previous !== normalized) {
      await syncOutboxManager.pauseProcessingOperationsForUser(previous);
    }

    const db = setActiveDbUser(normalized);
    await db.open();

    if (normalized) {
      await syncOutboxManager.pauseProcessingOperationsForUser(normalized);
    }
  }

  /**
   * Logs out the current user safely (A9):
   * - If the user has unsent operations (`pending`, `processing`, or `failed`),
   *   preserves the user's database and returns `{ unsentCount, cleared: false }`
   *   so the UI can warn before discarding data.
   * - Otherwise deletes the user's local database and switches to neutral DB.
   */
  async logout(userId?: string): Promise<LogoutResult> {
    const targetUser = (userId ?? this.activeUserId)?.trim() || null;
    if (!targetUser) {
      await this.setAuthenticatedUser(null);
      return { unsentCount: 0, cleared: true };
    }

    const stats = await syncOutboxManager.getQueueStats(targetUser);
    const unsentCount = stats.pending + stats.processing + stats.failed;

    if (this.activeUserId === targetUser) {
      this.syncEpoch += 1;
      this.activeUserId = null;
      setActiveDbUser(null);
    }

    if (unsentCount > 0) {
      return { unsentCount, cleared: false };
    }

    await deleteDbForUser(targetUser);
    return { unsentCount: 0, cleared: true };
  }

  getActiveUserId(): string | null {
    return this.activeUserId;
  }

  /**
   * Phase 3.3 — Outbound Synchronization
   * Serialized via mutex; pushes ready operations strictly owned by active user.
   */
  async runOutboundSync(nowIso: string = new Date().toISOString()): Promise<OutboundSyncSummary> {
    return this.runSerialized(() => this.runOutboundSyncInternal(nowIso));
  }

  private async runOutboundSyncInternal(nowIso: string): Promise<OutboundSyncSummary> {
    const summary: OutboundSyncSummary = {
      attempted: 0,
      synced: 0,
      replayed: 0,
      conflicts: 0,
      retried: 0,
      failed: 0,
      pausedForAuth: false,
      pausedOffline: false,
    };

    const userId = this.activeUserId;
    if (!userId) {
      summary.pausedForAuth = true;
      return summary;
    }

    if (!this.isOnlineFn()) {
      summary.pausedOffline = true;
      return summary;
    }

    const startEpoch = this.syncEpoch;
    const pendingItems = await syncOutboxManager.getPendingOperationsForUser(userId, nowIso);

    for (const item of pendingItems) {
      if (this.syncEpoch !== startEpoch || this.activeUserId !== userId) {
        summary.pausedForAuth = true;
        break;
      }

      if (!this.isOnlineFn()) {
        summary.pausedOffline = true;
        break;
      }

      // Defensive double-check: never push an operation owned by another account
      if (item.owner_user_id !== userId) {
        continue;
      }

      // Compare-and-set transition (`pending` -> `processing`); skip if claimed elsewhere
      const claimed = await syncOutboxManager.markProcessing(item.operation_id, userId);
      if (!claimed) {
        continue;
      }

      summary.attempted += 1;

      let pushResult: OutboundPushResult;
      try {
        pushResult = await this.transport.pushOperation(userId, item);
      } catch (err) {
        if (!this.isOnlineFn() || isNetworkError(err)) {
          // Offline / network failure: do NOT consume retries, stop loop and wait for online
          await syncOutboxManager.resetToPending(item.operation_id, 'offline', userId);
          summary.pausedOffline = true;
          break;
        }
        const message = err instanceof Error ? err.message : 'Unexpected sync error';
        const outcome = await syncOutboxManager.markFailed(item.operation_id, message, {
          baseBackoffMs: this.baseBackoffMs,
          maxRetries: this.maxRetries,
          userId,
        });
        if (outcome.status === 'failed') {
          await this.markEntityStatus(userId, item.entity_type, item.entity_id, 'failed');
          summary.failed += 1;
        } else {
          summary.retried += 1;
        }
        continue;
      }

      // If account switched while request was in flight, leave item safely for original owner
      if (this.syncEpoch !== startEpoch || this.activeUserId !== userId) {
        await syncOutboxManager.resetToPending(item.operation_id, undefined, userId);
        summary.pausedForAuth = true;
        break;
      }

      if (pushResult.status === 'ok') {
        await this.acknowledgeOutboundSuccess(userId, item, pushResult.serverRecord);
        summary.synced += 1;
        if (pushResult.replayed) {
          summary.replayed += 1;
        }
        continue;
      }

      if (pushResult.status === 'unauthorized') {
        // Session expired: preserve pending operation intact and pause sync
        await syncOutboxManager.resetToPending(
          item.operation_id,
          pushResult.errorMessage ?? 'Session expired',
          userId,
        );
        summary.pausedForAuth = true;
        break;
      }

      if (pushResult.status === 'conflict') {
        await this.recordConflict(
          userId,
          item,
          pushResult.serverRecord ?? null,
          pushResult.reason ?? 'idempotency_conflict',
        );
        await syncOutboxManager.markFailed(
          item.operation_id,
          pushResult.code ?? pushResult.errorMessage ?? 'Conflict detected during synchronization',
          { fatal: true, userId },
        );
        summary.conflicts += 1;
        continue;
      }

      if (pushResult.status === 'rejected') {
        const rejectionCode = pushResult.code ?? pushResult.errorMessage ?? 'rejected';
        await syncOutboxManager.markFailed(item.operation_id, rejectionCode, {
          fatal: true,
          userId,
        });
        await this.markEntityStatus(userId, item.entity_type, item.entity_id, 'failed');
        summary.failed += 1;
        continue;
      }

      if (pushResult.status === 'fatal_error') {
        await syncOutboxManager.markFailed(
          item.operation_id,
          pushResult.code ?? pushResult.errorMessage ?? 'Fatal server error',
          { fatal: true, userId },
        );
        await this.markEntityStatus(userId, item.entity_type, item.entity_id, 'failed');
        summary.failed += 1;
        continue;
      }

      // retryable_error (5xx / 429)
      const outcome = await syncOutboxManager.markFailed(
        item.operation_id,
        pushResult.errorMessage ?? 'Transient server error',
        {
          baseBackoffMs: this.baseBackoffMs,
          maxRetries: this.maxRetries,
          userId,
        },
      );
      if (outcome.status === 'failed') {
        await this.markEntityStatus(userId, item.entity_type, item.entity_id, 'failed');
        summary.failed += 1;
      } else {
        summary.retried += 1;
      }
    }

    return summary;
  }

  /**
   * Phase 3.4 — Incremental Inbound Synchronization with Pagination & Tombstones.
   * Serialized via mutex; throws `UnsupportedEntityError` for unmapped entities.
   */
  async runInboundSync(
    entityType: string,
    options?: { fullSync?: boolean },
  ): Promise<InboundSyncSummary> {
    return this.runSerialized(() => this.runInboundSyncInternal(entityType, options));
  }

  private async runInboundSyncInternal(
    entityType: string,
    options?: { fullSync?: boolean; unlimitedPages?: boolean; removeMissingAfterFullSync?: boolean },
  ): Promise<InboundSyncSummary> {
    const summary: InboundSyncSummary = {
      entityType,
      pagesFetched: 0,
      applied: 0,
      tombstonesApplied: 0,
      skippedPendingLocal: 0,
      conflictsRecorded: 0,
      resolvedRemoteConflicts: 0,
      removedLocally: 0,
      cursor: null,
    };

    // B1: Fail loudly for unknown entity types
    const tableName = assertSupportedEntityType(entityType);

    const userId = this.activeUserId;
    if (!userId) {
      return summary;
    }

    const db = getDbForUser(userId);
    const startEpoch = this.syncEpoch;
    const cursorKey = makeCursorKey(userId, entityType);
    const existingCursorRow = options?.fullSync
      ? undefined
      : await db.sync_cursors.get(cursorKey);

    // Treat cursor as an opaque string (`updated_at|id`)
    let cursor: string | null = existingCursorRow?.cursor ?? null;
    summary.cursor = cursor;

    const table = db[tableName] as unknown as Table<Record<string, unknown>, string>;
    const seenIds = options?.removeMissingAfterFullSync ? new Set<string>() : null;
    const maxPages = options?.unlimitedPages ? Number.POSITIVE_INFINITY : this.maxPagesPerRun;
    let completedAllPages = false;

    for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
      if (this.syncEpoch !== startEpoch || this.activeUserId !== userId) {
        break;
      }

      const page = await this.transport.pullChanges(userId, entityType, cursor, this.pageSize);
      summary.pagesFetched += 1;

      if (this.syncEpoch !== startEpoch || this.activeUserId !== userId) {
        break;
      }

      // Prefer serverTime over device clock when persisting sync metadata (B8)
      const syncTimestamp = page.serverTime ?? new Date().toISOString();

      await db.transaction(
        'rw',
        [table, db.sync_queue, db.sync_cursors, db.sync_conflicts],
        async () => {
          for (const remoteRecord of page.items) {
            if (seenIds) {
              seenIds.add(remoteRecord.id);
            }

            const localRecord = await table.get(remoteRecord.id);
            const queuedForEntity = await db.sync_queue
              .where('[entity_type+entity_id]')
              .equals([entityType, remoteRecord.id])
              .sortBy('seq');

            // A6: Protect any record with non-synced status OR queued operations
            const hasLocalChanges =
              Boolean(localRecord && localRecord.sync_status !== 'synced') ||
              queuedForEntity.length > 0;

            if (localRecord && hasLocalChanges) {
              const baseSnapshot = parseJsonSafe(
                queuedForEntity.find((q) => Boolean(q.base_payload))?.base_payload,
              );

              const localWithMeta = localRecord as Record<string, unknown> & {
                version: number;
                deleted_at?: string | null;
              };
              const remoteWithMeta = remoteRecord as Record<string, unknown> & {
                version: number;
                deleted_at?: string | null;
              };

              const resolution = conflictResolver.resolveWithDetails(
                entityType,
                {
                  ...localWithMeta,
                  version: Number(localWithMeta.version ?? 1),
                },
                {
                  ...remoteWithMeta,
                  version: Number(remoteWithMeta.version ?? 1),
                },
                baseSnapshot,
              );

              if (resolution.action === 'manual') {
                await this.persistConflictRecord(
                  db,
                  userId,
                  entityType,
                  remoteRecord.id,
                  queuedForEntity[0]?.operation_id ?? null,
                  localRecord,
                  remoteRecord,
                  resolution.conflictingFields,
                  resolution.reason,
                  'unresolved',
                );
                await table.update(remoteRecord.id, { sync_status: 'conflict' });
                summary.conflictsRecorded += 1;
                summary.skippedPendingLocal += 1;
                continue;
              }

              if (resolution.action === 'remote') {
                // A8: Never silently discard unsent local edits on server_wins
                await this.persistConflictRecord(
                  db,
                  userId,
                  entityType,
                  remoteRecord.id,
                  queuedForEntity[0]?.operation_id ?? null,
                  localRecord,
                  remoteRecord,
                  resolution.conflictingFields,
                  resolution.reason,
                  'resolved_remote',
                );
                summary.conflictsRecorded += 1;
                summary.resolvedRemoteConflicts += 1;

                // Remove obsolete queued operations for this entity
                for (const obsolete of queuedForEntity) {
                  await db.sync_queue.delete(obsolete.operation_id);
                }

                await table.put({
                  ...remoteRecord,
                  version: Number(remoteRecord.version ?? 1),
                  sync_status: 'synced',
                  last_synced_at: syncTimestamp,
                  device_id: String(remoteRecord.device_id ?? 'server-sync'),
                });
                if (remoteRecord.deleted_at) {
                  summary.tombstonesApplied += 1;
                }
                summary.applied += 1;
                continue;
              }

              if (resolution.action === 'merged') {
                const mergedRecord = {
                  ...resolution.resolved,
                  sync_status: 'pending',
                  last_synced_at: syncTimestamp,
                };
                await table.put(mergedRecord);

                // A7: Rewrite queued operation payload and base_version so stale payload is never sent
                if (queuedForEntity.length > 0) {
                  const remoteVersion = Number(remoteRecord.version ?? 1);
                  const latestQueued = queuedForEntity[queuedForEntity.length - 1];
                  await db.sync_queue.update(latestQueued.operation_id, {
                    payload: JSON.stringify(mergedRecord),
                    base_version: remoteVersion,
                    base_payload: JSON.stringify(remoteRecord),
                  });
                }
                summary.applied += 1;
                continue;
              }

              // action === 'local'
              summary.skippedPendingLocal += 1;
              continue;
            }

            // No local unsent changes: apply remote record or tombstone directly
            await table.put({
              ...remoteRecord,
              version: Number(remoteRecord.version ?? 1),
              sync_status: 'synced',
              last_synced_at: syncTimestamp,
              device_id: String(remoteRecord.device_id ?? 'server-sync'),
            });

            if (remoteRecord.deleted_at) {
              summary.tombstonesApplied += 1;
            }
            summary.applied += 1;
          }

          if (page.nextCursor !== null) {
            cursor = page.nextCursor;
            await db.sync_cursors.put({
              key: cursorKey,
              user_id: userId,
              entity_type: entityType,
              cursor,
              updated_at: syncTimestamp,
              server_time: page.serverTime ?? null,
            });
          }
        },
      );

      summary.cursor = cursor;

      if (!page.hasMore || page.nextCursor === null) {
        completedAllPages = true;
        break;
      }
    }

    // B5: After full sync completes all pages, remove local records missing from server
    // ONLY if they have no unsent local changes.
    if (
      completedAllPages &&
      seenIds &&
      this.syncEpoch === startEpoch &&
      this.activeUserId === userId
    ) {
      await db.transaction('rw', [table, db.sync_queue], async () => {
        const allLocal = await table.toArray();
        for (const record of allLocal) {
          const id = String(record.id);
          if (seenIds.has(id)) continue;
          const queuedCount = await db.sync_queue
            .where('[entity_type+entity_id]')
            .equals([entityType, id])
            .count();
          if (record.sync_status === 'synced' && queuedCount === 0) {
            await table.delete(id);
            summary.removedLocally += 1;
          }
        }
      });
    }

    return summary;
  }

  /**
   * B5: Resets cursor and performs a full synchronization recovery across ALL pages,
   * removing locally synced records that were hard-deleted on the server.
   */
  async performFullSyncRecovery(entityType: string): Promise<InboundSyncSummary> {
    assertSupportedEntityType(entityType);
    return this.runSerialized(async () => {
      const userId = this.activeUserId;
      if (userId) {
        const db = getDbForUser(userId);
        await db.sync_cursors.delete(makeCursorKey(userId, entityType));
      }
      return this.runInboundSyncInternal(entityType, {
        fullSync: true,
        unlimitedPages: true,
        removeMissingAfterFullSync: true,
      });
    });
  }

  async getUnresolvedConflictsForUser(userId: string): Promise<SyncConflictRecord[]> {
    const db = getDbForUser(userId);
    const items = await db.sync_conflicts.where('user_id').equals(userId).toArray();
    return items.filter((item) => item.status === 'unresolved');
  }

  async getResolvedRemoteConflictsCountForUser(userId: string): Promise<number> {
    const db = getDbForUser(userId);
    const items = await db.sync_conflicts.where('user_id').equals(userId).toArray();
    return items.filter((item) => item.status === 'resolved_remote').length;
  }

  async getFailedOperationsForUser(userId: string): Promise<SyncQueueItem[]> {
    return syncOutboxManager.getFailedOperationsForUser(userId);
  }

  async retryFailedOperation(userId: string, operationId: string): Promise<boolean> {
    return syncOutboxManager.retryFailedOperation(userId, operationId);
  }

  async discardFailedOperation(
    userId: string,
    operationId: string,
  ): Promise<{ discarded: boolean; reverted: boolean }> {
    return syncOutboxManager.discardFailedOperation(userId, operationId);
  }

  private async markEntityStatus(
    userId: string,
    entityType: string,
    entityId: string,
    status: 'pending' | 'failed' | 'conflict' | 'synced',
  ): Promise<void> {
    const tableName = ENTITY_TABLE_MAP[entityType];
    if (!tableName) return;
    const db = getDbForUser(userId);
    const table = db[tableName] as unknown as Table<Record<string, unknown>, string>;
    const existing = await table.get(entityId);
    if (existing) {
      await table.update(entityId, { sync_status: status });
    }
  }

  /**
   * A5: Acknowledgement must never overwrite newer local edits.
   * If later queue items exist for the same entity:
   * - only update `version` and `last_synced_at` on the local record (keeping local data & `pending`)
   * - update `base_version` on remaining queued items to the acknowledged server version.
   * Only when no other queue item exists may it apply `serverRecord` and set `synced`.
   */
  private async acknowledgeOutboundSuccess(
    userId: string,
    item: SyncQueueItem,
    serverRecord?: Record<string, unknown> & { id: string; version?: number; deleted_at?: string | null },
  ): Promise<void> {
    // B1: Fail loudly if entity type is unmapped — never silently delete the operation
    const tableName = assertSupportedEntityType(item.entity_type);
    const db = getDbForUser(userId);
    const table = db[tableName] as unknown as Table<Record<string, unknown>, string>;
    const now = new Date().toISOString();

    await db.transaction('rw', [table, db.sync_queue], async () => {
      await db.sync_queue.delete(item.operation_id);

      const remaining = await db.sync_queue
        .where('[entity_type+entity_id]')
        .equals([item.entity_type, item.entity_id])
        .sortBy('seq');

      const localRecord = await table.get(item.entity_id);
      const ackVersion = Number(serverRecord?.version ?? localRecord?.version ?? 1);

      if (remaining.length > 0) {
        if (localRecord) {
          await table.update(item.entity_id, {
            version: ackVersion,
            last_synced_at: now,
            sync_status: 'pending',
          });
        }
        for (const nextOp of remaining) {
          await db.sync_queue.update(nextOp.operation_id, {
            base_version: ackVersion,
            ...(serverRecord ? { base_payload: JSON.stringify(serverRecord) } : {}),
          });
        }
        return;
      }

      if (localRecord) {
        await table.update(item.entity_id, {
          ...(serverRecord ?? {}),
          version: ackVersion,
          sync_status: 'synced',
          last_synced_at: now,
        });
      }
    });
  }

  private async recordConflict(
    userId: string,
    item: SyncQueueItem,
    remoteRecord: Record<string, unknown> | null,
    reason: SyncConflictRecord['reason'],
  ): Promise<void> {
    const db = getDbForUser(userId);
    const localPayload = parseJsonSafe(item.payload) ?? { raw: item.payload };

    const tableName = ENTITY_TABLE_MAP[item.entity_type];
    if (!tableName) {
      throw new UnsupportedEntityError(item.entity_type);
    }

    const table = db[tableName] as unknown as Table<Record<string, unknown>, string>;
    await db.transaction('rw', [table, db.sync_conflicts], async () => {
      const existing = await table.get(item.entity_id);
      if (existing) {
        await table.update(item.entity_id, { sync_status: 'conflict' });
      }
      await this.persistConflictRecord(
        db,
        userId,
        item.entity_type,
        item.entity_id,
        item.operation_id,
        localPayload,
        remoteRecord ?? {},
        [],
        reason,
        'unresolved',
      );
    });
  }

  private async persistConflictRecord(
    db: SchoolHubDexieDatabase,
    userId: string,
    entityType: string,
    entityId: string,
    operationId: string | null,
    localPayload: Record<string, unknown>,
    remotePayload: Record<string, unknown>,
    conflictingFields: string[],
    reason: SyncConflictRecord['reason'],
    status: SyncConflictRecord['status'],
  ): Promise<void> {
    const now = new Date().toISOString();
    const conflict: SyncConflictRecord = {
      id: crypto.randomUUID(),
      user_id: userId,
      entity_type: entityType,
      entity_id: entityId,
      operation_id: operationId,
      local_version:
        typeof localPayload.version === 'number' ? localPayload.version : null,
      remote_version:
        typeof remotePayload.version === 'number' ? remotePayload.version : null,
      local_payload: JSON.stringify(localPayload),
      remote_payload: JSON.stringify(remotePayload),
      conflicting_fields: conflictingFields,
      reason,
      status,
      created_at: now,
      resolved_at: status === 'unresolved' ? null : now,
    };
    await db.sync_conflicts.put(conflict);
  }
}
