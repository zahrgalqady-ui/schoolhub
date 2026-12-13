/**
 * GATE 4 — Android SQLite Real Integration Test Suite (Node 22 `node:sqlite`)
 *
 * Uses REAL SQLite 3.x disk-backed `.db` files in a temporary directory
 * (cleaned up in `finally`) to verify:
 * 1. Database initialization & non-destructive schema upgrade (v1 -> v2).
 * 2. SQLite CRUD (`save`, `findById`, `findAll`, update, soft-delete, `markSynced`).
 * 3. Atomic local data + Outbox transaction & forced rollback.
 * 4. Duplicate local operation prevention (`UNIQUE` constraints on `operation_id`, `idempotency_key`, `seq`).
 * 5. Concurrent local writes (20 parallel `save()` calls -> unique monotonic `seq 1..20`).
 * 6. Crash recovery (stale `processing` op reset to `pending`; fresh op untouched).
 * 7. Pending operation & idempotency key persistence across offline restart (close & reopen from disk).
 * 8. Account switching & strict file-level isolation (`alice` vs `bob`).
 * 9. Sync feature flag defaults to `false` (no production outbound sync enabled).
 * 10. `CapacitorSqliteDriver` bridge contract verification.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import {
  applySqliteMigrations,
  getSqliteDbNameForUser,
  SQLITE_SCHEMA_MIGRATIONS,
  SQLITE_SCHEMA_VERSION,
  type ISqlDriver,
} from '../src/core/database/sqliteSchema.ts';
import { isSyncEngineEnabled } from '../src/core/sync/syncFeatureFlag.ts';
import {
  CapacitorSqliteDriver,
  type CapacitorSqliteConnectionManager,
  type CapacitorSqliteDbConnection,
} from '../src/platform/mobile/capacitorSqliteDriver.ts';
import { MobileDatabaseAdapter } from '../src/platform/mobile/mobileAdapter.ts';
import { SqliteGroupRepository } from '../src/platform/mobile/SqliteGroupRepository.ts';

class RealNodeSqliteDriver implements ISqlDriver {
  private readonly dir: string;
  private db: DatabaseSync | null = null;
  private mutexChain: Promise<void> = Promise.resolve();
  private inTx = false;
  public failOnSyncQueueInsert = false;

  constructor(dir: string) {
    this.dir = dir;
  }

  private withMutex<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.mutexChain.then(fn, fn);
    this.mutexChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async open(dbName: string): Promise<void> {
    return this.withMutex(async () => {
      const filePath = path.join(this.dir, dbName);
      this.db = new DatabaseSync(filePath);
      this.db.exec('PRAGMA journal_mode = WAL;');
      this.db.exec('PRAGMA foreign_keys = ON;');
    });
  }

  async execute(sql: string, params?: unknown[]): Promise<void> {
    const exec = async () => {
      if (!this.db) throw new Error('DB not open');
      if (this.failOnSyncQueueInsert && sql.includes('INSERT INTO sync_queue')) {
        throw new Error('SQLITE_FULL: simulated storage failure on outbox insert');
      }
      if (params && params.length > 0) {
        this.db.prepare(sql).run(...(params as SQLInputValue[]));
      } else {
        this.db.exec(sql);
      }
    };
    return this.inTx ? exec() : this.withMutex(exec);
  }

  async query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> {
    const runQuery = async () => {
      if (!this.db) throw new Error('DB not open');
      const stmt = this.db.prepare(sql);
      return stmt.all(...((params ?? []) as SQLInputValue[])) as T[];
    };
    return this.inTx ? runQuery() : this.withMutex(runQuery);
  }

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    return this.withMutex(async () => {
      if (!this.db) throw new Error('DB not open');
      this.db.exec('BEGIN IMMEDIATE;');
      this.inTx = true;
      try {
        const res = await fn();
        this.db.exec('COMMIT;');
        return res;
      } catch (err) {
        this.db.exec('ROLLBACK;');
        throw err;
      } finally {
        this.inTx = false;
      }
    });
  }

  async close(): Promise<void> {
    return this.withMutex(async () => {
      if (this.db) {
        this.db.close();
        this.db = null;
      }
    });
  }
}

interface TestResult {
  num: number;
  name: string;
  passed: boolean;
  details: string;
}

const results: TestResult[] = [];

async function run(num: number, name: string, fn: () => Promise<string>): Promise<void> {
  try {
    const details = await fn();
    results.push({ num, name, passed: true, details });
  } catch (err) {
    results.push({ num, name, passed: false, details: err instanceof Error ? err.message : String(err) });
  }
}

async function main(): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'schoolhub-android-sqlite-'));
  try {
    const driverA = new RealNodeSqliteDriver(tmpDir);
    const adapterA = new MobileDatabaseAdapter(driverA);
    const repoA = new SqliteGroupRepository(driverA);
    const userA = 'user-alice';
    const userB = 'user-bob';

    // #1 Schema init & non-destructive upgrade v1 -> v2
    await run(1, 'Database initialization and non-destructive v1 -> v2 upgrade', async () => {
      const upgradeDir = path.join(tmpDir, 'upgrade');
      fs.mkdirSync(upgradeDir, { recursive: true });
      const uDriver = new RealNodeSqliteDriver(upgradeDir);
      await uDriver.open('upgrade_test.db');

      // Apply only v1 first
      await uDriver.execute(
        'CREATE TABLE IF NOT EXISTS _schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);',
      );
      for (const stmt of SQLITE_SCHEMA_MIGRATIONS[0]!.statements) {
        await uDriver.execute(stmt);
      }
      await uDriver.execute(
        'INSERT INTO _schema_migrations (version, applied_at) VALUES (1, ?)',
        [new Date().toISOString()],
      );
      // Seed a v1 group row
      await uDriver.execute(
        `INSERT INTO groups (id, name, grade_level, academic_year, created_at, updated_at, version, sync_status, device_id)
         VALUES ('g-v1', 'Legacy Group', 'G9', '2025', '2025-01-01T00:00:00Z', '2025-01-01T00:00:00Z', 1, 'pending', 'android-1')`,
      );

      // Now run full migration runner (upgrades v1 -> v2)
      const applied = await applySqliteMigrations(uDriver);
      assert.equal(applied, SQLITE_SCHEMA_VERSION);
      const rows = await uDriver.query<{ name: string }>('SELECT name FROM groups WHERE id = ?', ['g-v1']);
      assert.equal(rows[0]?.name, 'Legacy Group');
      const idx = await uDriver.query<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_sync_queue_processing_started'",
      );
      assert.equal(idx.length, 1);
      await uDriver.close();
      return `Upgraded v1 -> v${applied} preserving existing row and creating v2 crash-recovery index.`;
    });

    // #2 SQLite CRUD
    await run(2, 'SQLite CRUD (create, read, update, soft-delete, markSynced)', async () => {
      await adapterA.initialize(userA);
      const created = await repoA.save(
        {
          id: 'grp-1',
          name: 'Grade 10 A',
          grade_level: 'G10',
          academic_year_id: 'ay-1',
          academic_year: '2026-2027',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          device_id: 'android-dev-1',
        },
        userA,
      );
      assert.equal(created.version, 1);
      assert.equal(created.sync_status, 'pending');

      const found = await repoA.findById('grp-1', userA);
      assert.equal(found?.name, 'Grade 10 A');

      const updated = await repoA.save({ ...found!, name: 'Grade 10 A+' }, userA);
      assert.equal(updated.version, 2);

      await repoA.markSynced('grp-1', 2, userA);
      assert.equal((await repoA.findById('grp-1', userA))?.sync_status, 'synced');

      await repoA.remove('grp-1', userA);
      assert.equal(await repoA.findById('grp-1', userA), null);
      const rawDeleted = await driverA.query<{ deleted_at: string | null }>('SELECT deleted_at FROM groups WHERE id = ?', ['grp-1']);
      assert.ok(rawDeleted[0]?.deleted_at, 'Soft-delete tombstone must remain in SQLite');
      return 'CRUD + soft-delete tombstone verified (v1 -> v2 -> synced -> tombstone v3).';
    });

    // #3 Atomic transaction rollback
    await run(3, 'Atomic transaction rolls back BOTH group and sync_queue on outbox failure', async () => {
      driverA.failOnSyncQueueInsert = true;
      let threw = false;
      try {
        await repoA.save(
          {
            id: 'grp-rollback',
            name: 'Should Roll Back',
            grade_level: 'G11',
            academic_year_id: 'ay-1',
            academic_year: '2026-2027',
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            device_id: 'android-dev-1',
          },
          userA,
        );
      } catch {
        threw = true;
      } finally {
        driverA.failOnSyncQueueInsert = false;
      }
      assert.equal(threw, true);
      assert.equal(await repoA.findById('grp-rollback', userA), null);
      const q = await driverA.query('SELECT * FROM sync_queue WHERE entity_id = ?', ['grp-rollback']);
      assert.equal(q.length, 0);
      return 'ROLLBACK removed both groups row and sync_queue entry atomically.';
    });

    // #4 Duplicate local operation prevention
    await run(4, 'SQLite UNIQUE constraint prevents duplicate operation_id and idempotency_key', async () => {
      const existing = await repoA.listOutboxOperations(userA);
      assert.ok(existing.length >= 1);
      const dupOp = existing[0]!;
      let failed = false;
      try {
        await driverA.execute(
          `INSERT INTO sync_queue (
            operation_id, seq, entity_type, entity_id, operation_type,
            payload, created_at, retry_count, status, idempotency_key,
            owner_user_id, client_schema_version
          ) VALUES (?, ?, 'group', 'grp-dup', 'INSERT', '{}', ?, 0, 'pending', ?, ?, 1)`,
          [dupOp.operation_id, 9999, new Date().toISOString(), dupOp.idempotency_key, userA],
        );
      } catch {
        failed = true;
      }
      assert.equal(failed, true);
      return 'UNIQUE constraint blocked duplicate local operation_id/idempotency_key.';
    });

    // #5 Concurrent local writes
    await run(5, '20 concurrent save() calls get unique monotonic seq values', async () => {
      const beforeOps = await repoA.listOutboxOperations(userA);
      const startMaxSeq = beforeOps.reduce((m, o) => Math.max(m, o.seq), 0);

      await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          repoA.save(
            {
              id: `grp-conc-${i}`,
              name: `Concurrent ${i}`,
              grade_level: 'G10',
              academic_year_id: 'ay-1',
              academic_year: '2026-2027',
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
              device_id: 'android-dev-1',
            },
            userA,
          ),
        ),
      );

      const afterOps = await repoA.listOutboxOperations(userA);
      const newSeqs = afterOps.filter((o) => o.seq > startMaxSeq).map((o) => o.seq);
      assert.equal(newSeqs.length, 20);
      assert.equal(new Set(newSeqs).size, 20);
      for (let i = 0; i < 20; i += 1) {
        assert.equal(newSeqs[i], startMaxSeq + i + 1);
      }
      return `All 20 concurrent writes serialized to unique monotonic seq ${startMaxSeq + 1}..${startMaxSeq + 20}.`;
    });

    // #6 Crash recovery
    await run(6, 'Crash recovery resets stale processing op to pending and preserves fresh op', async () => {
      const staleTime = new Date(Date.now() - 5 * 60 * 1000).toISOString();
      const freshTime = new Date().toISOString();

      await driverA.execute(
        `INSERT INTO sync_queue (
          operation_id, seq, entity_type, entity_id, operation_type,
          payload, created_at, retry_count, status, processing_started_at,
          idempotency_key, owner_user_id, client_schema_version
        ) VALUES ('op-stale', 9001, 'group', 'g-s', 'INSERT', '{}', ?, 0, 'processing', ?, 'op-stale', ?, 1),
                 ('op-fresh', 9002, 'group', 'g-f', 'INSERT', '{}', ?, 0, 'processing', ?, 'op-fresh', ?, 1)`,
        [staleTime, staleTime, userA, freshTime, freshTime, userA],
      );

      const recovered = await repoA.recoverStaleProcessingOperations(userA, 2 * 60 * 1000);
      assert.equal(recovered, 1);
      const staleRow = await driverA.query<{ status: string; idempotency_key: string }>(
        "SELECT status, idempotency_key FROM sync_queue WHERE operation_id = 'op-stale'",
      );
      const freshRow = await driverA.query<{ status: string }>(
        "SELECT status FROM sync_queue WHERE operation_id = 'op-fresh'",
      );
      assert.equal(staleRow[0]?.status, 'pending');
      assert.equal(staleRow[0]?.idempotency_key, 'op-stale');
      assert.equal(freshRow[0]?.status, 'processing');
      return 'Stale processing op recovered to pending with preserved idempotency_key; fresh op untouched.';
    });

    // #7 Offline restart persistence
    await run(7, 'Pending operations and idempotency keys survive full offline close/reopen', async () => {
      const beforeStats = await repoA.getOutboxStats(userA);
      const beforeCount = (await repoA.findAll(userA)).length;
      await driverA.close();

      // Reopen the SAME SQLite file from disk
      const restartedDriver = new RealNodeSqliteDriver(tmpDir);
      const restartedAdapter = new MobileDatabaseAdapter(restartedDriver);
      const restartedRepo = new SqliteGroupRepository(restartedDriver);
      await restartedAdapter.initialize(userA);

      const afterStats = await restartedRepo.getOutboxStats(userA);
      const afterCount = (await restartedRepo.findAll(userA)).length;
      assert.equal(afterCount, beforeCount);
      assert.equal(afterStats.pending, beforeStats.pending);
      assert.equal(afterStats.processing, beforeStats.processing);
      await restartedDriver.close();
      return `Persisted ${afterCount} groups and ${afterStats.pending} pending outbox ops across disk restart.`;
    });

    // #8 Account switching & isolation
    await run(8, 'Account switching isolates alice DB file from bob DB file', async () => {
      const d = new RealNodeSqliteDriver(tmpDir);
      const adapter = new MobileDatabaseAdapter(d);
      const repo = new SqliteGroupRepository(d);
      await adapter.initialize(userB);
      assert.equal(adapter.getActiveDbName(), getSqliteDbNameForUser(userB));
      assert.equal((await repo.findAll(userB)).length, 0);
      assert.equal((await repo.listOutboxOperations(userB)).length, 0);

      // Switch back to Alice -> her data and pending ops are completely intact
      await adapter.switchUser(userA);
      assert.ok((await repo.findAll(userA)).length >= 20);
      assert.ok((await repo.getOutboxStats(userA)).pending >= 20);
      await d.close();
      return 'Bob saw 0 Alice records; switching back restored all Alice groups and pending ops.';
    });

    // #9 Sync feature flag default false
    await run(9, 'Outbound sync feature flag defaults to false while Gate 3.5 is deferred', async () => {
      assert.equal(isSyncEngineEnabled(), false);
      assert.equal(isSyncEngineEnabled('false'), false);
      assert.equal(isSyncEngineEnabled('true'), true);
      return 'Production outbound sync remains gated off by default.';
    });

    // #10 CapacitorSqliteDriver hardened SQLiteConnection contract verification
    await run(10, 'CapacitorSqliteDriver handles isConnection/retrieveConnection, tx rollback masking, encryption guard, and idempotent close', async () => {
      const calls: string[] = [];
      const activeConnections = new Map<string, { opened: boolean }>();
      let failRollback = false;
      let closeCount = 0;

      const makeConn = (db: string): CapacitorSqliteDbConnection => ({
        async open() {
          calls.push(`conn.open:${db}`);
          activeConnections.set(db, { opened: true });
        },
        async close() {
          calls.push(`conn.close:${db}`);
          activeConnections.set(db, { opened: false });
        },
        async isDBOpen() {
          return { result: Boolean(activeConnections.get(db)?.opened) };
        },
        async execute(statements, transaction) {
          calls.push(`execute:${statements.trim()}:tx=${transaction}`);
          if (failRollback && statements.trim() === 'ROLLBACK;') {
            throw new Error('ROLLBACK_SECONDARY_ERROR');
          }
          return { changes: { changes: 0 } };
        },
        async run(statement, _values, transaction) {
          calls.push(`run:${statement.slice(0, 12)}:tx=${transaction}`);
          return { changes: { changes: 1 } };
        },
        async query() {
          calls.push('query');
          return { values: [] };
        },
      });

      const mockManager: CapacitorSqliteConnectionManager = {
        async isConnection(database) {
          const exists = activeConnections.has(database);
          calls.push(`isConnection:${database}=${exists}`);
          return { result: exists };
        },
        async retrieveConnection(database) {
          calls.push(`retrieveConnection:${database}`);
          return makeConn(database);
        },
        async createConnection(database, encrypted, mode) {
          calls.push(`createConnection:${database}:enc=${encrypted}:mode=${mode}`);
          activeConnections.set(database, { opened: false });
          return makeConn(database);
        },
        async closeConnection(database) {
          closeCount += 1;
          calls.push(`closeConnection:${database}`);
          activeConnections.delete(database);
        },
      };

      // 1) Refuses encrypted:true without a native Android Keystore keyProvider
      const unguardedEncrypted = new CapacitorSqliteDriver(mockManager, { encrypted: true });
      await assert.rejects(() => unguardedEncrypted.open('schoolhub_user_alice.db'), /NOT IMPLEMENTED/);

      // 2) First open creates connection; second open on same DB does not duplicate
      const capDriver = new CapacitorSqliteDriver(mockManager, { encrypted: false });
      await capDriver.open('schoolhub_user_alice.db');
      await capDriver.open('schoolhub_user_alice.db');
      assert.equal(calls.filter((c) => c.startsWith('createConnection:')).length, 1);

      // 3) Explicit transaction passes transaction: false on statements
      await capDriver.transaction(async () => {
        await capDriver.execute('SELECT 1;');
      });
      assert.ok(calls.includes('execute:BEGIN IMMEDIATE;:tx=false'));
      assert.ok(calls.includes('execute:SELECT 1;:tx=false'));
      assert.ok(calls.includes('execute:COMMIT;:tx=false'));

      // 4) Rollback error must NOT mask original error
      failRollback = true;
      await assert.rejects(
        () =>
          capDriver.transaction(async () => {
            throw new Error('ORIGINAL_TX_ERROR');
          }),
        /ORIGINAL_TX_ERROR/,
      );
      failRollback = false;

      // 5) Resume/existing connection uses retrieveConnection instead of createConnection
      const resumedDriver = new CapacitorSqliteDriver(mockManager, { encrypted: false });
      await resumedDriver.open('schoolhub_user_alice.db');
      assert.ok(calls.includes('isConnection:schoolhub_user_alice=true'));
      assert.ok(calls.includes('retrieveConnection:schoolhub_user_alice'));
      assert.equal(calls.filter((c) => c.startsWith('createConnection:')).length, 1);

      // 6) Idempotent double-close
      await resumedDriver.close();
      await resumedDriver.close();
      assert.equal(closeCount, 1);
      return 'Verified isConnection/retrieveConnection, duplicate-open prevention, unmasked rollback error, encryption guard, and idempotent double-close.';
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log('==================================================================');
  console.log('GATE 4 — ANDROID SQLITE REAL INTEGRATION TEST RESULTS (SQLite 3.x)');
  console.log('==================================================================');
  let passed = 0;
  for (const r of results) {
    if (r.passed) passed += 1;
    console.log(`[${r.passed ? 'PASS' : 'FAIL'}] #${r.num} ${r.name}`);
    console.log(`       -> ${r.details}`);
  }
  console.log('==================================================================');
  console.log(`Summary: ${passed}/${results.length} passed against REAL SQLite.`);
  process.exit(passed === results.length ? 0 : 1);
}

void main();
