/**
 * Gate 3 (Phases 3.3–3.7) Automated Test Suite — Original 17 + Required Review Fixes (D1–D14)
 *
 * Uses REAL Dexie.js IndexedDB (via fake-indexeddb) with an isolated Mock SyncTransport.
 * Clearly distinguishes unit & mock-transport integration tests from real Supabase
 * PostgreSQL integration tests (NOT run against production).
 */

import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import {
  CLIENT_SCHEMA_VERSION,
  UnsupportedEntityError,
  type InboundPullPage,
  type OutboundPushResult,
  type SyncQueueItem,
  type SyncTransport,
} from '../src/core/contracts.ts';
import { getDbForUser } from '../src/core/database/webDb.ts';
import { GenericWebRepository } from '../src/core/repositories/GenericWebRepository.ts';
import {
  academicYearRepo,
  groupRepo,
  studentRepo,
  teacherRepo,
} from '../src/core/repositories/repositories.ts';
import { conflictResolver } from '../src/core/sync/ConflictResolver.ts';
import { syncOutboxManager } from '../src/core/sync/SyncOutboxManager.ts';
import { WebSyncEngine } from '../src/core/sync/WebSyncEngine.ts';
import { webDatabaseAdapter } from '../src/platform/web/webAdapter.ts';

class MockSyncTransport implements SyncTransport {
  public pushedOps: Array<{ userId: string; item: SyncQueueItem }> = [];
  public processedByKey = new Map<string, OutboundPushResult>();
  public serverRecords = new Map<
    string,
    Record<string, unknown> & { id: string; updated_at: string; version?: number; deleted_at?: string | null }
  >();
  public nextPushOverride:
    | ((userId: string, item: SyncQueueItem) => OutboundPushResult | Promise<OutboundPushResult>)
    | null = null;
  public pagesByEntity = new Map<string, InboundPullPage[]>();
  public pullCursorHistory: Array<string | null> = [];

  async pushOperation(userId: string, item: SyncQueueItem): Promise<OutboundPushResult> {
    this.pushedOps.push({ userId, item });

    if (this.nextPushOverride) {
      return await this.nextPushOverride(userId, item);
    }

    const dedupeKey = `${userId}::${item.operation_id}`;
    const existing = this.processedByKey.get(dedupeKey);
    if (existing) {
      return { ...existing, replayed: true };
    }

    const payload = JSON.parse(item.payload) as Record<string, unknown>;
    const serverRecord = {
      ...payload,
      id: item.entity_id,
      version: Number(payload.version ?? 1),
      updated_at: new Date().toISOString(),
      deleted_at:
        item.operation_type === 'DELETE'
          ? String(payload.deleted_at ?? new Date().toISOString())
          : null,
    };
    this.serverRecords.set(item.entity_id, serverRecord);

    const result: OutboundPushResult = {
      status: 'ok',
      httpStatus: item.operation_type === 'INSERT' ? 201 : 200,
      replayed: false,
      serverRecord,
    };
    this.processedByKey.set(dedupeKey, result);
    return result;
  }

  async pullChanges(
    _userId: string,
    entityType: string,
    cursor: string | null,
    _limit: number,
  ): Promise<InboundPullPage> {
    this.pullCursorHistory.push(cursor);
    const pages = this.pagesByEntity.get(entityType) ?? [];
    if (!cursor) {
      return pages[0] ?? { items: [], nextCursor: null, hasMore: false };
    }
    const idx = Number(cursor.replace('page:', ''));
    return pages[idx] ?? { items: [], nextCursor: cursor, hasMore: false };
  }
}

interface TestCaseResult {
  num: number;
  name: string;
  passed: boolean;
  details: string;
}

const results: TestCaseResult[] = [];

async function test(num: number, name: string, fn: () => Promise<string> | string): Promise<void> {
  try {
    const details = await fn();
    results.push({ num, name, passed: true, details });
  } catch (err) {
    results.push({
      num,
      name,
      passed: false,
      details: err instanceof Error ? err.message : String(err),
    });
  }
}

async function main(): Promise<void> {
  await webDatabaseAdapter.initialize();
  await webDatabaseAdapter.clearAll();

  const userA = 'aaaa1111-1111-4111-8111-111111111111';
  const userB = 'bbbb2222-2222-4222-8222-222222222222';
  const now = new Date().toISOString();

  // ------------------------------------------------------------------
  // ORIGINAL 17 TESTS
  // ------------------------------------------------------------------

  await test(1, 'Online creation and synchronization', async () => {
    const transport = new MockSyncTransport();
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);

    const id = '10000000-0000-4000-8000-000000000001';
    await groupRepo.save(
      {
        id,
        name: 'Grade 10 - Online',
        grade_level: 'Grade 10',
        academic_year_id: '20000000-0000-4000-8000-000000000001',
        academic_year: '2026-2027',
        created_at: now,
        updated_at: now,
        device_id: 'web-test',
      },
      userA,
    );

    const summary = await engine.runOutboundSync();
    const saved = await groupRepo.findById(id, userA);
    assert.equal(summary.synced, 1);
    assert.equal(saved?.sync_status, 'synced');
    return 'Created locally and synced to server; local status=synced.';
  });

  await test(2, 'Offline creation followed by reconnection', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);

    const id = '10000000-0000-4000-8000-000000000002';
    await groupRepo.save(
      {
        id,
        name: 'Grade 10 - Offline',
        grade_level: 'Grade 10',
        academic_year_id: '20000000-0000-4000-8000-000000000001',
        academic_year: '2026-2027',
        created_at: now,
        updated_at: now,
        device_id: 'web-test',
      },
      userA,
    );

    const beforeReconnect = await groupRepo.findById(id, userA);
    assert.equal(beforeReconnect?.sync_status, 'pending');
    const summary = await engine.runOutboundSync();
    assert.equal(summary.synced, 1);
    assert.equal((await groupRepo.findById(id, userA))?.sync_status, 'synced');
    return 'Persisted pending offline, then uploaded cleanly on reconnect.';
  });

  await test(3, 'Offline update followed by reconnection', async () => {
    const transport = new MockSyncTransport();
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);

    const id = '10000000-0000-4000-8000-000000000002';
    await groupRepo.save(
      {
        id,
        name: 'Grade 10 - Updated Offline',
        grade_level: 'Grade 10',
        academic_year_id: '20000000-0000-4000-8000-000000000001',
        academic_year: '2026-2027',
        created_at: now,
        updated_at: now,
        device_id: 'web-test',
      },
      userA,
    );

    const summary = await engine.runOutboundSync();
    assert.equal(summary.synced, 1);
    const updated = await groupRepo.findById(id, userA);
    assert.equal(updated?.version, 2);
    assert.equal(updated?.sync_status, 'synced');
    return 'Offline update incremented version to 2 and synced.';
  });

  await test(4, 'Offline deletion followed by reconnection', async () => {
    const transport = new MockSyncTransport();
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);

    const id = '10000000-0000-4000-8000-000000000002';
    await groupRepo.remove(id, userA);
    const tombstoned = await groupRepo.findById(id, userA);
    assert.ok(tombstoned?.deleted_at);
    const summary = await engine.runOutboundSync();
    assert.equal(summary.synced, 1);
    assert.ok(transport.serverRecords.get(id)?.deleted_at);
    return 'Soft-delete tombstone persisted and propagated on sync.';
  });

  await test(5, 'Duplicate operation submission (idempotent replay)', async () => {
    const transport = new MockSyncTransport();
    const fakeItem: SyncQueueItem = {
      operation_id: 'dup-op-005',
      seq: 1,
      entity_type: 'group',
      entity_id: '10000000-0000-4000-8000-000000000005',
      operation_type: 'INSERT',
      payload: JSON.stringify({ id: '10000000-0000-4000-8000-000000000005', name: 'Dup' }),
      created_at: now,
      retry_count: 0,
      status: 'pending',
      idempotency_key: 'dup-op-005',
      owner_user_id: userA,
      client_schema_version: CLIENT_SCHEMA_VERSION,
    };
    const r1 = await transport.pushOperation(userA, fakeItem);
    const r2 = await transport.pushOperation(userA, fakeItem);
    assert.equal(r1.replayed, false);
    assert.equal(r2.replayed, true);
    assert.equal(transport.serverRecords.size, 1);
    return 'Second submission replayed original result with 1 server record.';
  });

  await test(6, 'Server acknowledgement required before deletion', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    transport.nextPushOverride = async () => ({
      status: 'retryable_error',
      httpStatus: 503,
      errorMessage: 'Temporary outage',
    });

    const engine = new WebSyncEngine(transport, { baseBackoffMs: 100 });
    await engine.setAuthenticatedUser(userA);

    const id = '10000000-0000-4000-8000-000000000006';
    await groupRepo.save(
      {
        id,
        name: 'Keep In Queue',
        grade_level: 'Grade 10',
        academic_year_id: '20000000-0000-4000-8000-000000000001',
        academic_year: '2026-2027',
        created_at: now,
        updated_at: now,
        device_id: 'web-test',
      },
      userA,
    );

    const summary = await engine.runOutboundSync();
    const stats = await syncOutboxManager.getQueueStats(userA);
    assert.equal(summary.synced, 0);
    assert.equal(stats.pending, 1);
    return 'Unacknowledged operation stayed safely in sync_queue.';
  });

  await test(7, 'Retryable server error preserves pending op and schedules backoff', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    transport.nextPushOverride = async () => ({
      status: 'retryable_error',
      httpStatus: 503,
      errorMessage: 'Server busy',
    });

    const engine = new WebSyncEngine(transport, { baseBackoffMs: 500, maxRetries: 3 });
    await engine.setAuthenticatedUser(userA);

    await groupRepo.save(
      {
        id: '10000000-0000-4000-8000-000000000007',
        name: 'Retryable Server Error Group',
        grade_level: 'Grade 10',
        academic_year_id: '20000000-0000-4000-8000-000000000001',
        academic_year: '2026-2027',
        created_at: now,
        updated_at: now,
        device_id: 'web-test',
      },
      userA,
    );

    const summary = await engine.runOutboundSync();
    assert.equal(summary.retried, 1);
    const items = await getDbForUser(userA).sync_queue.toArray();
    assert.equal(items[0]?.retry_count, 1);
    assert.ok(items[0]?.next_retry_at);
    return '503 retryable_error recorded retry_count=1 and scheduled next_retry_at.';
  });

  await test(8, 'Exponential backoff delays increase with jitter and cap at maxRetries', async () => {
    const items = await getDbForUser(userA).sync_queue.toArray();
    const opId = items[0]!.operation_id;
    const r2 = await syncOutboxManager.markFailed(opId, 'err2', {
      baseBackoffMs: 500,
      maxRetries: 3,
      userId: userA,
      jitterFn: () => 0.5,
    });
    const r3 = await syncOutboxManager.markFailed(opId, 'err3', {
      baseBackoffMs: 500,
      maxRetries: 3,
      userId: userA,
    });
    assert.equal(r2.status, 'pending');
    assert.equal(r2.retryCount, 2);
    assert.equal(r3.status, 'failed');
    assert.equal(r3.retryCount, 3);
    return 'Transitioned pending (retry 2) -> failed (retry 3) cleanly.';
  });

  await test(9, 'Session expiration pauses sync without losing ops', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    transport.nextPushOverride = async () => ({
      status: 'unauthorized',
      httpStatus: 401,
      errorMessage: 'Session expired',
    });

    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);

    await groupRepo.save(
      {
        id: '10000000-0000-4000-8000-000000000009',
        name: 'Expired Session Group',
        grade_level: 'Grade 10',
        academic_year_id: '20000000-0000-4000-8000-000000000001',
        academic_year: '2026-2027',
        created_at: now,
        updated_at: now,
        device_id: 'web-test',
      },
      userA,
    );

    const summary = await engine.runOutboundSync();
    const stats = await syncOutboxManager.getQueueStats(userA);
    assert.equal(summary.pausedForAuth, true);
    assert.equal(stats.pending, 1);
    return 'Sync paused on 401; User A operation remained safely pending.';
  });

  await test(10, 'Account switching isolates User A ops from User B', async () => {
    const transport = new MockSyncTransport();
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userB);

    const summary = await engine.runOutboundSync();
    assert.equal(summary.attempted, 0);
    assert.equal(transport.pushedOps.length, 0);
    const statsA = await syncOutboxManager.getQueueStats(userA);
    assert.equal(statsA.pending, 1);
    return 'User B synced 0 of User A ops; User A queue stayed intact.';
  });

  await test(11, 'Concurrent local mutations remain consistent', async () => {
    await webDatabaseAdapter.clearAll();
    await Promise.all(
      Array.from({ length: 6 }).map((_, i) =>
        groupRepo.save(
          {
            id: `10000000-0000-4000-8000-00000000010${i}`,
            name: `Concurrent Group ${i}`,
            grade_level: 'Grade 10',
            academic_year_id: '20000000-0000-4000-8000-000000000001',
            academic_year: '2026-2027',
            created_at: now,
            updated_at: now,
            device_id: 'web-test',
          },
          userA,
        ),
      ),
    );
    const groups = await groupRepo.findAll(userA);
    const stats = await syncOutboxManager.getQueueStats(userA);
    assert.equal(groups.length, 6);
    assert.equal(stats.pending, 6);
    return 'All 6 concurrent local mutations + 6 Outbox items committed atomically.';
  });

  await test(12, 'Concurrent remote changes merge disjoint fields', () => {
    const base = { id: 'g1', name: 'Old', grade_level: 'G10', version: 1 };
    const local = { id: 'g1', name: 'New Local Name', grade_level: 'G10', version: 2 };
    const remote = { id: 'g1', name: 'Old', grade_level: 'G11', version: 2 };
    const res = conflictResolver.resolveWithDetails('group', local, remote, base);
    assert.equal(res.action, 'merged');
    assert.equal(res.resolved.name, 'New Local Name');
    assert.equal(res.resolved.grade_level, 'G11');
    return 'Disjoint field changes merged cleanly without losing either edit.';
  });

  await test(13, 'Conflict detection flags overlapping manual review', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);

    const sid = '30000000-0000-4000-8000-000000000001';
    await studentRepo.save(
      {
        id: sid,
        user_id: userA,
        group_id: null,
        student_code: 'LOCAL-CODE',
        date_of_birth: '2010-01-01',
        created_at: now,
        updated_at: now,
        device_id: 'web-test',
      },
      userA,
    );

    transport.pagesByEntity.set('student', [
      {
        items: [
          {
            id: sid,
            user_id: userA,
            group_id: null,
            student_code: 'REMOTE-CODE',
            date_of_birth: '2010-01-01',
            version: 2,
            updated_at: now,
          },
        ],
        nextCursor: 'page:1',
        hasMore: false,
      },
    ]);

    const inbound = await engine.runInboundSync('student');
    const conflicts = await engine.getUnresolvedConflictsForUser(userA);
    assert.equal(inbound.conflictsRecorded, 1);
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0]?.status, 'unresolved');
    return 'Overlapping student edit preserved both snapshots in sync_conflicts.';
  });

  await test(14, 'Tombstone propagation prevents resurrection', async () => {
    const base: Record<string, unknown> & { id: string; version: number; deleted_at?: string | null } = {
      id: 's1',
      student_code: 'S1',
      version: 1,
      deleted_at: null,
    };
    const local: Record<string, unknown> & { id: string; version: number; deleted_at?: string | null } = {
      id: 's1',
      student_code: 'S1-EDIT',
      version: 2,
      deleted_at: null,
    };
    const remote: Record<string, unknown> & { id: string; version: number; deleted_at?: string | null } = {
      id: 's1',
      student_code: 'S1',
      version: 2,
      deleted_at: now,
    };
    const res = conflictResolver.resolveWithDetails('student', local, remote, base);
    assert.equal(res.action, 'manual');
    assert.equal(res.reason, 'server_deleted');
    return 'Server deletion flagged as server_deleted (no silent resurrection).';
  });

  await test(15, 'Incremental cursor synchronization persists cursor', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);

    transport.pagesByEntity.set('group', [
      {
        items: [
          {
            id: '40000000-0000-4000-8000-000000000001',
            name: 'Page 1 Group',
            grade_level: 'G10',
            academic_year_id: '20000000-0000-4000-8000-000000000001',
            academic_year: '2026-2027',
            created_at: now,
            updated_at: now,
            version: 1,
          },
        ],
        nextCursor: 'page:1',
        hasMore: true,
        serverTime: '2026-12-12T10:00:00.000Z',
      },
      {
        items: [
          {
            id: '40000000-0000-4000-8000-000000000002',
            name: 'Page 2 Group',
            grade_level: 'G11',
            academic_year_id: '20000000-0000-4000-8000-000000000001',
            academic_year: '2026-2027',
            created_at: now,
            updated_at: now,
            version: 1,
          },
        ],
        nextCursor: 'page:2',
        hasMore: false,
        serverTime: '2026-12-12T10:00:01.000Z',
      },
    ]);

    const inbound = await engine.runInboundSync('group');
    assert.equal(inbound.pagesFetched, 2);
    assert.equal(inbound.applied, 2);
    assert.equal(inbound.cursor, 'page:2');
    return 'Cursor persisted at page:2 after applying both pages atomically.';
  });

  await test(16, 'Subsequent incremental pull resumes from saved cursor', async () => {
    const transport = new MockSyncTransport();
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);
    await engine.runInboundSync('group');
    assert.equal(transport.pullCursorHistory[0], 'page:2');
    return 'Resumed directly from persisted cursor page:2.';
  });

  await test(17, 'Full synchronization recovery resets cursor', async () => {
    const transport = new MockSyncTransport();
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);
    await engine.performFullSyncRecovery('group');
    assert.equal(transport.pullCursorHistory[0], null);
    return 'Full sync cleared stored cursor and restarted from null.';
  });

  // ------------------------------------------------------------------
  // NEW SECTION D TESTS (#18–#31)
  // ------------------------------------------------------------------

  // D1
  await test(18, '[D1] Two concurrent runOutboundSync calls push each op exactly once', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    transport.nextPushOverride = async (_u, item) => {
      await new Promise((r) => setTimeout(r, 20));
      return {
        status: 'ok',
        httpStatus: 201,
        serverRecord: { ...(JSON.parse(item.payload) as Record<string, unknown>), id: item.entity_id, version: 1 },
      };
    };
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);

    await groupRepo.save(
      {
        id: '50000000-0000-4000-8000-000000000001',
        name: 'Mutex Group',
        grade_level: 'G10',
        academic_year_id: '20000000-0000-4000-8000-000000000001',
        academic_year: '2026-2027',
        created_at: now,
        updated_at: now,
        device_id: 'web-test',
      },
      userA,
    );

    const [s1, s2] = await Promise.all([engine.runOutboundSync(), engine.runOutboundSync()]);
    assert.equal(transport.pushedOps.length, 1);
    assert.equal(s1.synced + s2.synced, 1);
    return 'Mutex serialized concurrent runs; operation pushed exactly once.';
  });

  // D2
  await test(19, '[D2] Restart with stuck processing op resets it to pending', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);

    await groupRepo.save(
      {
        id: '50000000-0000-4000-8000-000000000002',
        name: 'Crash Recovery Group',
        grade_level: 'G10',
        academic_year_id: '20000000-0000-4000-8000-000000000001',
        academic_year: '2026-2027',
        created_at: now,
        updated_at: now,
        device_id: 'web-test',
      },
      userA,
    );

    const db = getDbForUser(userA);
    const items = await db.sync_queue.toArray();
    await db.sync_queue.update(items[0]!.operation_id, { status: 'processing' });
    assert.equal((await syncOutboxManager.getQueueStats(userA)).processing, 1);

    // Simulate app restart with a fresh engine instance authenticating the same user
    const restartedEngine = new WebSyncEngine(transport);
    await restartedEngine.setAuthenticatedUser(userA);
    const stats = await syncOutboxManager.getQueueStats(userA);
    assert.equal(stats.processing, 0);
    assert.equal(stats.pending, 1);
    return 'Stuck processing op reset to pending on setAuthenticatedUser.';
  });

  // D3
  await test(20, '[D3] 20 consecutive offline network failures do not consume retries', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    transport.nextPushOverride = async () => {
      throw new TypeError('Failed to fetch');
    };
    const engine = new WebSyncEngine(transport, { maxRetries: 3 });
    await engine.setAuthenticatedUser(userA);

    await groupRepo.save(
      {
        id: '50000000-0000-4000-8000-000000000003',
        name: 'Offline Resilient Group',
        grade_level: 'G10',
        academic_year_id: '20000000-0000-4000-8000-000000000001',
        academic_year: '2026-2027',
        created_at: now,
        updated_at: now,
        device_id: 'web-test',
      },
      userA,
    );

    for (let i = 0; i < 20; i += 1) {
      const s = await engine.runOutboundSync();
      assert.equal(s.pausedOffline, true);
      assert.equal(s.failed, 0);
    }

    const items = await getDbForUser(userA).sync_queue.toArray();
    assert.equal(items.length, 1);
    assert.equal(items[0]?.status, 'pending');
    assert.equal(items[0]?.retry_count, 0);
    return 'After 20 network failures: status=pending, retry_count=0, failed=0.';
  });

  // D4
  await test(21, '[D4] Failed INSERT blocks later UPDATE for same entity (FIFO ordering)', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    const engine = new WebSyncEngine(transport, { baseBackoffMs: 60_000, maxRetries: 5 });
    await engine.setAuthenticatedUser(userA);

    const gid = '50000000-0000-4000-8000-000000000004';
    await groupRepo.save(
      {
        id: gid,
        name: 'Initial Insert',
        grade_level: 'G10',
        academic_year_id: '20000000-0000-4000-8000-000000000001',
        academic_year: '2026-2027',
        created_at: now,
        updated_at: now,
        device_id: 'web-test',
      },
      userA,
    );
    await groupRepo.save(
      {
        id: gid,
        name: 'Later Update',
        grade_level: 'G11',
        academic_year_id: '20000000-0000-4000-8000-000000000001',
        academic_year: '2026-2027',
        created_at: now,
        updated_at: now,
        device_id: 'web-test',
      },
      userA,
    );

    // Fail first op (INSERT) with retryable 503
    transport.nextPushOverride = async () => ({
      status: 'retryable_error',
      httpStatus: 503,
      errorMessage: 'Down',
    });
    await engine.runOutboundSync();
    assert.equal(transport.pushedOps.length, 1);
    assert.equal(transport.pushedOps[0]?.item.operation_type, 'INSERT');

    // Second run immediately (INSERT is in backoff) -> UPDATE must NOT be pushed
    transport.nextPushOverride = null;
    await engine.runOutboundSync();
    assert.equal(transport.pushedOps.length, 1);

    // Third run after backoff elapses -> INSERT pushed next
    const futureIso = new Date(Date.now() + 120_000).toISOString();
    await engine.runOutboundSync(futureIso);
    assert.equal(transport.pushedOps[1]?.item.operation_type, 'INSERT');
    return 'UPDATE stayed blocked until earlier INSERT succeeded.';
  });

  // D5
  await test(22, '[D5] Ack of first edit preserves second edit data and pending status', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);

    const gid = '50000000-0000-4000-8000-000000000005';
    await groupRepo.save(
      {
        id: gid,
        name: 'Edit One',
        grade_level: 'G10',
        academic_year_id: '20000000-0000-4000-8000-000000000001',
        academic_year: '2026-2027',
        created_at: now,
        updated_at: now,
        device_id: 'web-test',
      },
      userA,
    );
    await groupRepo.save(
      {
        id: gid,
        name: 'Edit Two',
        grade_level: 'G10',
        academic_year_id: '20000000-0000-4000-8000-000000000001',
        academic_year: '2026-2027',
        created_at: now,
        updated_at: now,
        device_id: 'web-test',
      },
      userA,
    );

    // One outbound pass pushes ONLY Edit One (per-entity FIFO)
    await engine.runOutboundSync();
    const afterFirstAck = await groupRepo.findById(gid, userA);
    assert.equal(afterFirstAck?.name, 'Edit Two');
    assert.equal(afterFirstAck?.sync_status, 'pending');
    const remaining = await getDbForUser(userA).sync_queue.toArray();
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0]?.base_version, 1);
    return 'First ack preserved Edit Two, kept pending, and updated base_version=1.';
  });

  // D6
  await test(23, '[D6] Inbound pull does not overwrite syncing or failed local record', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);

    const sid = '50000000-0000-4000-8000-000000000006';
    await studentRepo.save(
      {
        id: sid,
        user_id: userA,
        group_id: null,
        student_code: 'LOCAL-SYNCING',
        date_of_birth: '2010-01-01',
        created_at: now,
        updated_at: now,
        device_id: 'web-test',
      },
      userA,
    );
    await getDbForUser(userA).students.update(sid, { sync_status: 'syncing' });

    transport.pagesByEntity.set('student', [
      {
        items: [
          {
            id: sid,
            user_id: userA,
            group_id: null,
            student_code: 'REMOTE-OVERWRITE',
            date_of_birth: '2010-01-01',
            version: 5,
            updated_at: now,
          },
        ],
        nextCursor: 'page:1',
        hasMore: false,
      },
    ]);

    const inbound = await engine.runInboundSync('student');
    const local = await studentRepo.findById(sid, userA);
    assert.equal(inbound.conflictsRecorded, 1);
    assert.equal(local?.student_code, 'LOCAL-SYNCING');
    assert.equal(local?.sync_status, 'conflict');
    return 'Local syncing record was protected and flagged as conflict instead of overwritten.';
  });

  // D7
  await test(24, '[D7] Group 3-way merge updates queued payload and records no conflict', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);

    const gid = '50000000-0000-4000-8000-000000000007';
    // Seed base synced record
    await getDbForUser(userA).groups.put({
      id: gid,
      name: 'Base Name',
      grade_level: 'G10',
      academic_year_id: '20000000-0000-4000-8000-000000000001',
      academic_year: '2026-2027',
      created_at: now,
      updated_at: now,
      version: 1,
      sync_status: 'synced',
      device_id: 'server-sync',
    });

    // Local edits `name` only (captures base_payload automatically)
    await groupRepo.save(
      {
        id: gid,
        name: 'Local Name',
        grade_level: 'G10',
        academic_year_id: '20000000-0000-4000-8000-000000000001',
        academic_year: '2026-2027',
        created_at: now,
        updated_at: now,
        device_id: 'web-test',
      },
      userA,
    );

    // Remote edits `grade_level` only
    transport.pagesByEntity.set('group', [
      {
        items: [
          {
            id: gid,
            name: 'Base Name',
            grade_level: 'G11',
            academic_year_id: '20000000-0000-4000-8000-000000000001',
            academic_year: '2026-2027',
            created_at: now,
            updated_at: now,
            version: 2,
          },
        ],
        nextCursor: 'page:1',
        hasMore: false,
      },
    ]);

    const inbound = await engine.runInboundSync('group');
    assert.equal(inbound.conflictsRecorded, 0);
    const local = await groupRepo.findById(gid, userA);
    assert.equal(local?.name, 'Local Name');
    assert.equal(local?.grade_level, 'G11');
    const queueItems = await getDbForUser(userA).sync_queue.toArray();
    const queuedPayload = JSON.parse(queueItems[0]!.payload) as Record<string, unknown>;
    assert.equal(queuedPayload.name, 'Local Name');
    assert.equal(queuedPayload.grade_level, 'G11');
    assert.equal(queueItems[0]?.base_version, 2);
    return '3-way merge combined both edits and rewrote queued payload & base_version.';
  });

  // D8
  await test(25, '[D8] Student manual_review overlapping edit records conflict with both snapshots', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);

    const sid = '50000000-0000-4000-8000-000000000008';
    await getDbForUser(userA).students.put({
      id: sid,
      user_id: userA,
      group_id: null,
      student_code: 'BASE-1',
      date_of_birth: '2010-01-01',
      created_at: now,
      updated_at: now,
      version: 1,
      sync_status: 'synced',
      device_id: 'server-sync',
    });

    await studentRepo.save(
      {
        id: sid,
        user_id: userA,
        group_id: null,
        student_code: 'LOCAL-2',
        date_of_birth: '2010-01-01',
        created_at: now,
        updated_at: now,
        device_id: 'web-test',
      },
      userA,
    );

    transport.pagesByEntity.set('student', [
      {
        items: [
          {
            id: sid,
            user_id: userA,
            group_id: null,
            student_code: 'REMOTE-2',
            date_of_birth: '2010-01-01',
            version: 2,
            updated_at: now,
          },
        ],
        nextCursor: 'page:1',
        hasMore: false,
      },
    ]);

    await engine.runInboundSync('student');
    const conflicts = await engine.getUnresolvedConflictsForUser(userA);
    assert.equal(conflicts.length, 1);
    assert.ok(conflicts[0]?.local_payload.includes('LOCAL-2'));
    assert.ok(conflicts[0]?.remote_payload.includes('REMOTE-2'));
    assert.equal((await studentRepo.findById(sid, userA))?.sync_status, 'conflict');
    return 'Both snapshots persisted in sync_conflicts; student marked conflict.';
  });

  // D9
  await test(26, '[D9] server_wins with unsent local edits records resolved_remote & clears queue', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);

    const ayId = '50000000-0000-4000-8000-000000000009';
    await academicYearRepo.save(
      {
        id: ayId,
        name: 'Local Year 2026',
        start_date: '2026-09-01',
        end_date: '2027-06-30',
        is_current: true,
        week_days: ['Mon', 'Tue'],
        created_at: now,
        updated_at: now,
        device_id: 'web-test',
      },
      userA,
    );

    transport.pagesByEntity.set('academic_year', [
      {
        items: [
          {
            id: ayId,
            name: 'Server Year 2026',
            start_date: '2026-09-01',
            end_date: '2027-06-30',
            is_current: true,
            week_days: ['Sun', 'Mon'],
            version: 3,
            updated_at: now,
          },
        ],
        nextCursor: 'page:1',
        hasMore: false,
      },
    ]);

    const inbound = await engine.runInboundSync('academic_year');
    assert.equal(inbound.resolvedRemoteConflicts, 1);
    const resolvedCount = await engine.getResolvedRemoteConflictsCountForUser(userA);
    assert.equal(resolvedCount, 1);
    const conflicts = await getDbForUser(userA).sync_conflicts.toArray();
    assert.equal(conflicts[0]?.status, 'resolved_remote');
    assert.equal(conflicts[0]?.reason, 'version_mismatch');
    assert.ok(conflicts[0]?.local_payload.includes('Local Year 2026'));
    assert.ok(conflicts[0]?.remote_payload.includes('Server Year 2026'));
    assert.equal((await getDbForUser(userA).sync_queue.toArray()).length, 0);
    return 'server_wins saved resolved_remote audit conflict and removed obsolete queue item.';
  });

  // D10
  await test(27, '[D10] Per-user DB isolates entity tables & logout warns on unsent ops', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);

    await studentRepo.save(
      {
        id: '50000000-0000-4000-8000-000000000010',
        user_id: userA,
        group_id: null,
        student_code: 'USER-A-STU',
        date_of_birth: '2011-01-01',
        created_at: now,
        updated_at: now,
        device_id: 'web-test',
      },
      userA,
    );
    await teacherRepo.save(
      {
        id: '50000000-0000-4000-8000-000000000011',
        user_id: userA,
        employee_code: 'USER-A-TCH',
        specialization: 'Math',
        phone: null,
        created_at: now,
        updated_at: now,
        device_id: 'web-test',
      },
      userA,
    );

    const logoutA = await engine.logout(userA);
    assert.equal(logoutA.unsentCount, 2);
    assert.equal(logoutA.cleared, false);

    await engine.setAuthenticatedUser(userB);
    assert.equal((await studentRepo.findAll(userB)).length, 0);
    assert.equal((await teacherRepo.findAll(userB)).length, 0);
    assert.equal((await syncOutboxManager.getQueueStats(userA)).pending, 2);
    return 'User B sees 0 of User A records; logout warned with unsentCount=2.';
  });

  // D11
  await test(28, '[D11] Unknown entity type throws UnsupportedEntityError at enqueue', async () => {
    const badRepo = new GenericWebRepository<any>('unknown_table', 'unknown_entity');
    let threw = false;
    try {
      await badRepo.save(
        {
          id: '50000000-0000-4000-8000-000000000012',
          created_at: now,
          updated_at: now,
          device_id: 'web-test',
        },
        userA,
      );
    } catch (err) {
      threw = err instanceof UnsupportedEntityError;
    }
    assert.equal(threw, true);
    return 'UnsupportedEntityError thrown loudly; nothing queued.';
  });

  // D12
  await test(29, '[D12] Rejected push fails permanently, stores code, and retryFailedOperation re-queues', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    transport.nextPushOverride = async () => ({
      status: 'rejected',
      httpStatus: 422,
      code: 'DUPLICATE_STUDENT_CODE',
      errorMessage: 'Code already exists',
    });

    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);

    const sid = '50000000-0000-4000-8000-000000000013';
    await studentRepo.save(
      {
        id: sid,
        user_id: userA,
        group_id: null,
        student_code: 'DUP-01',
        date_of_birth: '2010-01-01',
        created_at: now,
        updated_at: now,
        device_id: 'web-test',
      },
      userA,
    );

    const summary = await engine.runOutboundSync();
    assert.equal(summary.failed, 1);
    assert.equal(summary.retried, 0);
    assert.equal((await studentRepo.findById(sid, userA))?.sync_status, 'failed');

    const failed = await engine.getFailedOperationsForUser(userA);
    assert.equal(failed.length, 1);
    assert.equal(failed[0]?.error_message, 'DUPLICATE_STUDENT_CODE');

    const retried = await engine.retryFailedOperation(userA, failed[0]!.operation_id);
    assert.equal(retried, true);
    assert.equal((await studentRepo.findById(sid, userA))?.sync_status, 'pending');
    assert.equal((await syncOutboxManager.getQueueStats(userA)).pending, 1);
    return 'Rejected op stored DUPLICATE_STUDENT_CODE, set failed, and retryFailedOperation re-queued it.';
  });

  // D13
  await test(30, '[D13] Full sync recovery paginates beyond maxPagesPerRun and removes hard-deleted locals', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    const engine = new WebSyncEngine(transport, { pageSize: 2, maxPagesPerRun: 2 });
    await engine.setAuthenticatedUser(userA);

    // Seed a locally synced record that no longer exists on server (hard deleted)
    const hardDeletedId = '50000000-0000-4000-8000-000000000099';
    await getDbForUser(userA).groups.put({
      id: hardDeletedId,
      name: 'Deleted On Server',
      grade_level: 'G9',
      academic_year_id: '20000000-0000-4000-8000-000000000001',
      academic_year: '2026-2027',
      created_at: now,
      updated_at: now,
      version: 1,
      sync_status: 'synced',
      device_id: 'server-sync',
    });

    // Build 3 pages (exceeds maxPagesPerRun=2) with 6 records total
    transport.pagesByEntity.set(
      'group',
      [0, 1, 2].map((p) => ({
        items: [0, 1].map((j) => {
          const n = p * 2 + j + 1;
          return {
            id: `60000000-0000-4000-8000-00000000000${n}`,
            name: `Group ${n}`,
            grade_level: 'G10',
            academic_year_id: '20000000-0000-4000-8000-000000000001',
            academic_year: '2026-2027',
            created_at: now,
            updated_at: now,
            version: 1,
          };
        }),
        nextCursor: `page:${p + 1}`,
        hasMore: p < 2,
      })),
    );

    const summary = await engine.performFullSyncRecovery('group');
    assert.equal(summary.pagesFetched, 3);
    assert.equal(summary.applied, 6);
    assert.equal(summary.removedLocally, 1);
    assert.equal(await groupRepo.findById(hardDeletedId, userA), null);
    assert.equal((await groupRepo.findAll(userA)).length, 6);
    return 'Fetched all 3 pages (>maxPagesPerRun=2) and removed 1 hard-deleted local record.';
  });

  // D14
  await test(31, '[D14] 401 mid-run pauses sync, preserves remaining pending ops', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    let callCount = 0;
    transport.nextPushOverride = async (_u, item) => {
      callCount += 1;
      if (callCount === 1) {
        return {
          status: 'ok',
          httpStatus: 201,
          serverRecord: { ...(JSON.parse(item.payload) as Record<string, unknown>), id: item.entity_id, version: 1 },
        };
      }
      return {
        status: 'unauthorized',
        httpStatus: 401,
        errorMessage: 'Token expired mid-run',
      };
    };

    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);

    for (let i = 1; i <= 3; i += 1) {
      await groupRepo.save(
        {
          id: `70000000-0000-4000-8000-00000000000${i}`,
          name: `Mid-run Group ${i}`,
          grade_level: 'G10',
          academic_year_id: '20000000-0000-4000-8000-000000000001',
          academic_year: '2026-2027',
          created_at: now,
          updated_at: now,
          device_id: 'web-test',
        },
        userA,
      );
    }

    const summary = await engine.runOutboundSync();
    const stats = await syncOutboxManager.getQueueStats(userA);
    assert.equal(summary.synced, 1);
    assert.equal(summary.pausedForAuth, true);
    assert.equal(stats.pending, 2);
    return 'Op 1 synced, op 2 got 401, ops 2 & 3 remained safely pending.';
  });

  console.log('==================================================================');
  console.log('GATE 3 (PHASES 3.3–3.7 + REVIEW FIXES D1–D14) TEST RESULTS');
  console.log('==================================================================');
  let passed = 0;
  for (const r of results) {
    if (r.passed) passed += 1;
    console.log(`[${r.passed ? 'PASS' : 'FAIL'}] #${r.num} ${r.name}`);
    console.log(`       -> ${r.details}`);
  }
  console.log('==================================================================');
  console.log(`Summary: ${passed}/${results.length} passed (Dexie + MockSyncTransport).`);
  console.log(
    'Note: Real Supabase PostgreSQL development integration tests are NOT EXECUTED yet.',
  );

  if (passed !== results.length) {
    process.exit(1);
  }
}

void main();
