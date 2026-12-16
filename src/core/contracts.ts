/**
 * Version of the serialized operation payload contract sent to the server.
 * Intentionally decoupled from the Dexie local IndexedDB schema version (`DEXIE_DB_VERSION`).
 */
export const CLIENT_SCHEMA_VERSION = 1;

/** Highest Gate E2 event envelope version understood by this client. */
export const SUPPORTED_ENVELOPE_VERSION = 1;

/** Highest Gate E2 event payload schema version understood by this client. */
export const SUPPORTED_EVENT_SCHEMA_VERSION = 1;

export type SyncStatus = 'synced' | 'pending' | 'syncing' | 'failed' | 'conflict';

export type GroupLifecycleEventType =
  | 'GROUP_CREATED'
  | 'GROUP_UPDATED'
  | 'GROUP_ARCHIVED'
  | 'GROUP_RESTORED';

/**
 * Approved Gate E2 / E5-B event envelope contract (exact snake_case JSON).
 * `publish_seq` is ALWAYS represented as a decimal string to preserve full
 * PostgreSQL BIGINT precision without JavaScript `Number` truncation.
 */
export interface SyncEventEnvelope<TPayload = Record<string, unknown>> {
  event_id: string;
  publish_seq: string;
  entity_type: string;
  entity_id: string;
  event_type: GroupLifecycleEventType | string;
  envelope_version: number;
  event_schema_version: number;
  ignorable: boolean;
  entity_version: number;
  actor_user_id: string | null;
  correlation_id: string | null;
  occurred_at: string;
  payload: TPayload;
}

export function isSyncEventEnvelope(
  item: Record<string, unknown>,
): item is Record<string, unknown> & SyncEventEnvelope {
  return (
    typeof item.event_id === 'string' &&
    typeof item.publish_seq === 'string' &&
    typeof item.event_type === 'string' &&
    typeof item.envelope_version === 'number' &&
    typeof item.event_schema_version === 'number' &&
    typeof item.ignorable === 'boolean' &&
    typeof item.entity_version === 'number' &&
    typeof item.payload === 'object' &&
    item.payload !== null
  );
}

const POS_SEQ_REGEX = /^[1-9][0-9]*$/;
const NON_NEG_SEQ_REGEX = /^(0|[1-9][0-9]*)$/;

export function parsePublishSeqBigInt(raw: string | null | undefined): bigint | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const value = trimmed.startsWith('seq:') ? trimmed.slice(4) : trimmed;
  if (!NON_NEG_SEQ_REGEX.test(value)) return null;
  return BigInt(value);
}

export function isValidPublishSeq(raw: string): boolean {
  return POS_SEQ_REGEX.test(raw.trim());
}

export class UnsupportedEntityError extends Error {
  public readonly entityType: string;

  constructor(entityType: string) {
    super(`Unsupported sync entity type: "${entityType}". No local table mapping exists.`);
    this.name = 'UnsupportedEntityError';
    this.entityType = entityType;
  }
}

/**
 * Thrown exclusively by `SyncTransport` implementations for real connectivity
 * failures or request timeouts. Internal programming errors (including plain
 * `TypeError`) must NOT be thrown as `NetworkError`.
 */
export class NetworkError extends Error {
  constructor(message: string = 'Network connectivity failure', options?: { cause?: unknown }) {
    super(message);
    this.name = 'NetworkError';
    if (options && 'cause' in options) {
      (this as Error & { cause?: unknown }).cause = options.cause;
    }
  }
}

/**
 * Thrown when the remote server reports HTTP 410 `CURSOR_EXPIRED` because the
 * client's last cursor fell behind the server's retained event window.
 */
export class CursorExpiredError extends Error {
  public readonly code = 'CURSOR_EXPIRED';

  constructor(message: string = 'Sync cursor has expired; full resync required') {
    super(message);
    this.name = 'CursorExpiredError';
  }
}

/**
 * Thrown when the remote server violates the sync protocol (for example,
 * returning the same `nextCursor` while `hasMore: true`, or an unsupported
 * non-ignorable envelope/event schema version).
 */
export class SyncProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SyncProtocolError';
  }
}

export interface BaseSyncEntity {
  id: string;
  created_at: string;
  updated_at: string;
  deleted_at?: string | null;
  version: number;
  sync_status: SyncStatus;
  last_synced_at?: string | null;
  device_id: string;
}

export type OperationType = 'INSERT' | 'UPDATE' | 'DELETE' | 'ARCHIVE' | 'RESTORE';

export type SyncQueueStatus = 'pending' | 'processing' | 'failed' | 'blocked';

/**
 * Sync queue item stored durably in the user's local database.
 * - Acknowledged operations are deleted from the queue (no `completed` status).
 * - Optimistic locking rule: the server MUST reject a push with `status: 'conflict'`
 *   when `base_version` does not match the current server row version.
 * - `idempotency_key` is a documented alias always set equal to `operation_id`
 *   in a single helper (`GenericWebRepository` / queue creation).
 */
export interface SyncQueueItem {
  operation_id: string;
  /** Monotonic local sequence number used for per-entity FIFO ordering. */
  seq: number;
  entity_type: string;
  entity_id: string;
  operation_type: OperationType;
  payload: string; // JSON stringified payload
  /** JSON snapshot of the last-synced record before local mutation (for 3-way merge). */
  base_payload?: string | null;
  created_at: string;
  retry_count: number;
  status: SyncQueueStatus;
  /** ISO timestamp recorded when an op transitions to `processing` (stale-lock detection). */
  processing_started_at?: string | null;
  error_message?: string | null;
  /** Documented alias derived strictly from `operation_id` (canonical operation identity). */
  idempotency_key: string;
  owner_user_id: string;
  next_retry_at?: string | null;
  /** Server version this operation expects to mutate; server rejects mismatch with `conflict`. */
  base_version?: number | null;
  /** Operation payload contract version (decoupled from Dexie DB version). */
  client_schema_version: number;
}

export interface SyncCursorRecord {
  key: string; // `${userId}::${entityType}`
  user_id: string;
  entity_type: string;
  /** Opaque composite cursor returned by the server (Gate E2: `seq:<publish_seq>`). */
  cursor: string | null;
  updated_at: string;
  server_time?: string | null;
}

export interface SyncMetaRecord {
  key: string;
  value: number | string;
}

export interface SyncConflictRecord {
  id: string;
  user_id: string;
  entity_type: string;
  entity_id: string;
  operation_id?: string | null;
  local_version: number | null;
  remote_version: number | null;
  local_payload: string; // JSON
  remote_payload: string; // JSON
  conflicting_fields: string[];
  reason: 'version_mismatch' | 'concurrent_edit' | 'server_deleted' | 'idempotency_conflict';
  status: 'unresolved' | 'resolved_local' | 'resolved_remote' | 'resolved_merged';
  created_at: string;
  resolved_at?: string | null;
  resolved_payload?: string | null;
  resolved_by?: 'user' | 'auto' | null;
}

export interface OutboundPushResult {
  status: 'ok' | 'conflict' | 'rejected' | 'unauthorized' | 'retryable_error' | 'fatal_error';
  httpStatus: number;
  replayed?: boolean;
  /** Optional server-provided business or conflict error code (e.g. `SYNC_SCHEMA_NOT_MIGRATED`). */
  code?: string;
  /** Optional conflict reason provided by the server. */
  reason?: SyncConflictRecord['reason'];
  /** Minimum delay in ms before next retry (e.g. from HTTP 429 `Retry-After`). */
  retry_after_ms?: number;
  serverRecord?: Record<string, unknown> & { id: string; version?: number; deleted_at?: string | null };
  errorMessage?: string;
}

export interface InboundPullPage {
  items: Array<
    Record<string, unknown> & {
      id: string;
      updated_at: string;
      version?: number;
      deleted_at?: string | null;
    } & Partial<SyncEventEnvelope>
  >;
  /** Opaque cursor returned by the server (Gate E2: `seq:<publish_seq>`). */
  nextCursor: string | null;
  /** Highest publish_seq scanned on this page (decimal BIGINT string). */
  pageEndSeq?: string | null;
  /** Lowest retained publish_seq on the server stream (decimal BIGINT string). */
  minRetainedSeq?: string;
  hasMore: boolean;
  /** Server-authoritative timestamp used instead of the local device clock for sync metadata. */
  serverTime?: string;
}

/**
 * Transport contract implemented by the network adapter.
 * Implementations MUST throw `NetworkError` ONLY for connectivity failures or timeouts.
 * All other thrown errors are treated as fatal internal programming errors.
 */
export interface SyncTransport {
  pushOperation(userId: string, item: SyncQueueItem): Promise<OutboundPushResult>;
  pullChanges(
    userId: string,
    entityType: string,
    cursor: string | null,
    limit: number,
  ): Promise<InboundPullPage>;
}

export interface ConflictResolutionRule {
  entityType: string;
  strategy: 'server_wins' | 'client_wins' | 'manual_review' | 'merge_non_conflicting';
}

export interface IBaseRepository<T extends BaseSyncEntity> {
  findById(id: string, ownerUserId: string): Promise<T | null>;
  findAll(ownerUserId: string): Promise<T[]>;
  save(
    entity: Omit<T, 'version' | 'sync_status'> & { version?: number; sync_status?: SyncStatus },
    ownerUserId: string,
  ): Promise<T>;
  remove(id: string, ownerUserId: string): Promise<void>;
  markSynced(id: string, version: number, ownerUserId: string): Promise<void>;
}

export interface IDatabaseAdapter {
  initialize(): Promise<void>;
  isReady(): boolean;
  clearAll(): Promise<void>;
}
