import {
  CLIENT_SCHEMA_VERSION,
  type IBaseRepository,
  type OperationType,
  type SyncQueueItem,
  type SyncStatus,
} from '../../core/contracts.ts';
import type { LocalGroup } from '../../core/database/webDb.ts';
import type { ISqlDriver } from '../../core/database/sqliteSchema.ts';

function generateOperationId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `op-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

interface SqliteGroupRow {
  id: string;
  name: string;
  grade_level: string;
  academic_year_id: string | null;
  academic_year: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  version: number;
  sync_status: SyncStatus;
  last_synced_at: string | null;
  device_id: string;
}

function rowToGroup(row: SqliteGroupRow): LocalGroup {
  return {
    id: row.id,
    name: row.name,
    grade_level: row.grade_level,
    academic_year_id: row.academic_year_id ?? '',
    academic_year: row.academic_year,
    created_at: row.created_at,
    updated_at: row.updated_at,
    deleted_at: row.deleted_at ?? null,
    version: Number(row.version ?? 1),
    sync_status: row.sync_status,
    last_synced_at: row.last_synced_at ?? null,
    device_id: row.device_id,
  };
}

/**
 * Android SQLite implementation of `IBaseRepository<LocalGroup>` for the
 * Gate 4 approved `group` entity.
 *
 * Preserves the exact repository contract (`findById`, `findAll`, `save`,
 * `remove`, `markSynced`) and guarantees atomic local entity + Outbox
 * commits inside a single SQLite transaction.
 */
export class SqliteGroupRepository implements IBaseRepository<LocalGroup> {
  private readonly driver: ISqlDriver;
  private readonly entityType = 'group';

  constructor(driver: ISqlDriver) {
    this.driver = driver;
  }

  private async runInTransaction<T>(fn: () => Promise<T>): Promise<T> {
    if (this.driver.transaction) {
      return this.driver.transaction(fn);
    }
    return fn();
  }

  private async allocateNextSeq(): Promise<number> {
    const rows = await this.driver.query<{ value: string }>(
      "SELECT value FROM sync_meta WHERE key = 'last_seq' LIMIT 1",
    );
    const current = rows[0] ? Number(rows[0].value) : 0;
    const next = Number.isFinite(current) ? current + 1 : 1;
    await this.driver.execute(
      `INSERT INTO sync_meta (key, value) VALUES ('last_seq', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      [String(next)],
    );
    return next;
  }

  private async enqueueOperation(
    ownerUserId: string,
    entityId: string,
    operationType: OperationType,
    payload: Record<string, unknown>,
    baseVersion: number | null,
    basePayload: string | null,
    explicitOperationId?: string,
  ): Promise<SyncQueueItem> {
    const seq = await this.allocateNextSeq();
    const operationId = explicitOperationId ?? generateOperationId();
    const now = new Date().toISOString();

    const item: SyncQueueItem = {
      operation_id: operationId,
      seq,
      entity_type: this.entityType,
      entity_id: entityId,
      operation_type: operationType,
      payload: JSON.stringify(payload),
      base_payload: basePayload,
      created_at: now,
      retry_count: 0,
      status: 'pending',
      processing_started_at: null,
      error_message: null,
      idempotency_key: operationId,
      owner_user_id: ownerUserId,
      next_retry_at: null,
      base_version: baseVersion,
      client_schema_version: CLIENT_SCHEMA_VERSION,
    };

    await this.driver.execute(
      `INSERT INTO sync_queue (
        operation_id, seq, entity_type, entity_id, operation_type,
        payload, base_payload, created_at, retry_count, status,
        processing_started_at, error_message, idempotency_key,
        owner_user_id, next_retry_at, base_version, client_schema_version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        item.operation_id,
        item.seq,
        item.entity_type,
        item.entity_id,
        item.operation_type,
        item.payload,
        item.base_payload ?? null,
        item.created_at,
        item.retry_count,
        item.status,
        item.processing_started_at ?? null,
        item.error_message ?? null,
        item.idempotency_key,
        item.owner_user_id,
        item.next_retry_at ?? null,
        item.base_version ?? null,
        item.client_schema_version,
      ],
    );

    return item;
  }

  async findById(id: string, _ownerUserId: string): Promise<LocalGroup | null> {
    const rows = await this.driver.query<SqliteGroupRow>(
      'SELECT * FROM groups WHERE id = ? AND deleted_at IS NULL LIMIT 1',
      [id],
    );
    return rows[0] ? rowToGroup(rows[0]) : null;
  }

  async findAll(_ownerUserId: string): Promise<LocalGroup[]> {
    const rows = await this.driver.query<SqliteGroupRow>(
      'SELECT * FROM groups WHERE deleted_at IS NULL ORDER BY grade_level ASC, name ASC',
    );
    return rows.map(rowToGroup);
  }

  async save(
    entity: Omit<LocalGroup, 'version' | 'sync_status'> & {
      version?: number;
      sync_status?: SyncStatus;
    },
    ownerUserId: string,
  ): Promise<LocalGroup> {
    if (!ownerUserId.trim()) {
      throw new Error('Authenticated ownerUserId is required to save a group');
    }

    return this.runInTransaction(async () => {
      const existingRows = await this.driver.query<SqliteGroupRow>(
        'SELECT * FROM groups WHERE id = ? LIMIT 1',
        [entity.id],
      );
      const existing = existingRows[0] ?? null;
      const now = new Date().toISOString();
      const nextVersion = existing ? Number(existing.version) + 1 : entity.version ?? 1;
      const opType: OperationType = existing ? 'UPDATE' : 'INSERT';

      const record: LocalGroup = {
        ...entity,
        version: nextVersion,
        sync_status: entity.sync_status ?? 'pending',
        updated_at: now,
        created_at: existing?.created_at ?? entity.created_at ?? now,
        deleted_at: entity.deleted_at ?? null,
        last_synced_at: existing?.last_synced_at ?? entity.last_synced_at ?? null,
      };

      await this.driver.execute(
        `INSERT INTO groups (
          id, name, grade_level, academic_year_id, academic_year,
          created_at, updated_at, deleted_at, version, sync_status,
          last_synced_at, device_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          grade_level = excluded.grade_level,
          academic_year_id = excluded.academic_year_id,
          academic_year = excluded.academic_year,
          updated_at = excluded.updated_at,
          deleted_at = excluded.deleted_at,
          version = excluded.version,
          sync_status = excluded.sync_status,
          device_id = excluded.device_id`,
        [
          record.id,
          record.name,
          record.grade_level,
          record.academic_year_id || null,
          record.academic_year,
          record.created_at,
          record.updated_at,
          record.deleted_at ?? null,
          record.version,
          record.sync_status,
          record.last_synced_at ?? null,
          record.device_id,
        ],
      );

      if (record.sync_status === 'pending') {
        await this.enqueueOperation(
          ownerUserId,
          record.id,
          opType,
          {
            id: record.id,
            name: record.name,
            grade_level: record.grade_level,
            academic_year_id: record.academic_year_id,
            academic_year: record.academic_year,
          },
          existing ? Number(existing.version) : null,
          existing ? JSON.stringify(rowToGroup(existing)) : null,
        );
      }

      return record;
    });
  }

  async remove(id: string, ownerUserId: string): Promise<void> {
    if (!ownerUserId.trim()) {
      throw new Error('Authenticated ownerUserId is required to remove a group');
    }

    await this.runInTransaction(async () => {
      const existingRows = await this.driver.query<SqliteGroupRow>(
        'SELECT * FROM groups WHERE id = ? AND deleted_at IS NULL LIMIT 1',
        [id],
      );
      const existing = existingRows[0];
      if (!existing) return;

      const now = new Date().toISOString();
      const nextVersion = Number(existing.version) + 1;

      // Soft-delete tombstone preserves deletion visibility for future sync.
      await this.driver.execute(
        `UPDATE groups
         SET deleted_at = ?, updated_at = ?, version = ?, sync_status = 'pending'
         WHERE id = ?`,
        [now, now, nextVersion, id],
      );

      await this.enqueueOperation(
        ownerUserId,
        id,
        'DELETE',
        { id, deleted_at: now },
        Number(existing.version),
        JSON.stringify(rowToGroup(existing)),
      );
    });
  }

  async markSynced(id: string, version: number, _ownerUserId: string): Promise<void> {
    const now = new Date().toISOString();
    await this.driver.execute(
      `UPDATE groups
       SET version = CASE WHEN version < ? THEN ? ELSE version END,
           sync_status = 'synced',
           last_synced_at = ?
       WHERE id = ?`,
      [version, version, now, id],
    );
  }

  /**
   * Crash recovery: resets stale `processing` operations back to `pending`
   * while preserving `operation_id` and `idempotency_key`. Fresh `processing`
   * operations are never stolen.
   */
  async recoverStaleProcessingOperations(
    ownerUserId: string,
    staleAfterMs: number = 2 * 60 * 1000,
    nowMs: number = Date.now(),
  ): Promise<number> {
    const cutoffIso = new Date(nowMs - staleAfterMs).toISOString();
    const staleRows = await this.driver.query<{ operation_id: string }>(
      `SELECT operation_id FROM sync_queue
       WHERE owner_user_id = ?
         AND status = 'processing'
         AND processing_started_at IS NOT NULL
         AND processing_started_at < ?`,
      [ownerUserId, cutoffIso],
    );
    if (staleRows.length === 0) return 0;

    await this.driver.execute(
      `UPDATE sync_queue
       SET status = 'pending', processing_started_at = NULL
       WHERE owner_user_id = ?
         AND status = 'processing'
         AND processing_started_at IS NOT NULL
         AND processing_started_at < ?`,
      [ownerUserId, cutoffIso],
    );
    return staleRows.length;
  }

  async listOutboxOperations(ownerUserId: string): Promise<SyncQueueItem[]> {
    return this.driver.query<SyncQueueItem>(
      'SELECT * FROM sync_queue WHERE owner_user_id = ? ORDER BY seq ASC',
      [ownerUserId],
    );
  }

  async getOutboxStats(
    ownerUserId: string,
  ): Promise<{ pending: number; processing: number; failed: number; blocked: number }> {
    const rows = await this.driver.query<{ status: string; cnt: number }>(
      'SELECT status, COUNT(*) AS cnt FROM sync_queue WHERE owner_user_id = ? GROUP BY status',
      [ownerUserId],
    );
    const stats = { pending: 0, processing: 0, failed: 0, blocked: 0 };
    for (const r of rows) {
      if (r.status === 'pending') stats.pending = Number(r.cnt);
      else if (r.status === 'processing') stats.processing = Number(r.cnt);
      else if (r.status === 'failed') stats.failed = Number(r.cnt);
      else if (r.status === 'blocked') stats.blocked = Number(r.cnt);
    }
    return stats;
  }
}
