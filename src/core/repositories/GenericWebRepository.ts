import type { Table } from 'dexie';
import {
  CLIENT_SCHEMA_VERSION,
  type BaseSyncEntity,
  type IBaseRepository,
  type OperationType,
  type SyncQueueItem,
  type SyncStatus,
} from '../contracts.ts';
import {
  allocateNextQueueSeq,
  assertSupportedEntityType,
  getDbForUser,
  type SchoolHubDexieDatabase,
  type SyncTableName,
} from '../database/webDb.ts';

function requireOwnerUserId(ownerUserId: string): string {
  const trimmed = ownerUserId?.trim();
  if (!trimmed) {
    throw new Error('ownerUserId is required for repository operations to preserve account isolation.');
  }
  return trimmed;
}

/**
 * Single canonical place that creates `operation_id` and its derived alias `idempotency_key`.
 */
function createOperationIdentity(): { operation_id: string; idempotency_key: string } {
  const operation_id = crypto.randomUUID();
  return { operation_id, idempotency_key: operation_id };
}

export class GenericWebRepository<T extends BaseSyncEntity> implements IBaseRepository<T> {
  protected tableName: SyncTableName | string;
  protected entityType: string;

  constructor(tableName: keyof SchoolHubDexieDatabase | string, entityType: string) {
    this.tableName = tableName;
    this.entityType = entityType;
  }

  private getTable(db: SchoolHubDexieDatabase, validatedTableName: SyncTableName): Table<T, string> {
    return db[validatedTableName] as unknown as Table<T, string>;
  }

  async findById(id: string, ownerUserId: string): Promise<T | null> {
    const userId = requireOwnerUserId(ownerUserId);
    const validatedTable = assertSupportedEntityType(this.entityType);
    const db = getDbForUser(userId);
    const record = await this.getTable(db, validatedTable).get(id);
    return record ?? null;
  }

  async findAll(ownerUserId: string): Promise<T[]> {
    const userId = requireOwnerUserId(ownerUserId);
    const validatedTable = assertSupportedEntityType(this.entityType);
    const db = getDbForUser(userId);
    return await this.getTable(db, validatedTable).toArray();
  }

  async save(
    entityData: Omit<T, 'version' | 'sync_status'> & { version?: number; sync_status?: SyncStatus },
    ownerUserId: string,
  ): Promise<T> {
    const userId = requireOwnerUserId(ownerUserId);
    const validatedTable = assertSupportedEntityType(this.entityType);
    const db = getDbForUser(userId);
    const table = this.getTable(db, validatedTable);
    const now = new Date().toISOString();

    let savedEntity!: T;

    // ATOMIC TRANSACTION: Commit business record, seq counter, and outbox operation together
    await db.transaction('rw', [table, db.sync_queue, db.sync_meta], async () => {
      const existing = await table.get(entityData.id);
      const baseVersion = existing ? Number(existing.version || 1) : 0;
      const version = existing ? baseVersion + 1 : 1;
      const operationType: OperationType = existing ? 'UPDATE' : 'INSERT';

      let basePayload: string | null = null;
      if (existing) {
        if (existing.sync_status === 'synced') {
          basePayload = JSON.stringify(existing);
        } else {
          // Carry forward the earliest queued operation's base_payload so 3-way merge
          // always diffs against the true last-synced snapshot.
          const queuedForEntity = await db.sync_queue
            .where('[entity_type+entity_id]')
            .equals([this.entityType, entityData.id])
            .sortBy('seq');
          const withBase = queuedForEntity.find((q) => Boolean(q.base_payload));
          basePayload = withBase?.base_payload ?? null;
        }
      }

      const entity: T = {
        ...entityData,
        version,
        sync_status: 'pending',
        created_at: existing?.created_at || entityData.created_at || now,
        updated_at: now,
        device_id: entityData.device_id || 'browser-web-client',
      } as T;

      const { operation_id, idempotency_key } = createOperationIdentity();
      const seq = await allocateNextQueueSeq(db);

      const syncQueueItem: SyncQueueItem = {
        operation_id,
        seq,
        entity_type: this.entityType,
        entity_id: entity.id,
        operation_type: operationType,
        payload: JSON.stringify(entity),
        base_payload: basePayload,
        created_at: now,
        retry_count: 0,
        status: 'pending',
        processing_started_at: null,
        idempotency_key,
        owner_user_id: userId,
        next_retry_at: null,
        base_version: existing ? baseVersion : null,
        client_schema_version: CLIENT_SCHEMA_VERSION,
      };

      await table.put(entity);
      await db.sync_queue.add(syncQueueItem);
      savedEntity = entity;
    });

    return savedEntity;
  }

  async remove(id: string, ownerUserId: string): Promise<void> {
    const userId = requireOwnerUserId(ownerUserId);
    const validatedTable = assertSupportedEntityType(this.entityType);
    const db = getDbForUser(userId);
    const table = this.getTable(db, validatedTable);
    const now = new Date().toISOString();

    // ATOMIC TRANSACTION: Save tombstone, seq counter, and outbox delete operation
    await db.transaction('rw', [table, db.sync_queue, db.sync_meta], async () => {
      const existing = await table.get(id);
      if (!existing) return;

      const baseVersion = Number(existing.version || 1);
      const version = baseVersion + 1;

      let basePayload: string | null = null;
      if (existing.sync_status === 'synced') {
        basePayload = JSON.stringify(existing);
      } else {
        const queuedForEntity = await db.sync_queue
          .where('[entity_type+entity_id]')
          .equals([this.entityType, id])
          .sortBy('seq');
        const withBase = queuedForEntity.find((q) => Boolean(q.base_payload));
        basePayload = withBase?.base_payload ?? null;
      }

      const deletedEntity = {
        ...existing,
        deleted_at: now,
        updated_at: now,
        version,
        sync_status: 'pending' as const,
      };

      const { operation_id, idempotency_key } = createOperationIdentity();
      const seq = await allocateNextQueueSeq(db);

      const syncQueueItem: SyncQueueItem = {
        operation_id,
        seq,
        entity_type: this.entityType,
        entity_id: id,
        operation_type: 'DELETE',
        payload: JSON.stringify({ id, deleted_at: now, version }),
        base_payload: basePayload,
        created_at: now,
        retry_count: 0,
        status: 'pending',
        processing_started_at: null,
        idempotency_key,
        owner_user_id: userId,
        next_retry_at: null,
        base_version: baseVersion,
        client_schema_version: CLIENT_SCHEMA_VERSION,
      };

      await table.put(deletedEntity);
      await db.sync_queue.add(syncQueueItem);
    });
  }

  async markSynced(id: string, version: number, ownerUserId: string): Promise<void> {
    const userId = requireOwnerUserId(ownerUserId);
    const validatedTable = assertSupportedEntityType(this.entityType);
    const db = getDbForUser(userId);
    const table = this.getTable(db, validatedTable);
    const existing = await table.get(id);
    if (existing) {
      await table.update(id, {
        version: Math.max(Number(existing.version ?? 1), version),
        sync_status: 'synced',
        last_synced_at: new Date().toISOString(),
      } as any);
    }
  }
}
