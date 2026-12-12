/**
 * Gate 3 (Phases 3.3–3.7) Automated Test Suite — Original 17 + Round 1 (D1–D14) + Round 2 (R1–R11)
 *
 * Uses REAL Dexie.js IndexedDB (via fake-indexeddb) with an isolated Mock SyncTransport.
 * Clearly distinguishes unit & mock-transport integration tests from real Supabase
 * PostgreSQL integration tests (NOT run against production).
 */

import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import {
  NetworkError,
  SyncProtocolError,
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

class FaultyAckEngine extends WebSyncEngine {
  public failNextAck = false;

  protected override async acknowledgeOutboundSuccess(
    userId: string,
    item: SyncQueueItem,
    serverRecord?: Record<string, unknown> & { id: string; version?: number; deleted_at?: string | null },
  ): Promise<void> {
    if (this.failNextAck) {
      this.failNextAck = false;
      throw new Error('QuotaExceededError: Simulated local storage failure');
    }
    return super.acknowledgeOutboundSuccess(userId, item, serverRecord);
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
  // ORIGINAL 17 TESTS (STRENGTHENED PER ROUND 2)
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

  // STRENGTHENED #5: Exercise the ENGINE with the same operation_id pushed twice
  await test(5, 'Duplicate operation submission through engine (idempotent replay)', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    const engine = new FaultyAckEngine(transport);
    await engine.setAuthenticatedUser(userA);

    const gid = '10000000-0000-4000-8000-000000000005';
    await groupRepo.save(
      {
        id: gid,
        name: 'Engine Replay Group',
        grade_level: 'G10',
        academic_year_id: '20000000-0000-4000-8000-000000000001',
        academic_year: '2026-2027',
        created_at: now,
        updated_at: now,
        device_id: 'web-test',
      },
      userA,
    );

    // First run succeeds on server, fails local ack -> op stays pending with same operation_id
    engine.failNextAck = true;
    const s1 = await engine.runOutboundSync();
    assert.equal(s1.retried, 1);
    assert.equal(transport.serverRecords.size, 1);

    // Second run replays the exact same operation_id through the engine
    const s2 = await engine.runOutboundSync();
    assert.equal(s2.synced, 1);
    assert.equal(s2.replayed, 1);
    assert.equal(transport.pushedOps.length, 2);
    assert.equal(
      transport.pushedOps[0]?.item.operation_id,
      transport.pushedOps[1]?.item.operation_id,
    );
    assert.equal(transport.serverRecords.size, 1);
    return 'Engine replayed same operation_id after lost local ack; 1 server record.';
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

  // STRENGTHENED #8: Assert 80-120% jitter range and 60s cap using jitterFn
  await test(8, 'Exponential backoff jitter range (80%-120%) and 60s cap', async () => {
    const items = await getDbForUser(userA).sync_queue.toArray();
    const opId = items[0]!.operation_id;

    // Reset retry_count to 0 to test jitter deterministically
    await getDbForUser(userA).sync_queue.update(opId, { retry_count: 0, status: 'pending' });
    const tLow = Date.now();
    const rLow = await syncOutboxManager.markFailed(opId, 'low', {
      baseBackoffMs: 1000,
      maxRetries: 10,
      userId: userA,
      jitterFn: () => 0, // 0.8x = 800ms
    });
    const dLow = Date.parse(rLow.nextRetryAt!) - tLow;
    assert.ok(dLow >= 780 && dLow <= 900, `Expected ~800ms (80%), got ${dLow}ms`);

    await getDbForUser(userA).sync_queue.update(opId, { retry_count: 0, status: 'pending' });
    const tHigh = Date.now();
    const rHigh = await syncOutboxManager.markFailed(opId, 'high', {
      baseBackoffMs: 1000,
      maxRetries: 10,
      userId: userA,
      jitterFn: () => 1, // 1.2x = 1200ms
    });
    const dHigh = Date.parse(rHigh.nextRetryAt!) - tHigh;
    assert.ok(dHigh >= 1180 && dHigh <= 1300, `Expected ~1200ms (120%), got ${dHigh}ms`);

    // Assert 60s cap even with high retry_count and max jitter
    await getDbForUser(userA).sync_queue.update(opId, { retry_count: 9, status: 'pending' });
    const tCap = Date.now();
    const rCap = await syncOutboxManager.markFailed(opId, 'cap', {
      baseBackoffMs: 1000,
      maxRetries: 20,
      userId: userA,
      jitterFn: () => 1,
    });
    const dCap = Date.parse(rCap.nextRetryAt!) - tCap;
    assert.ok(dCap <= 60_050, `Expected <=60000ms cap, got ${dCap}ms`);
    return `Jitter verified: low=${dLow}ms, high=${dHigh}ms, cap=${dCap}ms (<=60s).`;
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

  // STRENGTHENED #13: Also assert no push happens for conflicted entity afterwards
  await test(13, 'Conflict detection flags manual review and blocks outbound push', async () => {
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

    const outbound = await engine.runOutboundSync();
    assert.equal(outbound.attempted, 0);
    assert.equal(transport.pushedOps.length, 0);
    assert.equal((await studentRepo.findById(sid, userA))?.sync_status, 'conflict');
    return 'Overlapping student edit recorded conflict, blocked op, and pushed nothing.';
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
  // ROUND 1 TESTS (#18–#31, STRENGTHENED #19, #20, #23, #25, #28)
  // ------------------------------------------------------------------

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

  await test(19, '[D2] Restart with stale processing op resets it to pending', async () => {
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
    const staleTime = new Date(Date.now() - 5 * 60_000).toISOString();
    await db.sync_queue.update(items[0]!.operation_id, {
      status: 'processing',
      processing_started_at: staleTime,
    });
    assert.equal((await syncOutboxManager.getQueueStats(userA)).processing, 1);

    const restartedEngine = new WebSyncEngine(transport);
    await restartedEngine.setAuthenticatedUser(userA);
    const stats = await syncOutboxManager.getQueueStats(userA);
    assert.equal(stats.processing, 0);
    assert.equal(stats.pending, 1);
    return 'Stale processing op reset to pending on setAuthenticatedUser.';
  });

  await test(20, '[D3] 20 consecutive NetworkError failures do not consume retries', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    transport.nextPushOverride = async () => {
      throw new NetworkError('Connection lost');
    };
    const engine = new WebSyncEngine(transport, {
      maxRetries: 3,
      scheduleRetry: () => 1,
      cancelScheduledRetry: () => {},
    });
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
    return 'After 20 NetworkErrors: status=pending, retry_count=0, failed=0.';
  });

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

    transport.nextPushOverride = async () => ({
      status: 'retryable_error',
      httpStatus: 503,
      errorMessage: 'Down',
    });
    await engine.runOutboundSync();
    assert.equal(transport.pushedOps.length, 1);
    assert.equal(transport.pushedOps[0]?.item.operation_type, 'INSERT');

    transport.nextPushOverride = null;
    await engine.runOutboundSync();
    assert.equal(transport.pushedOps.length, 1);

    const futureIso = new Date(Date.now() + 120_000).toISOString();
    await engine.runOutboundSync(futureIso);
    assert.equal(transport.pushedOps[1]?.item.operation_type, 'INSERT');
    return 'UPDATE stayed blocked until earlier INSERT succeeded.';
  });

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

    await engine.runOutboundSync();
    const afterFirstAck = await groupRepo.findById(gid, userA);
    assert.equal(afterFirstAck?.name, 'Edit Two');
    assert.equal(afterFirstAck?.sync_status, 'pending');
    const remaining = await getDbForUser(userA).sync_queue.toArray();
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0]?.base_version, 2); // Math.max(local=2, server=1)
    return 'First ack preserved Edit Two, kept pending, and never lowered version.';
  });

  // STRENGTHENED #23: Cover BOTH syncing AND failed
  await test(23, '[D6] Inbound pull does not overwrite syncing or failed local records', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);

    const s1 = '50000000-0000-4000-8000-000000000006';
    const s2 = '50000000-0000-4000-8000-000000000066';
    for (const [id, code, status] of [
      [s1, 'LOCAL-SYNCING', 'syncing'],
      [s2, 'LOCAL-FAILED', 'failed'],
    ] as const) {
      await studentRepo.save(
        {
          id,
          user_id: userA,
          group_id: null,
          student_code: code,
          date_of_birth: '2010-01-01',
          created_at: now,
          updated_at: now,
          device_id: 'web-test',
        },
        userA,
      );
      await getDbForUser(userA).students.update(id, { sync_status: status });
    }

    transport.pagesByEntity.set('student', [
      {
        items: [
          {
            id: s1,
            user_id: userA,
            group_id: null,
            student_code: 'REMOTE-OVERWRITE-1',
            date_of_birth: '2010-01-01',
            version: 5,
            updated_at: now,
          },
          {
            id: s2,
            user_id: userA,
            group_id: null,
            student_code: 'REMOTE-OVERWRITE-2',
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
    assert.equal(inbound.conflictsRecorded, 2);
    assert.equal((await studentRepo.findById(s1, userA))?.student_code, 'LOCAL-SYNCING');
    assert.equal((await studentRepo.findById(s1, userA))?.sync_status, 'conflict');
    assert.equal((await studentRepo.findById(s2, userA))?.student_code, 'LOCAL-FAILED');
    assert.equal((await studentRepo.findById(s2, userA))?.sync_status, 'conflict');
    return 'Both syncing and failed local records were protected from overwrite.';
  });

  await test(24, '[D7] Group 3-way merge updates queued payload and records no conflict', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);

    const gid = '50000000-0000-4000-8000-000000000007';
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

  // STRENGTHENED #25: Also assert no push happens for conflicted entity afterwards
  await test(25, '[D8] Student manual_review overlapping edit blocks outbound push', async () => {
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

    const outbound = await engine.runOutboundSync();
    assert.equal(outbound.attempted, 0);
    assert.equal(transport.pushedOps.length, 0);
    return 'Both snapshots saved, student marked conflict, outbound push blocked.';
  });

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

  // STRENGTHENED #28: Assert queue is empty after error
  await test(28, '[D11] Unknown entity type throws UnsupportedEntityError & queues nothing', async () => {
    await webDatabaseAdapter.clearAll();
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
    assert.equal((await getDbForUser(userA).sync_queue.toArray()).length, 0);
    return 'UnsupportedEntityError thrown loudly; sync_queue stayed empty.';
  });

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

  await test(30, '[D13] Full sync recovery paginates beyond maxPagesPerRun and removes hard-deleted locals', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    const engine = new WebSyncEngine(transport, { pageSize: 2, maxPagesPerRun: 2 });
    await engine.setAuthenticatedUser(userA);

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

  // ------------------------------------------------------------------
  // ROUND 2 NEW TESTS (#32–#49)
  // ------------------------------------------------------------------

  // R2-1 (#32)
  await test(32, '[R2-1] Inbound manual conflict blocks op; outbound pushes nothing', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);

    const sid = '80000000-0000-4000-8000-000000000001';
    await studentRepo.save(
      {
        id: sid,
        user_id: userA,
        group_id: null,
        student_code: 'STU-LOC',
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
            student_code: 'STU-REM',
            date_of_birth: '2010-01-01',
            version: 3,
            updated_at: now,
          },
        ],
        nextCursor: 'page:1',
        hasMore: false,
      },
    ]);

    await engine.runInboundSync('student');
    const stats = await syncOutboxManager.getQueueStats(userA);
    assert.equal(stats.blocked, 1);
    assert.equal(stats.pending, 0);

    const outbound = await engine.runOutboundSync();
    assert.equal(outbound.attempted, 0);
    assert.equal((await studentRepo.findById(sid, userA))?.sync_status, 'conflict');
    return 'Op moved to blocked; outbound pushed 0; record remained conflict.';
  });

  // R2-2 (#33)
  await test(33, '[R2-2] resolveConflictKeepLocal rebases op and pushes it', async () => {
    const transport = new MockSyncTransport();
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);

    const conflicts = await engine.getUnresolvedConflictsForUser(userA);
    assert.equal(conflicts.length, 1);
    const resolved = await engine.resolveConflictKeepLocal(userA, conflicts[0]!.id);
    assert.equal(resolved, true);

    const queued = await getDbForUser(userA).sync_queue.toArray();
    assert.equal(queued[0]?.status, 'pending');
    assert.equal(queued[0]?.base_version, 3);

    const outbound = await engine.runOutboundSync();
    assert.equal(outbound.synced, 1);
    const allConflicts = await getDbForUser(userA).sync_conflicts.toArray();
    assert.equal(allConflicts[0]?.status, 'resolved_local');
    assert.equal(allConflicts[0]?.resolved_by, 'user');
    return 'Rebased base_version=3, pushed op, marked conflict resolved_local.';
  });

  // R2-3 (#34)
  await test(34, '[R2-3] resolveConflictKeepRemote applies remote and drops blocked ops', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);

    const sid = '80000000-0000-4000-8000-000000000003';
    await studentRepo.save(
      {
        id: sid,
        user_id: userA,
        group_id: null,
        student_code: 'KEEP-REMOTE-LOC',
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
            student_code: 'KEEP-REMOTE-SRV',
            date_of_birth: '2010-01-01',
            version: 4,
            updated_at: now,
          },
        ],
        nextCursor: 'page:1',
        hasMore: false,
      },
    ]);
    await engine.runInboundSync('student');
    const conflicts = await engine.getUnresolvedConflictsForUser(userA);
    assert.equal(await engine.resolveConflictKeepRemote(userA, conflicts[0]!.id), true);

    assert.equal((await studentRepo.findById(sid, userA))?.student_code, 'KEEP-REMOTE-SRV');
    assert.equal((await studentRepo.findById(sid, userA))?.sync_status, 'synced');
    assert.equal((await getDbForUser(userA).sync_queue.toArray()).length, 0);
    const savedConflict = await getDbForUser(userA).sync_conflicts.get(conflicts[0]!.id);
    assert.equal(savedConflict?.status, 'resolved_remote');
    assert.equal(savedConflict?.resolved_by, 'user');
    return 'Applied remote record, deleted blocked op, marked resolved_remote.';
  });

  // R2-4 (#35)
  await test(35, '[R2-4] resolveConflictMerged writes one op with merged payload', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);

    const sid = '80000000-0000-4000-8000-000000000004';
    await studentRepo.save(
      {
        id: sid,
        user_id: userA,
        group_id: null,
        student_code: 'M-LOC',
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
            student_code: 'M-SRV',
            date_of_birth: '2010-05-05',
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

    await engine.resolveConflictMerged(userA, conflicts[0]!.id, {
      id: sid,
      user_id: userA,
      group_id: null,
      student_code: 'M-MERGED',
      date_of_birth: '2010-05-05',
      created_at: now,
    });

    const queue = await getDbForUser(userA).sync_queue.toArray();
    assert.equal(queue.length, 1);
    assert.equal(queue[0]?.status, 'pending');
    assert.equal(JSON.parse(queue[0]!.payload).student_code, 'M-MERGED');
    const outbound = await engine.runOutboundSync();
    assert.equal(outbound.synced, 1);
    assert.equal(transport.serverRecords.get(sid)?.student_code, 'M-MERGED');
    return 'Coalesced into 1 merged op and pushed M-MERGED cleanly.';
  });

  // R2-5 (#36)
  await test(36, '[R2-5] Repeated inbound pulls of same conflict create only ONE unresolved record', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);

    const sid = '80000000-0000-4000-8000-000000000005';
    await studentRepo.save(
      {
        id: sid,
        user_id: userA,
        group_id: null,
        student_code: 'DEDUP-LOC',
        date_of_birth: '2010-01-01',
        created_at: now,
        updated_at: now,
        device_id: 'web-test',
      },
      userA,
    );

    for (let v = 2; v <= 4; v += 1) {
      transport.pagesByEntity.set('student', [
        {
          items: [
            {
              id: sid,
              user_id: userA,
              group_id: null,
              student_code: `DEDUP-SRV-V${v}`,
              date_of_birth: '2010-01-01',
              version: v,
              updated_at: now,
            },
          ],
          nextCursor: `page:${v}`,
          hasMore: false,
        },
      ]);
      await engine.runInboundSync('student', { fullSync: true });
    }

    const conflicts = await engine.getUnresolvedConflictsForUser(userA);
    assert.equal(conflicts.length, 1);
    assert.ok(conflicts[0]?.local_payload.includes('DEDUP-LOC'));
    assert.ok(conflicts[0]?.remote_payload.includes('DEDUP-SRV-V4'));
    return '3 conflicting pulls produced 1 deduplicated conflict with latest remote snapshot.';
  });

  // R2-6 (#37)
  await test(37, '[R2-6] Plain TypeError is NOT treated as offline; op becomes failed', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    transport.nextPushOverride = async () => {
      throw new TypeError('Cannot read properties of undefined');
    };
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);

    const gid = '80000000-0000-4000-8000-000000000006';
    await groupRepo.save(
      {
        id: gid,
        name: 'Buggy Transport Group',
        grade_level: 'G10',
        academic_year_id: '20000000-0000-4000-8000-000000000001',
        academic_year: '2026-2027',
        created_at: now,
        updated_at: now,
        device_id: 'web-test',
      },
      userA,
    );

    const summary = await engine.runOutboundSync();
    assert.equal(summary.pausedOffline, false);
    assert.equal(summary.failed, 1);
    assert.equal((await groupRepo.findById(gid, userA))?.sync_status, 'failed');
    const failed = await engine.getFailedOperationsForUser(userA);
    assert.ok(failed[0]?.error_message?.includes('Cannot read properties of undefined'));
    return 'Plain TypeError marked op failed immediately (not hidden as offline).';
  });

  // R2-7 (#38)
  await test(38, '[R2-7] NetworkError keeps pending, unchanged retries, schedules offline timer', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    transport.nextPushOverride = async () => {
      throw new NetworkError('DNS failed');
    };
    const scheduledDelays: number[] = [];
    const engine = new WebSyncEngine(transport, {
      scheduleRetry: (_fn, delayMs) => {
        scheduledDelays.push(delayMs);
        return scheduledDelays.length;
      },
      cancelScheduledRetry: () => {},
      jitterFn: () => 0.5,
    });
    await engine.setAuthenticatedUser(userA);

    await groupRepo.save(
      {
        id: '80000000-0000-4000-8000-000000000007',
        name: 'Timer Group',
        grade_level: 'G10',
        academic_year_id: '20000000-0000-4000-8000-000000000001',
        academic_year: '2026-2027',
        created_at: now,
        updated_at: now,
        device_id: 'web-test',
      },
      userA,
    );

    const summary = await engine.runOutboundSync();
    assert.equal(summary.pausedOffline, true);
    assert.equal(scheduledDelays.length, 1);
    assert.ok(scheduledDelays[0]! >= 800 && scheduledDelays[0]! <= 1200);
    const items = await getDbForUser(userA).sync_queue.toArray();
    assert.equal(items[0]?.retry_count, 0);
    return `NetworkError scheduled offline timer (${scheduledDelays[0]}ms) with retry_count=0.`;
  });

  // R2-8 (#39)
  await test(39, '[R2-8] HTTP 429 retry_after_ms=30000 sets next_retry_at >= 30s ahead', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    transport.nextPushOverride = async () => ({
      status: 'retryable_error',
      httpStatus: 429,
      retry_after_ms: 30_000,
      errorMessage: 'Too many requests',
    });
    const engine = new WebSyncEngine(transport, { baseBackoffMs: 500 });
    await engine.setAuthenticatedUser(userA);

    await groupRepo.save(
      {
        id: '80000000-0000-4000-8000-000000000008',
        name: 'Rate Limited Group',
        grade_level: 'G10',
        academic_year_id: '20000000-0000-4000-8000-000000000001',
        academic_year: '2026-2027',
        created_at: now,
        updated_at: now,
        device_id: 'web-test',
      },
      userA,
    );

    const before = Date.now();
    await engine.runOutboundSync();
    const items = await getDbForUser(userA).sync_queue.toArray();
    const delta = Date.parse(items[0]!.next_retry_at!) - before;
    assert.ok(delta >= 29_900, `Expected >=30s delay, got ${delta}ms`);
    return `429 Retry-After respected: next_retry_at is ${delta}ms ahead.`;
  });

  // R2-9 (#40)
  await test(40, '[R2-9] Ack local failure resets op to pending, stops run, replay succeeds', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    const engine = new FaultyAckEngine(transport);
    await engine.setAuthenticatedUser(userA);

    for (const n of [1, 2]) {
      await groupRepo.save(
        {
          id: `80000000-0000-4000-8000-00000000001${n}`,
          name: `Ack Fail Group ${n}`,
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

    engine.failNextAck = true;
    const s1 = await engine.runOutboundSync();
    assert.equal(s1.retried, 1);
    assert.equal(s1.attempted, 1); // Stopped run after ack failure
    assert.equal((await syncOutboxManager.getQueueStats(userA)).pending, 2);

    const s2 = await engine.runOutboundSync();
    assert.equal(s2.synced, 2);
    assert.equal(s2.replayed, 1);
    return 'Ack failure reset op to pending, halted run, and next run replayed cleanly.';
  });

  // R2-10 (#41)
  await test(41, '[R2-10] 3 queued ops + remote disjoint edit coalesce into ONE op', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);

    const gid = '80000000-0000-4000-8000-000000000020';
    await getDbForUser(userA).groups.put({
      id: gid,
      name: 'Base',
      grade_level: 'G10',
      academic_year_id: '20000000-0000-4000-8000-000000000001',
      academic_year: '2026-2027',
      created_at: now,
      updated_at: now,
      version: 1,
      sync_status: 'synced',
      device_id: 'server-sync',
    });

    for (const name of ['Edit 1', 'Edit 2', 'Edit 3']) {
      await groupRepo.save(
        {
          id: gid,
          name,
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
    assert.equal((await getDbForUser(userA).sync_queue.toArray()).length, 3);

    transport.pagesByEntity.set('group', [
      {
        items: [
          {
            id: gid,
            name: 'Base',
            grade_level: 'G12',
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

    await engine.runInboundSync('group');
    const ops = await getDbForUser(userA).sync_queue.toArray();
    assert.equal(ops.length, 1);
    const payload = JSON.parse(ops[0]!.payload) as Record<string, unknown>;
    assert.equal(payload.name, 'Edit 3');
    assert.equal(payload.grade_level, 'G12');
    assert.equal(ops[0]?.base_version, 2);
    return '3 queued ops collapsed into 1 merged UPDATE with base_version=2.';
  });

  // R2-11 (#42)
  await test(42, '[R2-11] Two WebSyncEngine instances (tabs) on same DB push each op once', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    transport.nextPushOverride = async (_u, item) => {
      await new Promise((r) => setTimeout(r, 25));
      return {
        status: 'ok',
        httpStatus: 201,
        serverRecord: { ...(JSON.parse(item.payload) as Record<string, unknown>), id: item.entity_id, version: 1 },
      };
    };

    const tab1 = new WebSyncEngine(transport);
    const tab2 = new WebSyncEngine(transport);
    await tab1.setAuthenticatedUser(userA);
    await tab2.setAuthenticatedUser(userA);

    await groupRepo.save(
      {
        id: '80000000-0000-4000-8000-000000000021',
        name: 'Two Tab Group',
        grade_level: 'G10',
        academic_year_id: '20000000-0000-4000-8000-000000000001',
        academic_year: '2026-2027',
        created_at: now,
        updated_at: now,
        device_id: 'web-test',
      },
      userA,
    );

    const [r1, r2] = await Promise.all([tab1.runOutboundSync(), tab2.runOutboundSync()]);
    assert.equal(transport.pushedOps.length, 1);
    assert.equal(r1.synced + r2.synced, 1);
    return 'Cross-tab sync_meta lease serialized both engines; 1 push total.';
  });

  // R2-12 (#43)
  await test(43, '[R2-12] Fresh processing op is NOT stolen; stale processing op IS reset', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    const db = getDbForUser(userA);
    await db.open();

    const freshOpId = 'fresh-op-43';
    const staleOpId = 'stale-op-43';
    await db.sync_queue.bulkAdd([
      {
        operation_id: freshOpId,
        seq: 1,
        entity_type: 'group',
        entity_id: 'g-fresh',
        operation_type: 'INSERT',
        payload: '{}',
        created_at: now,
        retry_count: 0,
        status: 'processing',
        processing_started_at: new Date().toISOString(),
        idempotency_key: freshOpId,
        owner_user_id: userA,
        client_schema_version: 1,
      },
      {
        operation_id: staleOpId,
        seq: 2,
        entity_type: 'group',
        entity_id: 'g-stale',
        operation_type: 'INSERT',
        payload: '{}',
        created_at: now,
        retry_count: 0,
        status: 'processing',
        processing_started_at: new Date(Date.now() - 5 * 60_000).toISOString(),
        idempotency_key: staleOpId,
        owner_user_id: userA,
        client_schema_version: 1,
      },
    ]);

    const secondTab = new WebSyncEngine(transport, { staleProcessingThresholdMs: 120_000 });
    await secondTab.setAuthenticatedUser(userA);

    assert.equal((await db.sync_queue.get(freshOpId))?.status, 'processing');
    assert.equal((await db.sync_queue.get(staleOpId))?.status, 'pending');
    return 'Fresh op stayed processing; stale op (>2m) reset to pending.';
  });

  // R2-13 (#44)
  await test(44, '[R2-13] discardFailedOperation removes later dependent ops of same entity', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);

    const gid = '80000000-0000-4000-8000-000000000024';
    await groupRepo.save(
      {
        id: gid,
        name: 'First Op',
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
        name: 'Second Dependent Op',
        grade_level: 'G11',
        academic_year_id: '20000000-0000-4000-8000-000000000001',
        academic_year: '2026-2027',
        created_at: now,
        updated_at: now,
        device_id: 'web-test',
      },
      userA,
    );

    const ops = (await getDbForUser(userA).sync_queue.toArray()).sort((a, b) => a.seq - b.seq);
    await getDbForUser(userA).sync_queue.update(ops[0]!.operation_id, { status: 'failed' });

    const res = await engine.discardFailedOperation(userA, ops[0]!.operation_id);
    assert.equal(res.discarded, true);
    assert.equal(res.discardedCount, 2);
    assert.equal((await getDbForUser(userA).sync_queue.toArray()).length, 0);
    assert.equal(await groupRepo.findById(gid, userA), null);
    return 'Discarded failed op + 1 dependent op and removed unsent draft.';
  });

  // R2-14 (#45)
  await test(45, '[R2-14] Local DELETE vs remote edit (group) -> manual; deleted both sides -> no conflict', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);

    const g1 = '80000000-0000-4000-8000-000000000025';
    const g2 = '80000000-0000-4000-8000-000000000026';
    for (const id of [g1, g2]) {
      await getDbForUser(userA).groups.put({
        id,
        name: 'Orig',
        grade_level: 'G10',
        academic_year_id: '20000000-0000-4000-8000-000000000001',
        academic_year: '2026-2027',
        created_at: now,
        updated_at: now,
        version: 1,
        sync_status: 'synced',
        device_id: 'server-sync',
      });
      await groupRepo.remove(id, userA);
    }

    transport.pagesByEntity.set('group', [
      {
        items: [
          {
            id: g1,
            name: 'Remote Edited',
            grade_level: 'G10',
            academic_year_id: '20000000-0000-4000-8000-000000000001',
            academic_year: '2026-2027',
            created_at: now,
            updated_at: now,
            version: 2,
            deleted_at: null,
          },
          {
            id: g2,
            name: 'Orig',
            grade_level: 'G10',
            academic_year_id: '20000000-0000-4000-8000-000000000001',
            academic_year: '2026-2027',
            created_at: now,
            updated_at: now,
            version: 2,
            deleted_at: now,
          },
        ],
        nextCursor: 'page:1',
        hasMore: false,
      },
    ]);

    const inbound = await engine.runInboundSync('group');
    assert.equal(inbound.conflictsRecorded, 1);
    const conflicts = await engine.getUnresolvedConflictsForUser(userA);
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0]?.entity_id, g1);

    const g2Queue = await getDbForUser(userA).sync_queue
      .where('[entity_type+entity_id]')
      .equals(['group', g2])
      .toArray();
    assert.equal(g2Queue.length, 0);
    assert.equal((await groupRepo.findById(g2, userA))?.sync_status, 'synced');
    return 'Delete-vs-edit flagged manual conflict; both-deleted cleared queue with 0 conflicts.';
  });

  // R2-15 (#46)
  await test(46, '[R2-15] Stalled cursor with hasMore=true throws SyncProtocolError', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    transport.pullChanges = async () => ({
      items: [],
      nextCursor: 'same-cursor',
      hasMore: true,
    });
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);

    // Seed initial cursor so nextCursor === previousCursor immediately on page 1
    await getDbForUser(userA).sync_cursors.put({
      key: `${userA}::group`,
      user_id: userA,
      entity_type: 'group',
      cursor: 'same-cursor',
      updated_at: now,
    });

    let threw = false;
    try {
      await engine.runInboundSync('group');
    } catch (err) {
      threw = err instanceof SyncProtocolError;
    }
    assert.equal(threw, true);
    return 'SyncProtocolError thrown when server returned unchanged cursor with hasMore=true.';
  });

  // R2-16 (#47)
  await test(47, '[R2-16] 50 concurrent save() calls get unique monotonic seq & queue failure rolls back', async () => {
    await webDatabaseAdapter.clearAll();
    await Promise.all(
      Array.from({ length: 50 }).map((_, i) =>
        groupRepo.save(
          {
            id: `90000000-0000-4000-8000-000000000${String(i).padStart(3, '0')}`,
            name: `Seq Group ${i}`,
            grade_level: 'G10',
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

    const db = getDbForUser(userA);
    const seqs = (await db.sync_queue.toArray()).map((q) => q.seq).sort((a, b) => a - b);
    assert.equal(seqs.length, 50);
    assert.equal(new Set(seqs).size, 50);
    for (let i = 1; i < seqs.length; i += 1) {
      assert.equal(seqs[i], seqs[i - 1]! + 1);
    }

    // Force queue.add failure and verify entity write is rolled back
    const origAdd = db.sync_queue.add.bind(db.sync_queue);
    const rollbackId = '90000000-0000-4000-8000-000000000999';
    db.sync_queue.add = (() => {
      throw new Error('Forced outbox insert failure');
    }) as typeof db.sync_queue.add;

    let failed = false;
    try {
      await groupRepo.save(
        {
          id: rollbackId,
          name: 'Should Rollback',
          grade_level: 'G10',
          academic_year_id: '20000000-0000-4000-8000-000000000001',
          academic_year: '2026-2027',
          created_at: now,
          updated_at: now,
          device_id: 'web-test',
        },
        userA,
      );
    } catch {
      failed = true;
    } finally {
      db.sync_queue.add = origAdd;
    }

    assert.equal(failed, true);
    assert.equal(await groupRepo.findById(rollbackId, userA), null);
    return '50 concurrent saves got seq 1..50; forced queue error rolled back entity write.';
  });

  // R2-17 (#48)
  await test(48, '[R2-17] Local version never decreases on ack with lower server version', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    transport.nextPushOverride = async (_u, item) => ({
      status: 'ok',
      httpStatus: 200,
      serverRecord: {
        ...(JSON.parse(item.payload) as Record<string, unknown>),
        id: item.entity_id,
        version: 1, // Deliberately lower than local version 2
      },
    });
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);

    const gid = '91000000-0000-4000-8000-000000000001';
    await getDbForUser(userA).groups.put({
      id: gid,
      name: 'V1',
      grade_level: 'G10',
      academic_year_id: '20000000-0000-4000-8000-000000000001',
      academic_year: '2026-2027',
      created_at: now,
      updated_at: now,
      version: 1,
      sync_status: 'synced',
      device_id: 'server-sync',
    });
    await groupRepo.save(
      {
        id: gid,
        name: 'V2',
        grade_level: 'G10',
        academic_year_id: '20000000-0000-4000-8000-000000000001',
        academic_year: '2026-2027',
        created_at: now,
        updated_at: now,
        device_id: 'web-test',
      },
      userA,
    );

    await engine.runOutboundSync();
    const saved = await groupRepo.findById(gid, userA);
    assert.equal(saved?.version, 2);
    return 'Version stayed at 2 after server returned version 1.';
  });

  // R2-18 (#49)
  await test(49, '[R2-18] logout warns on blocked/pending/failed; logout({ force: true }) deletes DB', async () => {
    await webDatabaseAdapter.clearAll();
    const transport = new MockSyncTransport();
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);

    const db = getDbForUser(userA);
    await db.sync_queue.bulkAdd([
      {
        operation_id: 'op-blocked',
        seq: 1,
        entity_type: 'student',
        entity_id: 's1',
        operation_type: 'UPDATE',
        payload: '{}',
        created_at: now,
        retry_count: 0,
        status: 'blocked',
        idempotency_key: 'op-blocked',
        owner_user_id: userA,
        client_schema_version: 1,
      },
      {
        operation_id: 'op-failed',
        seq: 2,
        entity_type: 'student',
        entity_id: 's2',
        operation_type: 'UPDATE',
        payload: '{}',
        created_at: now,
        retry_count: 5,
        status: 'failed',
        idempotency_key: 'op-failed',
        owner_user_id: userA,
        client_schema_version: 1,
      },
    ]);

    const warn = await engine.logout(userA);
    assert.equal(warn.unsentCount, 2);
    assert.equal(warn.cleared, false);

    const forced = await engine.logout(userA, { force: true });
    assert.equal(forced.unsentCount, 2);
    assert.equal(forced.cleared, true);
    assert.equal((await syncOutboxManager.getQueueStats(userA)).blocked, 0);
    return 'logout warned on blocked+failed (unsentCount=2); force=true cleared DB.';
  });

  console.log('==================================================================');
  console.log('GATE 3 (ORIGINAL 17 + ROUND 1 D1–D14 + ROUND 2 R1–R11) RESULTS');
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
  process.exit(0);
}

void main();
