/**
 * Shared SQLite schema DDL for native platforms (Android/iOS via Capacitor SQLite
 * and macOS via Tauri 2 SQL plugin).
 *
 * Mirrors the exact entity fields, sync metadata, and per-user isolation model
 * of the verified Gate 3 Dexie schema (`src/core/database/webDb.ts`).
 */

export const SQLITE_SCHEMA_VERSION = 2;

export interface ISqlDriver {
  open(dbName: string): Promise<void>;
  execute(sql: string, params?: unknown[]): Promise<void>;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  transaction?<T>(fn: () => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/**
 * Computes a deterministic, isolated SQLite database filename per authenticated
 * user so account switching on Android, iOS, or macOS can never leak data or
 * outbox operations across users.
 */
export function getSqliteDbNameForUser(userId?: string | null): string {
  const safeId = (userId ?? 'anonymous').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  return `schoolhub_user_${safeId || 'anonymous'}.db`;
}

export const SQLITE_SCHEMA_MIGRATIONS: ReadonlyArray<{ version: number; statements: readonly string[] }> = [
  {
    version: 1,
    statements: [
      `CREATE TABLE IF NOT EXISTS _schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL
      );`,

      `CREATE TABLE IF NOT EXISTS academic_years (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        start_date TEXT NOT NULL,
        end_date TEXT NOT NULL,
        is_current INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        sync_status TEXT NOT NULL DEFAULT 'pending',
        last_synced_at TEXT NULL,
        device_id TEXT NOT NULL
      );`,

      `CREATE TABLE IF NOT EXISTS groups (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        grade_level TEXT NOT NULL,
        academic_year_id TEXT NULL,
        academic_year TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        sync_status TEXT NOT NULL DEFAULT 'pending',
        last_synced_at TEXT NULL,
        device_id TEXT NOT NULL
      );`,

      `CREATE TABLE IF NOT EXISTS students (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        group_id TEXT NULL,
        student_code TEXT NOT NULL,
        full_name TEXT NOT NULL,
        date_of_birth TEXT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        sync_status TEXT NOT NULL DEFAULT 'pending',
        last_synced_at TEXT NULL,
        device_id TEXT NOT NULL
      );`,

      `CREATE TABLE IF NOT EXISTS teachers (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        employee_code TEXT NOT NULL,
        full_name TEXT NOT NULL,
        specialization TEXT NULL,
        phone TEXT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        sync_status TEXT NOT NULL DEFAULT 'pending',
        last_synced_at TEXT NULL,
        device_id TEXT NOT NULL
      );`,

      `CREATE TABLE IF NOT EXISTS subjects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        name_ar TEXT NULL,
        code TEXT NOT NULL,
        color TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        sync_status TEXT NOT NULL DEFAULT 'pending',
        last_synced_at TEXT NULL,
        device_id TEXT NOT NULL
      );`,

      `CREATE TABLE IF NOT EXISTS rooms (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        building TEXT NULL,
        capacity INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        sync_status TEXT NOT NULL DEFAULT 'pending',
        last_synced_at TEXT NULL,
        device_id TEXT NOT NULL
      );`,

      `CREATE TABLE IF NOT EXISTS periods (
        id TEXT PRIMARY KEY,
        order_index INTEGER NOT NULL,
        label TEXT NOT NULL,
        label_ar TEXT NULL,
        start_time TEXT NOT NULL,
        end_time TEXT NOT NULL,
        is_break INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        sync_status TEXT NOT NULL DEFAULT 'pending',
        last_synced_at TEXT NULL,
        device_id TEXT NOT NULL
      );`,

      `CREATE TABLE IF NOT EXISTS sync_queue (
        operation_id TEXT PRIMARY KEY,
        seq INTEGER NOT NULL UNIQUE,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        operation_type TEXT NOT NULL CHECK (operation_type IN ('INSERT', 'UPDATE', 'DELETE')),
        payload TEXT NOT NULL,
        base_payload TEXT NULL,
        created_at TEXT NOT NULL,
        retry_count INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'failed', 'blocked')),
        processing_started_at TEXT NULL,
        error_message TEXT NULL,
        idempotency_key TEXT NOT NULL UNIQUE,
        owner_user_id TEXT NOT NULL,
        next_retry_at TEXT NULL,
        base_version INTEGER NULL,
        client_schema_version INTEGER NOT NULL
      );`,
      `CREATE INDEX IF NOT EXISTS idx_sync_queue_status_seq ON sync_queue(status, seq ASC);`,
      `CREATE INDEX IF NOT EXISTS idx_sync_queue_entity_seq ON sync_queue(entity_type, entity_id, seq ASC);`,

      `CREATE TABLE IF NOT EXISTS sync_cursors (
        key TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        cursor TEXT NULL,
        updated_at TEXT NOT NULL,
        server_time TEXT NULL
      );`,

      `CREATE TABLE IF NOT EXISTS sync_conflicts (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        operation_id TEXT NULL,
        local_version INTEGER NULL,
        remote_version INTEGER NULL,
        local_payload TEXT NOT NULL,
        remote_payload TEXT NOT NULL,
        conflicting_fields TEXT NOT NULL,
        reason TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        resolved_at TEXT NULL,
        resolved_payload TEXT NULL,
        resolved_by TEXT NULL
      );`,
      `CREATE INDEX IF NOT EXISTS idx_sync_conflicts_entity_status ON sync_conflicts(entity_type, entity_id, status);`,

      `CREATE TABLE IF NOT EXISTS sync_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );`,
    ],
  },
  {
    version: 2,
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_sync_queue_processing_started ON sync_queue(status, processing_started_at);`,
      `CREATE INDEX IF NOT EXISTS idx_groups_active ON groups(deleted_at, grade_level, name);`,
    ],
  },
];

export const ALL_SYNC_TABLES = [
  'academic_years',
  'groups',
  'students',
  'teachers',
  'subjects',
  'rooms',
  'periods',
  'sync_queue',
  'sync_cursors',
  'sync_conflicts',
  'sync_meta',
] as const;

/**
 * Applies all pending SQLite schema migrations idempotently and non-destructively.
 * Already-applied versions are skipped so existing user data and pending outbox
 * records are always preserved across app upgrades.
 */
export async function applySqliteMigrations(driver: ISqlDriver): Promise<number> {
  // Ensure tracking table exists before reading current version.
  await driver.execute(
    `CREATE TABLE IF NOT EXISTS _schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL
    );`,
  );

  let highestApplied = 0;
  for (const migration of SQLITE_SCHEMA_MIGRATIONS) {
    const existing = await driver.query<{ version: number }>(
      'SELECT version FROM _schema_migrations WHERE version = ? LIMIT 1',
      [migration.version],
    );
    if (existing.length > 0) {
      highestApplied = Math.max(highestApplied, migration.version);
      continue;
    }

    const applyBatch = async () => {
      for (const stmt of migration.statements) {
        await driver.execute(stmt);
      }
      await driver.execute(
        'INSERT INTO _schema_migrations (version, applied_at) VALUES (?, ?)',
        [migration.version, new Date().toISOString()],
      );
    };

    if (driver.transaction) {
      await driver.transaction(applyBatch);
    } else {
      await applyBatch();
    }
    highestApplied = Math.max(highestApplied, migration.version);
  }
  return highestApplied;
}
