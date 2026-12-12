export const CLIENT_SCHEMA_VERSION = 3;

export type SyncStatus = 'synced' | 'pending' | 'syncing' | 'failed' | 'conflict';

export class UnsupportedEntityError extends Error {
  public readonly entityType: string;

  constructor(entityType: string) {
    super(`Unsupported sync entity type: "${entityType}". No local table mapping exists.`);
    this.name = 'UnsupportedEntityError';
    this.entityType = entityType;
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

export type OperationType = 'INSERT' | 'UPDATE' | 'DELETE';

/**
 * Sync queue item stored durably in the user's local database.
 * Note: Acknowledged operations are deleted from the queue rather than kept
 * with a `completed` status; only active lifecycle states exist here.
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
  status: 'pending' | 'processing' | 'failed';
  error_message?: string | null;
  /** Alias derived from `operation_id` (single canonical operation identity). */
  idempotency_key: string;
  owner_user_id: string;
  next_retry_at?: string | null;
  base_version?: number | null;
  client_schema_version: number;
}

export interface SyncCursorRecord {
  key: string; // `${userId}::${entityType}`
  user_id: string;
  entity_type: string;
  /** Opaque composite cursor returned by the server (e.g. `updated_at|id`). */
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
}

export interface OutboundPushResult {
  status: 'ok' | 'conflict' | 'rejected' | 'unauthorized' | 'retryable_error' | 'fatal_error';
  httpStatus: number;
  replayed?: boolean;
  /** Optional server-provided business or conflict error code (e.g. `INVALID_GRADE`). */
  code?: string;
  /** Optional conflict reason provided by the server. */
  reason?: SyncConflictRecord['reason'];
  serverRecord?: Record<string, unknown> & { id: string; version?: number; deleted_at?: string | null };
  errorMessage?: string;
}

export interface InboundPullPage {
  items: Array<Record<string, unknown> & { id: string; updated_at: string; version?: number; deleted_at?: string | null }>;
  /** Opaque composite cursor returned by the server (expected format: `updated_at|id`). */
  nextCursor: string | null;
  hasMore: boolean;
  /** Server-authoritative timestamp used instead of the local device clock for sync metadata. */
  serverTime?: string;
}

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
  markSynced(id: string, version: number, ownerUserId?: string): Promise<void>;
}

export interface IDatabaseAdapter {
  initialize(): Promise<void>;
  isReady(): boolean;
  clearAll(): Promise<void>;
}
