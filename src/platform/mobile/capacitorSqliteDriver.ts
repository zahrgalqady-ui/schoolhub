import type { ISqlDriver } from '../../core/database/sqliteSchema.ts';

/**
 * Minimal bridge interface matching `@capacitor-community/sqlite` native plugin
 * methods used by SchoolHub on Android. Allows running the exact adapter logic
 * inside automated tests without requiring Android Studio / Gradle.
 */
export interface CapacitorSqlitePluginBridge {
  createConnection(options: {
    database: string;
    encrypted: boolean;
    mode: string;
    version: number;
    readonly: boolean;
  }): Promise<void>;
  open(options: { database: string; readonly: boolean }): Promise<void>;
  execute(options: { database: string; statements: string; transaction?: boolean }): Promise<void>;
  run(options: { database: string; statement: string; values?: unknown[]; transaction?: boolean }): Promise<void>;
  query(options: { database: string; statement: string; values?: unknown[] }): Promise<{ values?: unknown[] }>;
  closeConnection(options: { database: string; readonly: boolean }): Promise<void>;
}

/**
 * Production Android `ISqlDriver` backed by Capacitor SQLite.
 *
 * Guarantees:
 * - Serializes concurrent write/transaction calls via an in-process mutex so
 *   SQLite single-writer semantics are preserved cleanly.
 * - Executes `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK` around atomic
 *   data + Outbox mutations.
 * - Fails loudly if called without a native plugin bridge attached.
 */
export class CapacitorSqliteDriver implements ISqlDriver {
  private readonly plugin: CapacitorSqlitePluginBridge;
  private readonly encrypted: boolean;
  private dbName: string | null = null;
  private inTransaction = false;
  private mutexChain: Promise<void> = Promise.resolve();

  constructor(plugin?: CapacitorSqlitePluginBridge, options?: { encrypted?: boolean }) {
    const resolved =
      plugin ??
      (
        globalThis as unknown as {
          Capacitor?: { Plugins?: { CapacitorSQLite?: CapacitorSqlitePluginBridge } };
        }
      ).Capacitor?.Plugins?.CapacitorSQLite;

    if (!resolved) {
      throw new Error(
        'CapacitorSQLite native plugin bridge is not available. Attach `@capacitor-community/sqlite` on Android or inject a bridge in tests.',
      );
    }

    this.plugin = resolved;
    this.encrypted = options?.encrypted ?? true;
  }

  private withMutex<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.mutexChain.then(fn, fn);
    this.mutexChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private requireDbName(): string {
    if (!this.dbName) {
      throw new Error('CapacitorSqliteDriver is not open. Call open(dbName) first.');
    }
    return this.dbName;
  }

  async open(dbName: string): Promise<void> {
    return this.withMutex(async () => {
      const normalized = dbName.replace(/\.db$/i, '');
      await this.plugin.createConnection({
        database: normalized,
        encrypted: this.encrypted,
        mode: this.encrypted ? 'secret' : 'no-encryption',
        version: 1,
        readonly: false,
      });
      await this.plugin.open({ database: normalized, readonly: false });
      this.dbName = normalized;
    });
  }

  async execute(sql: string, params?: unknown[]): Promise<void> {
    const exec = async () => {
      const db = this.requireDbName();
      if (params && params.length > 0) {
        await this.plugin.run({
          database: db,
          statement: sql,
          values: params,
          transaction: false,
        });
      } else {
        await this.plugin.execute({
          database: db,
          statements: sql,
          transaction: false,
        });
      }
    };
    return this.inTransaction ? exec() : this.withMutex(exec);
  }

  async query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> {
    const runQuery = async () => {
      const db = this.requireDbName();
      const result = await this.plugin.query({
        database: db,
        statement: sql,
        values: params ?? [],
      });
      return (Array.isArray(result.values) ? result.values : []) as T[];
    };
    return this.inTransaction ? runQuery() : this.withMutex(runQuery);
  }

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    return this.withMutex(async () => {
      const db = this.requireDbName();
      await this.plugin.execute({
        database: db,
        statements: 'BEGIN IMMEDIATE;',
        transaction: false,
      });
      this.inTransaction = true;
      try {
        const out = await fn();
        await this.plugin.execute({
          database: db,
          statements: 'COMMIT;',
          transaction: false,
        });
        return out;
      } catch (err) {
        await this.plugin
          .execute({ database: db, statements: 'ROLLBACK;', transaction: false })
          .catch(() => undefined);
        throw err;
      } finally {
        this.inTransaction = false;
      }
    });
  }

  async close(): Promise<void> {
    return this.withMutex(async () => {
      if (!this.dbName) return;
      const db = this.dbName;
      this.dbName = null;
      await this.plugin.closeConnection({ database: db, readonly: false });
    });
  }
}
