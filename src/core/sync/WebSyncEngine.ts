import type { Table } from 'dexie';
import {
  CLIENT_SCHEMA_VERSION,
  CursorExpiredError,
  isSyncEventEnvelope,
  isValidPublishSeq,
  NetworkError,
  parsePublishSeqBigInt,
  SUPPORTED_ENVELOPE_VERSION,
  SUPPORTED_EVENT_SCHEMA_VERSION,
  SyncProtocolError,
  UnsupportedEntityError,
  type OutboundPushResult,
  type SyncConflictRecord,
  type SyncQueueItem,
  type SyncTransport,
} from '../contracts.ts';
import {
  allocateNextQueueSeq,
  assertSupportedEntityType,
  deleteDbForUser,
  ENTITY_TABLE_MAP,
  getDbForUser,
  setActiveDbUser,
  type SchoolHubDexieDatabase,
} from '../database/webDb.ts';
import { conflictResolver } from './ConflictResolver.ts';
import {
  coalesceQueuedEntityOperations,
  DEFAULT_STALE_PROCESSING_THRESHOLD_MS,
  syncOutboxManager,
} from './SyncOutboxManager.ts';

const MAX_FULL_SYNC_PAGES = 10_000;
const OFFLINE_BASE_BACKOFF_MS = 1000;
const OFFLINE_MAX_BACKOFF_MS = 60_000;
const SYNC_LEASE_META_KEY = 'sync_run_lock';
const DEFAULT_LEASE_MS = 30_000;
const BROADCAST_CHANNEL_NAME = 'schoolhub-sync-events';

export interface OutboundSyncSummary {
  attempted: number;
  synced: number;
  replayed: number;
  conflicts: number;
  retried: number;
  failed: number;
  pausedForAuth: boolean;
  pausedOffline: boolean;
  schemaNotMigrated?: boolean;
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
  staleProcessingThresholdMs?: number;
  leaseDurationMs?: number;
  isOnline?: () => boolean;
  scheduleRetry?: (fn: () => void, delayMs: number) => unknown;
  cancelScheduledRetry?: (handle: unknown) => void;
  jitterFn?: () => number;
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
  private readonly staleProcessingThresholdMs: number;
  private readonly leaseDurationMs: number;
  private readonly isOnlineFn: () => boolean;
  private readonly scheduleRetryFn: (fn: () => void, delayMs: number) => unknown;
  private readonly cancelScheduledRetryFn: (handle: unknown) => void;
  private readonly jitterFn: () => number;
  private readonly engineInstanceId: string;

  private activeUserId: string | null = null;
  private syncEpoch = 0;
  private runChain: Promise<void> = Promise.resolve();
  private onlineListener: (() => void) | null = null;
  private offlineRetryAttempt = 0;
  private offlineRetryTimer: unknown = null;
  private broadcastChannel: BroadcastChannel | null = null;

  constructor(transport: SyncTransport, options?: WebSyncEngineOptions) {
    this.transport = transport;
    this.pageSize = options?.pageSize ?? 50;
    this.maxPagesPerRun = options?.maxPagesPerRun ?? 20;
    this.baseBackoffMs = options?.baseBackoffMs ?? 1000;
    this.maxRetries = options?.maxRetries ?? 5;
    this.staleProcessingThresholdMs =
      options?.staleProcessingThresholdMs ?? DEFAULT_STALE_PROCESSING_THRESHOLD_MS;
    this.leaseDurationMs = options?.leaseDurationMs ?? DEFAULT_LEASE_MS;
    this.isOnlineFn = options?.isOnline ?? defaultIsOnline;
    this.scheduleRetryFn = options?.scheduleRetry ?? ((fn, ms) => setTimeout(fn, ms));
    this.cancelScheduledRetryFn =
      options?.cancelScheduledRetry ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
    this.jitterFn = options?.jitterFn ?? (() => Math.random());
    this.engineInstanceId = crypto.randomUUID();
  }

  /**
   * Serializes sync runs both in-process (promise mutex) and across tabs
   * (Web Locks API when available, falling back to a lease record in `sync_meta`).
   */
  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const execute = async (): Promise<T> => {
      const userId = this.activeUserId;
      return this.withCrossTabLock(userId, fn);
    };
    const next = this.runChain.then(execute, execute);
    this.runChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async withCrossTabLock<T>(userId: string | null, fn: () => Promise<T>): Promise<T> {
    const lockName = `schoolhub-sync-${userId ?? 'neutral'}`;

    // Prefer Web Locks API in browsers
    if (
      typeof navigator !== 'undefined' &&
      'locks' in navigator &&
      typeof navigator.locks?.request === 'function'
    ) {
      return (await navigator.locks.request(lockName, { mode: 'exclusive' }, () => fn())) as T;
    }

    // Fallback: durable lease in `sync_meta` (works across multiple engine instances / Node tests)
    if (!userId) {
      return await fn();
    }

    const db = getDbForUser(userId);
    const acquired = await this.acquireMetaLease(db);
    if (!acquired) {
      // Wait briefly and retry lease acquisition until acquired or expired
      const maxWaitMs = 5000;
      const start = Date.now();
      while (!(await this.acquireMetaLease(db))) {
        if (Date.now() - start > maxWaitMs) {
          throw new Error(`Timed out waiting for cross-tab sync lock "${lockName}".`);
        }
        await new Promise((r) => setTimeout(r, 10));
      }
    }

    try {
      return await fn();
    } finally {
      await this.releaseMetaLease(db);
    }
  }

  private async acquireMetaLease(db: SchoolHubDexieDatabase): Promise<boolean> {
    return await db.transaction('rw', db.sync_meta, async () => {
      const existing = await db.sync_meta.get(SYNC_LEASE_META_KEY);
      const nowMs = Date.now();
      if (existing && typeof existing.value === 'string') {
        const parsed = parseJsonSafe(existing.value);
        const owner = typeof parsed?.owner === 'string' ? parsed.owner : '';
        const expiresAt = typeof parsed?.expiresAt === 'number' ? parsed.expiresAt : 0;
        if (owner && owner !== this.engineInstanceId && expiresAt > nowMs) {
          return false;
        }
      }
      await db.sync_meta.put({
        key: SYNC_LEASE_META_KEY,
        value: JSON.stringify({
          owner: this.engineInstanceId,
          expiresAt: nowMs + this.leaseDurationMs,
        }),
      });
      return true;
    });
  }

  private async releaseMetaLease(db: SchoolHubDexieDatabase): Promise<void> {
    try {
      await db.transaction('rw', db.sync_meta, async () => {
        const existing = await db.sync_meta.get(SYNC_LEASE_META_KEY);
        if (existing && typeof existing.value === 'string') {
          const parsed = parseJsonSafe(existing.value);
          if (parsed?.owner === this.engineInstanceId) {
            await db.sync_meta.delete(SYNC_LEASE_META_KEY);
          }
        }
      });
    } catch (err) {
      // Log without masking the primary sync outcome
      console.error('[WebSyncEngine] Failed to release cross-tab lease:', err);
    }
  }

  private broadcastSyncEvent(type: 'outbound_complete' | 'inbound_complete' | 'conflict_resolved'): void {
    if (typeof BroadcastChannel === 'undefined') {
      return;
    }
    try {
      if (!this.broadcastChannel) {
        this.broadcastChannel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
      }
      this.broadcastChannel.postMessage({
        type,
        userId: this.activeUserId,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      console.error('[WebSyncEngine] BroadcastChannel notification failed:', err);
    }
  }

  private clearOfflineRetryTimer(): void {
    if (this.offlineRetryTimer !== null) {
      this.cancelScheduledRetryFn(this.offlineRetryTimer);
      this.offlineRetryTimer = null;
    }
  }

  private scheduleOfflineRetry(): void {
    if (this.offlineRetryTimer !== null || !this.activeUserId) {
      return;
    }
    this.offlineRetryAttempt += 1;
    const rawDelay = Math.min(
      OFFLINE_BASE_BACKOFF_MS * Math.pow(2, Math.max(0, this.offlineRetryAttempt - 1)),
      OFFLINE_MAX_BACKOFF_MS,
    );
    const rand = Math.max(0, Math.min(1, this.jitterFn()));
    const delayMs = Math.min(Math.round(rawDelay * (0.8 + rand * 0.4)), OFFLINE_MAX_BACKOFF_MS);
    const scheduledEpoch = this.syncEpoch;

    this.offlineRetryTimer = this.scheduleRetryFn(() => {
      this.offlineRetryTimer = null;
      if (this.syncEpoch !== scheduledEpoch || !this.activeUserId) {
        return;
      }
      this.runOutboundSync().catch((err) => {
        console.error('[WebSyncEngine] Offline retry sync failed:', err);
      });
    }, delayMs);
  }

  /**
   * Attaches browser `online` listener to automatically resume outbound sync.
   * Safe to call in Node.js (no-op when `window` is undefined).
   */
  startAutoSyncListeners(): void {
    if (typeof window === 'undefined' || this.onlineListener) {
      return;
    }
    this.onlineListener = () => {
      this.clearOfflineRetryTimer();
      this.offlineRetryAttempt = 0;
      if (this.activeUserId) {
        this.runOutboundSync().catch((err) => {
          console.error('[WebSyncEngine] Auto-sync on online event failed:', err);
        });
      }
    };
    window.addEventListener('online', this.onlineListener);
  }

  stopAutoSyncListeners(): void {
    this.clearOfflineRetryTimer();
    if (typeof window !== 'undefined' && this.onlineListener) {
      window.removeEventListener('online', this.onlineListener);
      this.onlineListener = null;
    }
    if (this.broadcastChannel) {
      this.broadcastChannel.close();
      this.broadcastChannel = null;
    }
  }

  /**
   * Switches the authoritative authenticated identity for synchronization.
   * - Opens the user's isolated Dexie database (`schoolhub_<userId>`), or neutral DB when `null`.
   * - Increments `syncEpoch` so in-flight work from the previous account stops.
   * - Cancels any pending offline retry timer for the previous account.
   * - Resets only STALE `processing` operations (older than `staleProcessingThresholdMs`,
   *   default 2 minutes) so a live second tab's operations are never stolen (R5).
   */
  async setAuthenticatedUser(userId: string | null): Promise<void> {
    const previous = this.activeUserId;
    const normalized = userId?.trim() || null;

    if (previous !== normalized) {
      this.clearOfflineRetryTimer();
      this.offlineRetryAttempt = 0;
      this.syncEpoch += 1;
      this.activeUserId = normalized;
    }

    if (previous && previous !== normalized) {
      await syncOutboxManager.pauseProcessingOperationsForUser(previous, {
        staleThresholdMs: this.staleProcessingThresholdMs,
      });
    }

    const db = setActiveDbUser(normalized);
    await db.open();

    if (normalized) {
      await syncOutboxManager.pauseProcessingOperationsForUser(normalized, {
        staleThresholdMs: this.staleProcessingThresholdMs,
      });
    }
  }

  /**
   * R10: Logs out the user through the serialized runner.
   * - Without `force`, if any unsent ops exist (`pending`, `processing`, `failed`, or `blocked`),
   *   preserves the DB and returns `{ unsentCount, cleared: false }` so UI can warn.
   * - With `force: true` (after user confirmed warning), deletes the user's local database.
   */
  async logout(
    userIdOrOptions?: string | { userId?: string; force?: boolean },
    maybeOptions?: { force?: boolean },
  ): Promise<LogoutResult> {
    const targetArg = typeof userIdOrOptions === 'string' ? userIdOrOptions : userIdOrOptions?.userId;
    const force =
      typeof userIdOrOptions === 'object' && userIdOrOptions !== null
        ? Boolean(userIdOrOptions.force)
        : Boolean(maybeOptions?.force);

    return this.runSerialized(async () => {
      const targetUser = (targetArg ?? this.activeUserId)?.trim() || null;
      if (!targetUser) {
        await this.setAuthenticatedUser(null);
        return { unsentCount: 0, cleared: true };
      }

      const stats = await syncOutboxManager.getQueueStats(targetUser);
      const unsentCount = stats.pending + stats.processing + stats.failed + stats.blocked;

      if (unsentCount > 0 && !force) {
        if (this.activeUserId === targetUser) {
          this.clearOfflineRetryTimer();
          this.syncEpoch += 1;
          this.activeUserId = null;
          setActiveDbUser(null);
        }
        return { unsentCount, cleared: false };
      }

      if (this.activeUserId === targetUser) {
        this.clearOfflineRetryTimer();
        this.syncEpoch += 1;
        this.activeUserId = null;
        setActiveDbUser(null);
      }

      await deleteDbForUser(targetUser);
      return { unsentCount, cleared: true };
    });
  }

  getActiveUserId(): string | null {
    return this.activeUserId;
  }

  /**
   * Phase 3.3 — Outbound Synchronization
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
      this.scheduleOfflineRetry();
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
        this.scheduleOfflineRetry();
        break;
      }

      if (item.owner_user_id !== userId) {
        continue;
      }

      // E5-B safety rule: client must NEVER push locally-generated RESTORE operations.
      if (item.operation_type === 'RESTORE') {
        await syncOutboxManager.markFailed(item.operation_id, 'LOCAL_RESTORE_FORBIDDEN', {
          fatal: true,
          userId,
        });
        await this.markEntityStatus(userId, item.entity_type, item.entity_id, 'failed');
        summary.failed += 1;
        continue;
      }

      // CAS `pending` -> `processing` with `processing_started_at`
      const claimed = await syncOutboxManager.markProcessing(item.operation_id, userId);
      if (!claimed) {
        continue;
      }

      summary.attempted += 1;

      let pushResult: OutboundPushResult;
      try {
        pushResult = await this.transport.pushOperation(userId, item);
      } catch (err) {
        // R2: ONLY real `NetworkError` or `!isOnline()` is treated as offline.
        if (err instanceof NetworkError || !this.isOnlineFn()) {
          await syncOutboxManager.resetToPending(item.operation_id, 'offline', userId);
          summary.pausedOffline = true;
          this.scheduleOfflineRetry();
          break;
        }
        // Any other exception is an internal error -> permanent failed (never hidden as offline)
        const message = err instanceof Error ? err.message : String(err);
        console.error('[WebSyncEngine] Internal error during pushOperation:', err);
        await syncOutboxManager.markFailed(item.operation_id, message, {
          fatal: true,
          userId,
        });
        await this.markEntityStatus(userId, item.entity_type, item.entity_id, 'failed');
        summary.failed += 1;
        continue;
      }

      // If account switched while request was in flight, leave item safely for original owner
      if (this.syncEpoch !== startEpoch || this.activeUserId !== userId) {
        await syncOutboxManager.resetToPending(item.operation_id, undefined, userId);
        summary.pausedForAuth = true;
        break;
      }

      if (pushResult.status === 'ok') {
        // R3: Wrap local ack in try/catch so storage errors reset to pending cleanly
        try {
          await this.acknowledgeOutboundSuccess(userId, item, pushResult.serverRecord);
        } catch (ackErr) {
          const ackMessage = ackErr instanceof Error ? ackErr.message : String(ackErr);
          console.error('[WebSyncEngine] Local acknowledgement failed after server success:', ackErr);
          await syncOutboxManager.resetToPending(item.operation_id, ackMessage, userId);
          summary.retried += 1;
          break;
        }
        summary.synced += 1;
        if (pushResult.replayed) {
          summary.replayed += 1;
        }
        continue;
      }

      if (pushResult.status === 'unauthorized') {
        await syncOutboxManager.resetToPending(
          item.operation_id,
          pushResult.errorMessage ?? 'Session expired',
          userId,
        );
        summary.pausedForAuth = true;
        break;
      }

      if (pushResult.status === 'conflict') {
        // R1: Record/update deduplicated conflict AND block all queued ops for this entity
        await this.recordConflictAndBlock(
          userId,
          item,
          pushResult.serverRecord ?? null,
          pushResult.reason ?? 'idempotency_conflict',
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

      // 503 SYNC_SCHEMA_NOT_MIGRATED: preserve item as pending without data loss or fake success.
      if (pushResult.httpStatus === 503 && pushResult.code === 'SYNC_SCHEMA_NOT_MIGRATED') {
        await syncOutboxManager.resetToPending(
          item.operation_id,
          pushResult.errorMessage ?? 'Sync schema migration has not been applied yet',
          userId,
        );
        summary.schemaNotMigrated = true;
        break;
      }

      // retryable_error (5xx / 429) — respect server-supplied retry_after_ms (R2)
      const outcome = await syncOutboxManager.markFailed(
        item.operation_id,
        pushResult.errorMessage ?? 'Transient server error',
        {
          baseBackoffMs: this.baseBackoffMs,
          maxRetries: this.maxRetries,
          retryAfterMs: pushResult.retry_after_ms,
          userId,
          jitterFn: this.jitterFn,
        },
      );
      if (outcome.status === 'failed') {
        await this.markEntityStatus(userId, item.entity_type, item.entity_id, 'failed');
        summary.failed += 1;
      } else {
        summary.retried += 1;
      }
    }

    if (!summary.pausedOffline && (summary.synced > 0 || summary.conflicts > 0)) {
      this.offlineRetryAttempt = 0;
      this.clearOfflineRetryTimer();
      this.broadcastSyncEvent('outbound_complete');
    }

    return summary;
  }

  /**
   * Phase 3.4 — Incremental Inbound Synchronization with Pagination & Tombstones.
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

    let cursor: string | null = existingCursorRow?.cursor ?? null;
    summary.cursor = cursor;

    const table = db[tableName] as unknown as Table<Record<string, unknown>, string>;
    const seenIds = options?.removeMissingAfterFullSync ? new Set<string>() : null;
    // R8: Hard safety cap even in unlimitedPages mode
    const maxPages = options?.unlimitedPages ? MAX_FULL_SYNC_PAGES : this.maxPagesPerRun;
    let completedAllPages = false;

    for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
      if (this.syncEpoch !== startEpoch || this.activeUserId !== userId) {
        break;
      }

      const previousCursor = cursor;
      let page;
      try {
        page = await this.transport.pullChanges(userId, entityType, cursor, this.pageSize);
      } catch (err) {
        if (err instanceof CursorExpiredError) {
          await db.sync_cursors.delete(cursorKey);
          throw err;
        }
        throw err;
      }
      summary.pagesFetched += 1;

      if (this.syncEpoch !== startEpoch || this.activeUserId !== userId) {
        break;
      }

      // R8: Abort with SyncProtocolError if server loops the same nextCursor with hasMore=true
      if (page.hasMore && page.nextCursor === previousCursor) {
        throw new SyncProtocolError(
          `Inbound sync for "${entityType}" stalled: server returned unchanged cursor "${String(
            page.nextCursor,
          )}" while hasMore=true.`,
        );
      }

      const syncTimestamp = page.serverTime ?? new Date().toISOString();
      const hasEnvelopeItems = page.items.some((it) => isSyncEventEnvelope(it));
      const orderedItems = hasEnvelopeItems
        ? [...page.items].sort((a, b) => {
            const seqA = isSyncEventEnvelope(a) ? parsePublishSeqBigInt(a.publish_seq) ?? 0n : 0n;
            const seqB = isSyncEventEnvelope(b) ? parsePublishSeqBigInt(b.publish_seq) ?? 0n : 0n;
            if (seqA < seqB) return -1;
            if (seqA > seqB) return 1;
            return 0;
          })
        : page.items;

      const seenEventsKey = `seen_event_ids::${userId}::${entityType}`;
      let envelopeHaltedByError: SyncProtocolError | null = null;
      let lastSafeSeqCursor: string | null = null;

      await db.transaction(
        'rw',
        [table, db.sync_queue, db.sync_cursors, db.sync_conflicts, db.sync_meta],
        async () => {
          const seenMetaRow = hasEnvelopeItems ? await db.sync_meta.get(seenEventsKey) : undefined;
          const seenEventIdsList: string[] =
            hasEnvelopeItems && typeof seenMetaRow?.value === 'string'
              ? ((parseJsonSafe(seenMetaRow.value) as { ids?: string[] } | null)?.ids ?? [])
              : [];
          const seenEventIds = new Set<string>(seenEventIdsList);
          let currentCursorSeq = parsePublishSeqBigInt(cursor);

          for (const rawItem of orderedItems) {
            let remoteRecord: Record<string, unknown> & {
              id: string;
              updated_at: string;
              version?: number;
              deleted_at?: string | null;
            } = rawItem;

            if (isSyncEventEnvelope(rawItem)) {
              if (!isValidPublishSeq(rawItem.publish_seq)) {
                envelopeHaltedByError = new SyncProtocolError(
                  `Invalid publish_seq "${rawItem.publish_seq}" on event ${rawItem.event_id}`,
                );
                break;
              }
              const itemSeq = BigInt(rawItem.publish_seq);

              // Envelope version check: NEVER trust an unknown envelope version, even if ignorable.
              if (rawItem.envelope_version > SUPPORTED_ENVELOPE_VERSION) {
                envelopeHaltedByError = new SyncProtocolError(
                  `Unsupported envelope_version ${rawItem.envelope_version} on event ${rawItem.event_id}`,
                );
                break;
              }

              // Deduplicate already-processed or late events by publish_seq and event_id.
              if (
                (currentCursorSeq !== null && itemSeq <= currentCursorSeq) ||
                seenEventIds.has(rawItem.event_id)
              ) {
                continue;
              }

              const knownGroupEvents = new Set([
                'GROUP_CREATED',
                'GROUP_UPDATED',
                'GROUP_ARCHIVED',
                'GROUP_RESTORED',
              ]);
              const isUnknownEvent =
                rawItem.entity_type === 'group' && !knownGroupEvents.has(rawItem.event_type);
              const isUnsupportedSchema =
                rawItem.event_schema_version > SUPPORTED_EVENT_SCHEMA_VERSION;

              if (isUnknownEvent || isUnsupportedSchema) {
                if (rawItem.ignorable) {
                  seenEventIds.add(rawItem.event_id);
                  seenEventIdsList.push(rawItem.event_id);
                  currentCursorSeq = itemSeq;
                  lastSafeSeqCursor = `seq:${rawItem.publish_seq}`;
                  continue;
                }
                envelopeHaltedByError = new SyncProtocolError(
                  `Unsupported non-ignorable event "${rawItem.event_type}" (schema v${rawItem.event_schema_version}) at publish_seq ${rawItem.publish_seq}`,
                );
                break;
              }

              const payload = (rawItem.payload ?? {}) as Record<string, unknown>;
              const normalizedDeletedAt =
                rawItem.event_type === 'GROUP_ARCHIVED'
                  ? typeof payload.deleted_at === 'string'
                    ? payload.deleted_at
                    : rawItem.occurred_at
                  : rawItem.event_type === 'GROUP_RESTORED' || rawItem.event_type === 'GROUP_CREATED'
                    ? null
                    : payload.deleted_at !== undefined
                      ? (payload.deleted_at as string | null)
                      : rawItem.deleted_at ?? null;

              remoteRecord = {
                ...payload,
                id: String(payload.id ?? rawItem.entity_id ?? rawItem.id),
                version:
                  typeof payload.version === 'number'
                    ? payload.version
                    : Number(rawItem.entity_version),
                updated_at:
                  typeof payload.updated_at === 'string' ? payload.updated_at : rawItem.occurred_at,
                deleted_at: normalizedDeletedAt,
              };

              seenEventIds.add(rawItem.event_id);
              seenEventIdsList.push(rawItem.event_id);
              currentCursorSeq = itemSeq;
              lastSafeSeqCursor = `seq:${rawItem.publish_seq}`;
            }

            if (seenIds) {
              seenIds.add(remoteRecord.id);
            }

            const localRecord = await table.get(remoteRecord.id);
            const queuedForEntity = await db.sync_queue
              .where('[entity_type+entity_id]')
              .equals([entityType, remoteRecord.id])
              .sortBy('seq');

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

              // R7: Deleted on both sides -> no conflict, apply tombstone and drop queue
              if (resolution.bothDeleted) {
                for (const op of queuedForEntity) {
                  await db.sync_queue.delete(op.operation_id);
                }
                await table.put({
                  ...remoteRecord,
                  version: Math.max(
                    Number(localRecord.version ?? 1),
                    Number(remoteRecord.version ?? 1),
                  ),
                  sync_status: 'synced',
                  last_synced_at: syncTimestamp,
                  device_id: String(remoteRecord.device_id ?? 'server-sync'),
                });
                summary.tombstonesApplied += 1;
                summary.applied += 1;
                continue;
              }

              if (resolution.action === 'manual') {
                // R1: Deduplicate unresolved conflict AND block all queued ops for this entity
                await this.upsertConflictRecord(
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
                for (const op of queuedForEntity) {
                  await db.sync_queue.update(op.operation_id, {
                    status: 'blocked',
                    processing_started_at: null,
                  });
                }
                await table.update(remoteRecord.id, { sync_status: 'conflict' });
                summary.conflictsRecorded += 1;
                summary.skippedPendingLocal += 1;
                continue;
              }

              if (resolution.action === 'remote') {
                // Audit server_wins overwrite and clear obsolete queue items
                await this.upsertConflictRecord(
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

                for (const obsolete of queuedForEntity) {
                  await db.sync_queue.delete(obsolete.operation_id);
                }

                await table.put({
                  ...remoteRecord,
                  version: Math.max(
                    Number(localRecord.version ?? 1),
                    Number(remoteRecord.version ?? 1),
                  ),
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
                const mergedVersion = Math.max(
                  Number(localRecord.version ?? 1),
                  Number(remoteRecord.version ?? 1),
                );
                const mergedRecord = {
                  ...resolution.resolved,
                  version: mergedVersion,
                  sync_status: 'pending',
                  last_synced_at: syncTimestamp,
                };
                await table.put(mergedRecord);

                // R4: Coalesce all queued ops into ONE operation with the merged payload
                await coalesceQueuedEntityOperations(
                  db,
                  queuedForEntity,
                  mergedRecord,
                  Number(remoteRecord.version ?? 1),
                  remoteRecord,
                );
                summary.applied += 1;
                continue;
              }

              summary.skippedPendingLocal += 1;
              continue;
            }

            // No local unsent changes: apply remote record or tombstone directly
            await table.put({
              ...remoteRecord,
              version: Math.max(
                Number(localRecord?.version ?? 1),
                Number(remoteRecord.version ?? 1),
              ),
              sync_status: 'synced',
              last_synced_at: syncTimestamp,
              device_id: String(remoteRecord.device_id ?? 'server-sync'),
            });

            if (remoteRecord.deleted_at) {
              summary.tombstonesApplied += 1;
            }
            summary.applied += 1;
          }

          if (hasEnvelopeItems) {
            const cappedIds = seenEventIdsList.slice(-200);
            await db.sync_meta.put({
              key: seenEventsKey,
              value: JSON.stringify({ ids: cappedIds }),
            });
          }

          // Advance cursor ONLY to the last safely processed/skipped publish_seq when halted,
          // never jumping past an unsupported or invalid event.
          const nextCursorToPersist = envelopeHaltedByError
            ? lastSafeSeqCursor
            : hasEnvelopeItems
              ? (lastSafeSeqCursor ?? page.nextCursor)
              : page.nextCursor;

          if (nextCursorToPersist !== null) {
            cursor = nextCursorToPersist;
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

      if (envelopeHaltedByError) {
        throw envelopeHaltedByError;
      }

      if (!page.hasMore || page.nextCursor === null) {
        completedAllPages = true;
        break;
      }
    }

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

    if (summary.applied > 0 || summary.conflictsRecorded > 0 || summary.removedLocally > 0) {
      this.broadcastSyncEvent('inbound_complete');
    }

    return summary;
  }

  /**
   * Resets cursor and performs a full synchronization recovery across ALL pages
   * (capped by `MAX_FULL_SYNC_PAGES` and protected by cursor-stall detection).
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

  // ------------------------------------------------------------------
  // R1: User conflict resolution API (serialized through mutex/lock)
  // ------------------------------------------------------------------

  async resolveConflictKeepLocal(userId: string, conflictId: string): Promise<boolean> {
    return this.runSerialized(async () => {
      const db = getDbForUser(userId);
      const conflict = await db.sync_conflicts.get(conflictId);
      if (!conflict || conflict.user_id !== userId || conflict.status !== 'unresolved') {
        return false;
      }

      const tableName = assertSupportedEntityType(conflict.entity_type);
      const table = db[tableName] as unknown as Table<Record<string, unknown>, string>;
      const remotePayload = parseJsonSafe(conflict.remote_payload) ?? {};
      const localPayload = parseJsonSafe(conflict.local_payload) ?? {};

      // E5-B safety rule: never allow "Keep Local" to silently un-archive a server-archived record.
      if (remotePayload.deleted_at && !localPayload.deleted_at) {
        throw new Error(
          'Cannot restore an archived record locally; use the online server-authorized restore action.',
        );
      }

      const remoteVersion = Number(remotePayload.version ?? conflict.remote_version ?? 1);
      const now = new Date().toISOString();

      await db.transaction('rw', [table, db.sync_queue, db.sync_conflicts], async () => {
        const queuedOps = await db.sync_queue
          .where('[entity_type+entity_id]')
          .equals([conflict.entity_type, conflict.entity_id])
          .sortBy('seq');

        for (const op of queuedOps) {
          await db.sync_queue.update(op.operation_id, {
            status: 'pending',
            processing_started_at: null,
            base_version: remoteVersion,
            base_payload: conflict.remote_payload,
            error_message: null,
          });
        }

        const existing = await table.get(conflict.entity_id);
        if (existing) {
          await table.update(conflict.entity_id, {
            sync_status: 'pending',
            version: Math.max(Number(existing.version ?? 1), remoteVersion),
          });
        }

        await db.sync_conflicts.update(conflictId, {
          status: 'resolved_local',
          resolved_payload: JSON.stringify(localPayload),
          resolved_by: 'user',
          resolved_at: now,
        });
      });

      this.broadcastSyncEvent('conflict_resolved');
      return true;
    });
  }

  async resolveConflictKeepRemote(userId: string, conflictId: string): Promise<boolean> {
    return this.runSerialized(async () => {
      const db = getDbForUser(userId);
      const conflict = await db.sync_conflicts.get(conflictId);
      if (!conflict || conflict.user_id !== userId || conflict.status !== 'unresolved') {
        return false;
      }

      const tableName = assertSupportedEntityType(conflict.entity_type);
      const table = db[tableName] as unknown as Table<Record<string, unknown>, string>;
      const remotePayload = parseJsonSafe(conflict.remote_payload) ?? {};
      const now = new Date().toISOString();

      await db.transaction('rw', [table, db.sync_queue, db.sync_conflicts], async () => {
        const queuedOps = await db.sync_queue
          .where('[entity_type+entity_id]')
          .equals([conflict.entity_type, conflict.entity_id])
          .toArray();
        for (const op of queuedOps) {
          await db.sync_queue.delete(op.operation_id);
        }

        const existing = await table.get(conflict.entity_id);
        await table.put({
          ...remotePayload,
          id: conflict.entity_id,
          version: Math.max(
            Number(existing?.version ?? 1),
            Number(remotePayload.version ?? conflict.remote_version ?? 1),
          ),
          sync_status: 'synced',
          last_synced_at: now,
          device_id: String(remotePayload.device_id ?? 'server-sync'),
        });

        await db.sync_conflicts.update(conflictId, {
          status: 'resolved_remote',
          resolved_payload: conflict.remote_payload,
          resolved_by: 'user',
          resolved_at: now,
        });
      });

      this.broadcastSyncEvent('conflict_resolved');
      return true;
    });
  }

  async resolveConflictMerged(
    userId: string,
    conflictId: string,
    mergedPayload: Record<string, unknown>,
  ): Promise<boolean> {
    return this.runSerialized(async () => {
      const db = getDbForUser(userId);
      const conflict = await db.sync_conflicts.get(conflictId);
      if (!conflict || conflict.user_id !== userId || conflict.status !== 'unresolved') {
        return false;
      }

      const tableName = assertSupportedEntityType(conflict.entity_type);
      const table = db[tableName] as unknown as Table<Record<string, unknown>, string>;
      const remotePayload = parseJsonSafe(conflict.remote_payload) ?? {};
      const remoteVersion = Number(remotePayload.version ?? conflict.remote_version ?? 1);
      const now = new Date().toISOString();

      await db.transaction('rw', [table, db.sync_queue, db.sync_conflicts, db.sync_meta], async () => {
        const existing = await table.get(conflict.entity_id);
        const mergedVersion = Math.max(
          Number(existing?.version ?? 1),
          remoteVersion,
          Number(mergedPayload.version ?? 1),
        );
        const mergedRecord = {
          ...mergedPayload,
          id: conflict.entity_id,
          version: mergedVersion,
          sync_status: 'pending',
          updated_at: now,
          device_id: String(mergedPayload.device_id ?? existing?.device_id ?? 'browser-web-client'),
        };

        await table.put(mergedRecord);

        const queuedOps = await db.sync_queue
          .where('[entity_type+entity_id]')
          .equals([conflict.entity_type, conflict.entity_id])
          .sortBy('seq');

        if (queuedOps.length > 0) {
          const coalesced = await coalesceQueuedEntityOperations(
            db,
            queuedOps,
            mergedRecord,
            remoteVersion,
            remotePayload,
          );
          if (coalesced) {
            await db.sync_queue.update(coalesced.operation_id, {
              status: 'pending',
              processing_started_at: null,
              error_message: null,
            });
          }
        } else {
          const seq = await allocateNextQueueSeq(db);
          const operationId = crypto.randomUUID();
          await db.sync_queue.add({
            operation_id: operationId,
            seq,
            entity_type: conflict.entity_type,
            entity_id: conflict.entity_id,
            operation_type: 'UPDATE',
            payload: JSON.stringify(mergedRecord),
            base_payload: conflict.remote_payload,
            created_at: now,
            retry_count: 0,
            status: 'pending',
            processing_started_at: null,
            idempotency_key: operationId,
            owner_user_id: userId,
            next_retry_at: null,
            base_version: remoteVersion,
            client_schema_version: CLIENT_SCHEMA_VERSION,
          });
        }

        await db.sync_conflicts.update(conflictId, {
          status: 'resolved_merged',
          resolved_payload: JSON.stringify(mergedRecord),
          resolved_by: 'user',
          resolved_at: now,
        });
      });

      this.broadcastSyncEvent('conflict_resolved');
      return true;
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
  ): Promise<{ discarded: boolean; reverted: boolean; discardedCount: number }> {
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
   * R1 + R9: Acknowledge server success without overwriting newer local edits,
   * without erasing unresolved conflicts, and without ever lowering `version`.
   */
  protected async acknowledgeOutboundSuccess(
    userId: string,
    item: SyncQueueItem,
    serverRecord?: Record<string, unknown> & { id: string; version?: number; deleted_at?: string | null },
  ): Promise<void> {
    const tableName = assertSupportedEntityType(item.entity_type);
    const db = getDbForUser(userId);
    const table = db[tableName] as unknown as Table<Record<string, unknown>, string>;
    const now = new Date().toISOString();

    await db.transaction('rw', [table, db.sync_queue, db.sync_conflicts], async () => {
      await db.sync_queue.delete(item.operation_id);

      const remaining = await db.sync_queue
        .where('[entity_type+entity_id]')
        .equals([item.entity_type, item.entity_id])
        .sortBy('seq');

      const unresolvedConflicts = await db.sync_conflicts
        .where('[entity_type+entity_id+status]')
        .equals([item.entity_type, item.entity_id, 'unresolved'])
        .count();

      const localRecord = await table.get(item.entity_id);
      // R9: Never decrease local version
      const localVersion = Number(localRecord?.version ?? 1);
      const serverVersion = Number(serverRecord?.version ?? localVersion);
      const nextVersion = Math.max(localVersion, serverVersion);

      if (unresolvedConflicts > 0) {
        if (localRecord) {
          await table.update(item.entity_id, {
            version: nextVersion,
            last_synced_at: now,
            sync_status: 'conflict',
          });
        }
        return;
      }

      if (remaining.length > 0) {
        if (localRecord) {
          await table.update(item.entity_id, {
            version: nextVersion,
            last_synced_at: now,
            sync_status: 'pending',
          });
        }
        for (const nextOp of remaining) {
          await db.sync_queue.update(nextOp.operation_id, {
            base_version: nextVersion,
            ...(serverRecord ? { base_payload: JSON.stringify(serverRecord) } : {}),
          });
        }
        return;
      }

      if (localRecord) {
        await table.update(item.entity_id, {
          ...(serverRecord ?? {}),
          version: nextVersion,
          sync_status: 'synced',
          last_synced_at: now,
        });
      }
    });
  }

  private async recordConflictAndBlock(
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
    await db.transaction('rw', [table, db.sync_queue, db.sync_conflicts], async () => {
      const existing = await table.get(item.entity_id);
      if (existing) {
        await table.update(item.entity_id, { sync_status: 'conflict' });
      }
      const entityOps = await db.sync_queue
        .where('[entity_type+entity_id]')
        .equals([item.entity_type, item.entity_id])
        .toArray();
      for (const op of entityOps) {
        await db.sync_queue.update(op.operation_id, {
          status: 'blocked',
          processing_started_at: null,
        });
      }
      await this.upsertConflictRecord(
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

  /**
   * R1: Upserts a conflict record. When `status === 'unresolved'` and an unresolved
   * conflict already exists for `(entity_type, entity_id)`, refreshes the remote
   * snapshot while keeping the original local snapshot instead of creating duplicates.
   */
  private async upsertConflictRecord(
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

    if (status === 'unresolved') {
      const existing = await db.sync_conflicts
        .where('[entity_type+entity_id+status]')
        .equals([entityType, entityId, 'unresolved'])
        .first();
      if (existing) {
        await db.sync_conflicts.update(existing.id, {
          remote_version:
            typeof remotePayload.version === 'number'
              ? remotePayload.version
              : existing.remote_version,
          remote_payload: JSON.stringify(remotePayload),
          conflicting_fields: conflictingFields,
          reason,
        });
        return;
      }
    }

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
      resolved_payload: status === 'resolved_remote' ? JSON.stringify(remotePayload) : null,
      resolved_by: status === 'resolved_remote' ? 'auto' : null,
    };
    await db.sync_conflicts.put(conflict);
  }
}
