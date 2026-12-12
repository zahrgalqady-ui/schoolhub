/**
 * GATE 4 — Cross-Platform Runtime & SQLite Adapter Test Suite
 * Covers platform detection, adapter selection, API origin resolution,
 * SQLite schema migrations, per-user DB isolation, and adapter lifecycle.
 */

import assert from 'node:assert/strict';
import {
  ALL_SYNC_TABLES,
  getSqliteDbNameForUser,
  SQLITE_SCHEMA_MIGRATIONS,
  type ISqlDriver,
} from '../src/core/database/sqliteSchema.ts';
import { DesktopDatabaseAdapter } from '../src/platform/desktop/desktopAdapter.ts';
import { MobileDatabaseAdapter } from '../src/platform/mobile/mobileAdapter.ts';
import { detectPlatform, getDefaultApiBaseUrl, getPlatformAdapter } from '../src/platform/runtime.ts';
import { webDatabaseAdapter } from '../src/platform/web/webAdapter.ts';

class RecordingSqlDriver implements ISqlDriver {
  public openedDbs: string[] = [];
  public executed: Array<{ db: string; sql: string; params?: unknown[] }> = [];
  public closedCount = 0;
  private currentDb: string | null = null;
  private appliedVersions = new Map<string, Set<number>>();

  async open(dbName: string): Promise<void> {
    this.currentDb = dbName;
    this.openedDbs.push(dbName);
    if (!this.appliedVersions.has(dbName)) {
      this.appliedVersions.set(dbName, new Set());
    }
  }

  async execute(sql: string, params?: unknown[]): Promise<void> {
    assert.ok(this.currentDb, 'Driver must be opened before execute()');
    this.executed.push({ db: this.currentDb, sql, params });
    if (sql.startsWith('INSERT INTO _schema_migrations') && params && typeof params[0] === 'number') {
      this.appliedVersions.get(this.currentDb)!.add(params[0]);
    }
  }

  async query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> {
    assert.ok(this.currentDb, 'Driver must be opened before query()');
    if (sql.includes('FROM _schema_migrations') && params && typeof params[0] === 'number') {
      return this.appliedVersions.get(this.currentDb)!.has(params[0])
        ? ([{ version: params[0] }] as T[])
        : [];
    }
    return [];
  }

  async close(): Promise<void> {
    this.closedCount += 1;
    this.currentDb = null;
  }
}

interface TestRow {
  num: number;
  name: string;
  passed: boolean;
  details: string;
}

const results: TestRow[] = [];

async function run(num: number, name: string, fn: () => Promise<string>): Promise<void> {
  try {
    const details = await fn();
    results.push({ num, name, passed: true, details });
  } catch (err) {
    results.push({ num, name, passed: false, details: err instanceof Error ? err.message : String(err) });
  }
}

async function main(): Promise<void> {
  await run(1, 'Platform detection routes web, android, ios, and macos accurately', async () => {
    assert.equal(detectPlatform({}), 'web');
    assert.equal(detectPlatform({ Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' } }), 'android');
    assert.equal(detectPlatform({ Capacitor: { isNativePlatform: () => true, getPlatform: () => 'ios' } }), 'ios');
    assert.equal(detectPlatform({ __TAURI_INTERNALS__: {} }), 'macos');
    return 'All 4 runtime targets detected correctly.';
  });

  await run(2, 'Adapter selector returns correct adapter per platform', async () => {
    assert.equal(getPlatformAdapter('web'), webDatabaseAdapter);
    assert.ok(getPlatformAdapter('android') instanceof MobileDatabaseAdapter);
    assert.ok(getPlatformAdapter('ios') instanceof MobileDatabaseAdapter);
    assert.ok(getPlatformAdapter('macos') instanceof DesktopDatabaseAdapter);
    return 'web -> WebDatabaseAdapter; android/ios -> MobileDatabaseAdapter; macos -> DesktopDatabaseAdapter.';
  });

  await run(3, 'API base URL keeps same-origin for web and strips trailing slashes for native', async () => {
    assert.equal(getDefaultApiBaseUrl('web'), '');
    assert.equal(getDefaultApiBaseUrl('android', 'https://api.schoolhub.example///'), 'https://api.schoolhub.example');
    assert.equal(getDefaultApiBaseUrl('macos', 'https://mac.schoolhub.example/'), 'https://mac.schoolhub.example');
    return 'Web uses same-origin; native platforms resolve normalized HTTPS base URL.';
  });

  await run(4, 'Per-user SQLite DB naming isolates accounts and sanitizes special chars', async () => {
    assert.equal(getSqliteDbNameForUser('user-a'), 'schoolhub_user_user-a.db');
    assert.equal(getSqliteDbNameForUser('user/b:123'), 'schoolhub_user_user_b_123.db');
    assert.equal(getSqliteDbNameForUser(null), 'schoolhub_user_anonymous.db');
    return 'Deterministic sanitized per-user SQLite filenames verified.';
  });

  await run(5, 'MobileDatabaseAdapter opens per-user DB, applies SQLite schema, and switches users cleanly', async () => {
    const driver = new RecordingSqlDriver();
    const adapter = new MobileDatabaseAdapter(driver);
    await adapter.initialize('alice');
    assert.equal(adapter.isReady(), true);
    assert.equal(adapter.getActiveDbName(), 'schoolhub_user_alice.db');
    const createdTables = driver.executed.filter((e) => e.sql.includes('CREATE TABLE IF NOT EXISTS')).length;
    assert.ok(createdTables >= ALL_SYNC_TABLES.length);

    // Idempotent re-init does not duplicate migration rows
    await adapter.initialize('alice');
    const migInserts = driver.executed.filter((e) => e.sql.startsWith('INSERT INTO _schema_migrations')).length;
    assert.equal(migInserts, SQLITE_SCHEMA_MIGRATIONS.length);

    // Switching user closes previous DB and opens isolated DB
    const nextDb = await adapter.switchUser('bob');
    assert.equal(nextDb, 'schoolhub_user_bob.db');
    assert.equal(driver.closedCount, 1);
    return `Migrated ${createdTables} tables idempotently and switched alice -> bob cleanly.`;
  });

  await run(6, 'DesktopDatabaseAdapter clears all sync tables on clearAll()', async () => {
    const driver = new RecordingSqlDriver();
    const adapter = new DesktopDatabaseAdapter(driver);
    await adapter.initialize('macos-admin');
    driver.executed = [];
    await adapter.clearAll();
    assert.equal(driver.executed.length, ALL_SYNC_TABLES.length);
    for (const table of ALL_SYNC_TABLES) {
      assert.ok(driver.executed.some((e) => e.sql === `DELETE FROM ${table};`));
    }
    return `Cleared all ${ALL_SYNC_TABLES.length} SQLite tables cleanly.`;
  });

  console.log('==================================================================');
  console.log('GATE 4 — CROSS-PLATFORM RUNTIME & SQLITE ADAPTER RESULTS');
  console.log('==================================================================');
  let passed = 0;
  for (const r of results) {
    if (r.passed) passed += 1;
    console.log(`[${r.passed ? 'PASS' : 'FAIL'}] #${r.num} ${r.name}`);
    console.log(`       -> ${r.details}`);
  }
  console.log('==================================================================');
  console.log(`Summary: ${passed}/${results.length} passed.`);
  process.exit(passed === results.length ? 0 : 1);
}

void main();
