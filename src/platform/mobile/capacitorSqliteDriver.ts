import { CapacitorSQLite, SQLiteConnection } from '@capacitor-community/sqlite';
import type { ISqlDriver } from '../../core/database/sqliteSchema.ts';

/**
 * Minimal database connection interface matching `@capacitor-community/sqlite`
 * v8.1.1 `SQLiteDBConnection` methods used by SchoolHub.
 */
export interface CapacitorSqliteDbConnection {
  open(): Promise<void>;
  close(): Promise<void>;
  isDBOpen(): Promise<{ result?: boolean }>;
  execute(statements: string, transaction?: boolean): Promise<{ changes?: { changes?: number; lastId?: number } }>;
  run(
    statement: string,
    values?: unknown[],
    transaction?: boolean,
  ): Promise<{ changes?: { changes?: number; lastId?: number } }>;
  query(statement: string, values?: unknown[]): Promise<{ values?: unknown[] }>;
}

/**
 * Minimal connection manager interface matching `@capacitor-community/sqlite`
 * v8.1.1 `SQLiteConnection` API.
 *
 * NOTE: `isConnection()` and `retrieveConnection()` live on `SQLiteConnection`
 * (the official JS wrapper), NOT on the raw `CapacitorSQLitePlugin` bridge.
 */
export interface CapacitorSqliteConnectionManager {
  isConnection(database: string, readonly: boolean): Promise<{ result?: boolean }>;
  retrieveConnection(database: string, readonly: boolean): Promise<CapacitorSqliteDbConnection>;
  createConnection(
    database: string,
    encrypted: boolean,
    mode: string,
    version: number,
    readonly: boolean,
  ): Promise<CapacitorSqliteDbConnection>;
  closeConnection(database: string, readonly: boolean): Promise<void>;
}

/**
 * Boundary interface for future native Android Keystore / hardware-backed
 * SQLite encryption secret management.
 *
 * ENCRYPTION STATUS: NOT IMPLEMENTED.
 * - Do NOT store encryption passphrases in `localStorage`, sessionStorage,
 *   ordinary `@capacitor/preferences`, or source code.
 * - Do NOT auto-delete a database if an encryption secret is unavailable.
 */
export interface SqliteEncryptionKeyProvider {
  isSecretAvailable(): Promise<boolean>;
  ensureSecretConfigured(): Promise<void>;
}

export interface CapacitorSqliteDriverOptions {
  /**
   * Request encrypted database mode (`mode: 'secret'`).
   * Requires a `keyProvider` backed by a native secure store (e.g. Android Keystore).
   * If `encrypted: true` is requested without a ready key provider, `open()` throws
   * without deleting the database or silently downgrading to plaintext.
   */
  encrypted?: boolean;
  /**
   * Optional future native key provider implementing Android Keystore integration.
   * Currently NOT IMPLEMENTED in this repository.
   */
  keyProvider?: SqliteEncryptionKeyProvider;
}

/**
 * Production Android `ISqlDriver` backed by `@capacitor-community/sqlite` v8.1.1.
 *
 * Guarantees:
 * - Uses `isConnection()` before `createConnection()` and `retrieveConnection()`
 *   when an existing connection is present (prevents duplicate connections after resume).
 * - Safe, idempotent `close()` (calling `close()` multiple times is a no-op).
 * - Serializes concurrent write/transaction calls via an in-process mutex so
 *   SQLite single-writer semantics are preserved cleanly.
 * - Executes explicit `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK` with
 *   `transaction: false` on statements inside an explicit transaction.
 * - Rollback failures never mask the original transaction error.
 * - Preserves the existing `IDatabaseAdapter` / `ISqlDriver` contracts.
 */
export class CapacitorSqliteDriver implements ISqlDriver {
  private readonly manager: CapacitorSqliteConnectionManager;
  private readonly encrypted: boolean;
  private readonly keyProvider?: SqliteEncryptionKeyProvider;
  private dbName: string | null = null;
  private connection: CapacitorSqliteDbConnection | null = null;
  private inTransaction = false;
  private mutexChain: Promise<void> = Promise.resolve();

  constructor(
    connectionManager?: CapacitorSqliteConnectionManager,
    options?: CapacitorSqliteDriverOptions,
  ) {
    if (connectionManager) {
      this.manager = connectionManager;
    } else {
      const hasNativePlugin = Boolean(
        (
          globalThis as unknown as {
            Capacitor?: { Plugins?: { CapacitorSQLite?: unknown } };
          }
        ).Capacitor?.Plugins?.CapacitorSQLite,
      );
      if (!hasNativePlugin) {
        throw new Error(
          'CapacitorSQLite native plugin bridge is not available. Attach `@capacitor-community/sqlite` on Android or inject a connection manager in tests.',
        );
      }
      this.manager = new SQLiteConnection(CapacitorSQLite) as unknown as CapacitorSqliteConnectionManager;
    }

    this.encrypted = options?.encrypted ?? false;
    this.keyProvider = options?.keyProvider;
  }

  private withMutex<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.mutexChain.then(fn, fn);
    this.mutexChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private requireConnection(): CapacitorSqliteDbConnection {
    if (!this.connection || !this.dbName) {
      throw new Error('CapacitorSqliteDriver is not open. Call open(dbName) first.');
    }
    return this.connection;
  }

  private async closeCurrentUnlocked(): Promise<void> {
    if (!this.dbName && !this.connection) {
      return;
    }
    const db = this.dbName;
    this.dbName = null;
    this.connection = null;
    this.inTransaction = false;

    if (db) {
      await this.manager.closeConnection(db, false);
    }
  }

  async open(dbName: string): Promise<void> {
    return this.withMutex(async () => {
      const normalized = dbName.replace(/\.db$/i, '');

      // Prevent duplicate opens for the same already-active connection.
      if (this.dbName === normalized && this.connection) {
        const openState = await this.connection.isDBOpen();
        if (openState.result) {
          return;
        }
        await this.connection.open();
        return;
      }

      // Close previous DB cleanly if switching accounts/databases.
      if (this.dbName && this.dbName !== normalized) {
        await this.closeCurrentUnlocked();
      }

      // Refuse to silently downgrade encryption or delete an encrypted DB.
      if (this.encrypted) {
        if (!this.keyProvider) {
          throw new Error(
            'SQLite encryption is requested but native Android Keystore key provider is NOT IMPLEMENTED. Refusing to proceed without a secure key provider.',
          );
        }
        const hasSecret = await this.keyProvider.isSecretAvailable();
        if (!hasSecret) {
          await this.keyProvider.ensureSecretConfigured();
        }
      }

      const existing = await this.manager.isConnection(normalized, false);
      const conn = existing.result
        ? await this.manager.retrieveConnection(normalized, false)
        : await this.manager.createConnection(
            normalized,
            this.encrypted,
            this.encrypted ? 'secret' : 'no-encryption',
            1,
            false,
          );

      const openState = await conn.isDBOpen();
      if (!openState.result) {
        await conn.open();
      }

      this.connection = conn;
      this.dbName = normalized;
    });
  }

  async execute(sql: string, params?: unknown[]): Promise<void> {
    const exec = async () => {
      const conn = this.requireConnection();
      if (params && params.length > 0) {
        await conn.run(sql, params, false);
      } else {
        await conn.execute(sql, false);
      }
    };
    return this.inTransaction ? exec() : this.withMutex(exec);
  }

  async query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> {
    const runQuery = async () => {
      const conn = this.requireConnection();
      const result = await conn.query(sql, params ?? []);
      return (Array.isArray(result.values) ? result.values : []) as T[];
    };
    return this.inTransaction ? runQuery() : this.withMutex(runQuery);
  }

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    return this.withMutex(async () => {
      const conn = this.requireConnection();
      await conn.execute('BEGIN IMMEDIATE;', false);
      this.inTransaction = true;
      try {
        const out = await fn();
        await conn.execute('COMMIT;', false);
        return out;
      } catch (err) {
        try {
          await conn.execute('ROLLBACK;', false);
        } catch {
          // Intentionally swallow rollback error so the original error is never masked.
        }
        throw err;
      } finally {
        this.inTransaction = false;
      }
    });
  }

  async close(): Promise<void> {
    return this.withMutex(async () => {
      await this.closeCurrentUnlocked();
    });
  }
}
