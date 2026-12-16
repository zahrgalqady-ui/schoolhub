import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import {
  CursorExpiredError,
  isSyncEventEnvelope,
  parsePublishSeqBigInt,
  SUPPORTED_ENVELOPE_VERSION,
  SUPPORTED_EVENT_SCHEMA_VERSION,
  type InboundPullPage,
  type OutboundPushResult,
  type SyncEventEnvelope,
  type SyncQueueItem,
  type SyncTransport,
} from '../src/core/contracts.ts';
import { getDbForUser } from '../src/core/database/webDb.ts';
import { groupRepo } from '../src/core/repositories/repositories.ts';
import { HttpSyncTransport } from '../src/core/sync/HttpSyncTransport.ts';
import { isSyncEngineEnabled } from '../src/core/sync/syncFeatureFlag.ts';
import { coalesceQueuedEntityOperations, syncOutboxManager } from '../src/core/sync/SyncOutboxManager.ts';
import { WebSyncEngine } from '../src/core/sync/WebSyncEngine.ts';

type PullItem = InboundPullPage['items'][number];

function makeGroupEnvelope(overrides: Partial<SyncEventEnvelope> = {}): PullItem {
  const entityId = overrides.entity_id ?? '20000000-0000-4000-8000-000000000001';
  const seq = overrides.publish_seq ?? '9007199254740993';
  const occurredAt = overrides.occurred_at ?? '2026-12-15T10:00:00.000Z';
  const version = overrides.entity_version ?? 1;
  const payload =
    (overrides.payload as Record<string, unknown> | undefined) ?? {
      id: entityId,
      name: 'Grade 10 - A',
      grade_level: 'Grade 10',
      academic_year_id: '30000000-0000-4000-8000-000000000001',
      academic_year: '2026-2027',
      version,
      updated_at: occurredAt,
      deleted_at: null,
    };

  return {
    id: entityId,
    updated_at: String(payload.updated_at ?? occurredAt),
    version,
    deleted_at: (payload.deleted_at as string | null | undefined) ?? null,
    event_id: overrides.event_id ?? crypto.randomUUID(),
    publish_seq: seq,
    entity_type: 'group',
    entity_id: entityId,
    event_type: overrides.event_type ?? 'GROUP_CREATED',
    envelope_version: overrides.envelope_version ?? SUPPORTED_ENVELOPE_VERSION,
    event_schema_version: overrides.event_schema_version ?? SUPPORTED_EVENT_SCHEMA_VERSION,
    ignorable: overrides.ignorable ?? false,
    entity_version: version,
    actor_user_id: overrides.actor_user_id ?? 'user-a',
    correlation_id: overrides.correlation_id ?? null,
    occurred_at: occurredAt,
    payload,
  };
}

class MockTransport implements SyncTransport {
  pushImpl: (userId: string, item: SyncQueueItem) => Promise<OutboundPushResult> = async () => ({
    status: 'ok',
    httpStatus: 200,
  });
  pullImpl: (userId: string, entityType: string, cursor: string | null, limit: number) => Promise<InboundPullPage> =
    async () => ({ items: [], nextCursor: null, hasMore: false });

  pushOperation(userId: string, item: SyncQueueItem): Promise<OutboundPushResult> {
    return this.pushImpl(userId, item);
  }
  pullChanges(userId: string, entityType: string, cursor: string | null, limit: number): Promise<InboundPullPage> {
    return this.pullImpl(userId, entityType, cursor, limit);
  }
}

async function runTests(): Promise<void> {
  const results: string[] = [];
  const pass = (name: string) => {
    results.push(`PASS: ${name}`);
    console.log(`PASS: ${name}`);
  };

  // 1. Sync feature flag disabled by default
  assert.equal(isSyncEngineEnabled(), false, 'VITE_ENABLE_SYNC_ENGINE must default to false');
  assert.equal(isSyncEngineEnabled('false'), false);
  assert.equal(isSyncEngineEnabled('true'), true);
  pass('1. Feature flag defaults to disabled');

  // 2. SyncEventEnvelope snake_case contract & BIGINT precision
  const env1 = makeGroupEnvelope({ publish_seq: '9007199254740993' });
  const env2 = makeGroupEnvelope({ publish_seq: '9007199254740994' });
  assert.equal(isSyncEventEnvelope(env1), true);
  assert.equal(
    (parsePublishSeqBigInt(env2.publish_seq) ?? 0n) > (parsePublishSeqBigInt(env1.publish_seq) ?? 0n),
    true,
  );
  assert.equal(parsePublishSeqBigInt('abc'), null);
  assert.equal(isSyncEventEnvelope({ id: 'x', name: 'flat' }), false);
  pass('2. SyncEventEnvelope snake_case validation and BIGINT precision');

  // 3. HttpSyncTransport maps 410 CURSOR_EXPIRED to CursorExpiredError and preserves 503 code
  {
    const t410 = new HttpSyncTransport({
      baseUrl: 'http://localhost:3000',
      fetchFn: async () =>
        new Response(JSON.stringify({ code: 'CURSOR_EXPIRED', error: 'Cursor expired' }), {
          status: 410,
          headers: { 'content-type': 'application/json' },
        }),
    });
    await assert.rejects(
      () => t410.pullChanges('user-a', 'group', 'old-cursor', 50),
      (err: unknown) => err instanceof CursorExpiredError,
    );

    const t503 = new HttpSyncTransport({
      baseUrl: 'http://localhost:3000',
      fetchFn: async () =>
        new Response(JSON.stringify({ code: 'SYNC_SCHEMA_NOT_MIGRATED', error: 'Not migrated' }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        }),
    });
    const res503 = await t503.pushOperation('user-a', {
      operation_id: crypto.randomUUID(),
      seq: 1,
      entity_type: 'group',
      entity_id: '20000000-0000-4000-8000-000000000099',
      operation_type: 'INSERT',
      payload: JSON.stringify({ name: 'Test' }),
      created_at: new Date().toISOString(),
      retry_count: 0,
      status: 'pending',
      idempotency_key: crypto.randomUUID(),
      owner_user_id: 'user-a',
      client_schema_version: 1,
    });
    assert.equal(res503.status, 'retryable_error');
    assert.equal(res503.httpStatus, 503);
    assert.equal(res503.code, 'SYNC_SCHEMA_NOT_MIGRATED');
  }
  pass('3. HttpSyncTransport handles 410 CURSOR_EXPIRED and 503 SYNC_SCHEMA_NOT_MIGRATED');

  // 4. All 4 group lifecycle events + BIGINT ordering + event_id deduplication
  {
    const userId = 'user-lifecycle';
    const transport = new MockTransport();
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userId);
    const gid = '20000000-0000-4000-8000-000000000010';
    const dupEventId = 'e1000000-0000-4000-8000-000000000001';

    const page1: PullItem[] = [
      makeGroupEnvelope({
        event_id: 'e1000000-0000-4000-8000-000000000002',
        publish_seq: '9007199254740995',
        entity_id: gid,
        event_type: 'GROUP_UPDATED',
        entity_version: 2,
        payload: {
          id: gid,
          name: 'Grade 10 - Updated',
          grade_level: 'Grade 10',
          academic_year_id: '30000000-0000-4000-8000-000000000001',
          academic_year: '2026-2027',
          version: 2,
          updated_at: '2026-12-15T10:01:00.000Z',
          deleted_at: null,
        },
      }),
      makeGroupEnvelope({
        event_id: dupEventId,
        publish_seq: '9007199254740993',
        entity_id: gid,
        event_type: 'GROUP_CREATED',
        entity_version: 1,
        payload: {
          id: gid,
          name: 'Grade 10 - Initial',
          grade_level: 'Grade 10',
          academic_year_id: '30000000-0000-4000-8000-000000000001',
          academic_year: '2026-2027',
          version: 1,
          updated_at: '2026-12-15T10:00:00.000Z',
          deleted_at: null,
        },
      }),
      makeGroupEnvelope({
        event_id: dupEventId,
        publish_seq: '9007199254740994',
        entity_id: gid,
        event_type: 'GROUP_CREATED',
        entity_version: 1,
      }),
    ];

    transport.pullImpl = async () => ({
      items: page1,
      nextCursor: 'seq:9007199254740995',
      pageEndSeq: '9007199254740995',
      hasMore: false,
    });
    await engine.runInboundSync('group');
    let local = await groupRepo.findById(gid, userId);
    assert.ok(local);
    assert.equal(local.name, 'Grade 10 - Updated');
    assert.equal(local.version, 2);
    assert.equal(local.deleted_at ?? null, null);

    // GROUP_ARCHIVED
    transport.pullImpl = async () => ({
      items: [
        makeGroupEnvelope({
          event_id: 'e1000000-0000-4000-8000-000000000003',
          publish_seq: '9007199254740996',
          entity_id: gid,
          event_type: 'GROUP_ARCHIVED',
          entity_version: 3,
          payload: {
            id: gid,
            name: 'Grade 10 - Updated',
            grade_level: 'Grade 10',
            academic_year_id: '30000000-0000-4000-8000-000000000001',
            academic_year: '2026-2027',
            version: 3,
            updated_at: '2026-12-15T10:02:00.000Z',
            deleted_at: '2026-12-15T10:02:00.000Z',
          },
        }),
      ],
      nextCursor: 'seq:9007199254740996',
      pageEndSeq: '9007199254740996',
      hasMore: false,
    });
    await engine.runInboundSync('group');
    local = await groupRepo.findById(gid, userId);
    assert.ok(local?.deleted_at, 'GROUP_ARCHIVED must set deleted_at');
    assert.equal(local?.version, 3);

    // GROUP_RESTORED (authorized by server)
    transport.pullImpl = async () => ({
      items: [
        makeGroupEnvelope({
          event_id: 'e1000000-0000-4000-8000-000000000004',
          publish_seq: '9007199254740997',
          entity_id: gid,
          event_type: 'GROUP_RESTORED',
          entity_version: 4,
          payload: {
            id: gid,
            name: 'Grade 10 - Updated',
            grade_level: 'Grade 10',
            academic_year_id: '30000000-0000-4000-8000-000000000001',
            academic_year: '2026-2027',
            version: 4,
            updated_at: '2026-12-15T10:03:00.000Z',
            deleted_at: null,
          },
        }),
      ],
      nextCursor: 'seq:9007199254740997',
      pageEndSeq: '9007199254740997',
      hasMore: false,
    });
    await engine.runInboundSync('group');
    local = await groupRepo.findById(gid, userId);
    assert.equal(local?.deleted_at ?? null, null, 'GROUP_RESTORED must clear deleted_at');
    assert.equal(local?.version, 4);
  }
  pass('4. Four group lifecycle events, BIGINT ordering, and event_id deduplication');

  // 5. Unsupported envelope_version rejected even when ignorable; non-ignorable unknown schema halts without advancing cursor
  {
    const userId = 'user-schema-gate';
    const cursorKey = `${userId}::group`;
    const transport = new MockTransport();
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userId);
    const db = getDbForUser(userId);

    transport.pullImpl = async () => ({
      items: [
        makeGroupEnvelope({
          event_id: 'e2000000-0000-4000-8000-000000000001',
          publish_seq: '10',
          entity_id: '20000000-0000-4000-8000-000000000020',
          event_type: 'GROUP_CREATED',
        }),
      ],
      nextCursor: 'seq:10',
      pageEndSeq: '10',
      hasMore: false,
    });
    await engine.runInboundSync('group');
    const cursorBefore = await db.sync_cursors.get(cursorKey);
    assert.equal(cursorBefore?.cursor, 'seq:10');

    // Unsupported envelope_version (even with ignorable: true) MUST reject
    transport.pullImpl = async () => ({
      items: [
        makeGroupEnvelope({
          event_id: 'e2000000-0000-4000-8000-000000000002',
          publish_seq: '11',
          envelope_version: 99,
          ignorable: true,
        }),
      ],
      nextCursor: 'seq:11',
      pageEndSeq: '11',
      hasMore: false,
    });
    await assert.rejects(() => engine.runInboundSync('group'));
    const cursorAfterBadEnv = await db.sync_cursors.get(cursorKey);
    assert.equal(cursorAfterBadEnv?.cursor, 'seq:10');

    // Unknown schema with ignorable: false MUST halt without advancing cursor
    transport.pullImpl = async () => ({
      items: [
        makeGroupEnvelope({
          event_id: 'e2000000-0000-4000-8000-000000000003',
          publish_seq: '12',
          event_schema_version: 99,
          ignorable: false,
        }),
      ],
      nextCursor: 'seq:12',
      pageEndSeq: '12',
      hasMore: false,
    });
    await assert.rejects(() => engine.runInboundSync('group'));
    const cursorAfterNonIgnorable = await db.sync_cursors.get(cursorKey);
    assert.equal(cursorAfterNonIgnorable?.cursor, 'seq:10');

    // Unknown schema with ignorable: true SHOULD skip safely and advance cursor
    transport.pullImpl = async () => ({
      items: [
        makeGroupEnvelope({
          event_id: 'e2000000-0000-4000-8000-000000000004',
          publish_seq: '13',
          event_schema_version: 99,
          ignorable: true,
        }),
      ],
      nextCursor: 'seq:13',
      pageEndSeq: '13',
      hasMore: false,
    });
    await engine.runInboundSync('group');
    const cursorAfterIgnorable = await db.sync_cursors.get(cursorKey);
    assert.equal(cursorAfterIgnorable?.cursor, 'seq:13');
  }
  pass('5. Envelope/schema version gating and safe cursor preservation');

  // 6. Local RESTORE forbidden in OutboxManager and WebSyncEngine
  {
    const userId = 'user-restore-block';
    const db = getDbForUser(userId);
    const baseOp: SyncQueueItem = {
      operation_id: crypto.randomUUID(),
      seq: 1,
      entity_type: 'group',
      entity_id: '20000000-0000-4000-8000-000000000030',
      operation_type: 'RESTORE',
      payload: JSON.stringify({ id: '20000000-0000-4000-8000-000000000030', deleted_at: null }),
      created_at: new Date().toISOString(),
      retry_count: 0,
      status: 'pending',
      idempotency_key: crypto.randomUUID(),
      owner_user_id: userId,
      client_schema_version: 1,
    };
    await assert.rejects(() =>
      coalesceQueuedEntityOperations(db, [baseOp], { id: baseOp.entity_id }, 1, { id: baseOp.entity_id }),
    );

    const transport = new MockTransport();
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userId);
    await db.sync_queue.add(baseOp);

    let pushCalled = false;
    transport.pushImpl = async () => {
      pushCalled = true;
      return { status: 'ok', httpStatus: 200 };
    };
    await engine.runOutboundSync();
    assert.equal(pushCalled, false, 'Local RESTORE must never be pushed to server');
    const updatedOp = await db.sync_queue.get(baseOp.operation_id);
    assert.equal(updatedOp?.status, 'failed');
    assert.match(String(updatedOp?.error_message ?? ''), /LOCAL_RESTORE_FORBIDDEN/i);
  }
  pass('6. Local RESTORE forbidden in OutboxManager and WebSyncEngine');

  // 7. 503 SYNC_SCHEMA_NOT_MIGRATED preserves pending operations cleanly
  {
    const userId = 'user-503';
    const transport = new MockTransport();
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userId);

    await groupRepo.save(
      {
        id: '20000000-0000-4000-8000-000000000040',
        name: 'Pending Group',
        grade_level: 'Grade 11',
        academic_year_id: '30000000-0000-4000-8000-000000000001',
        academic_year: '2026-2027',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        deleted_at: null,
        device_id: 'test-device',
      },
      userId,
    );

    transport.pushImpl = async () => ({
      status: 'retryable_error',
      httpStatus: 503,
      code: 'SYNC_SCHEMA_NOT_MIGRATED',
      errorMessage: 'Schema not migrated',
    });

    const summary = await engine.runOutboundSync();
    assert.equal(summary.schemaNotMigrated, true);
    const stats = await syncOutboxManager.getQueueStats(userId);
    assert.equal(stats.pending, 1, 'Pending operation must remain intact after 503');
    assert.equal(stats.failed, 0);
  }
  pass('7. 503 SYNC_SCHEMA_NOT_MIGRATED preserves pending operations');

  // 8. CursorExpiredError clears local cursor and rethrows for full recovery
  {
    const userId = 'user-cursor-exp';
    const cursorKey = `${userId}::group`;
    const transport = new MockTransport();
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userId);
    const db = getDbForUser(userId);
    await db.sync_cursors.put({
      key: cursorKey,
      user_id: userId,
      entity_type: 'group',
      cursor: 'seq:1',
      updated_at: new Date().toISOString(),
    });
    transport.pullImpl = async () => {
      throw new CursorExpiredError('expired');
    };
    await assert.rejects(
      () => engine.runInboundSync('group'),
      (err: unknown) => err instanceof CursorExpiredError,
    );
    const cursorAfter = await db.sync_cursors.get(cursorKey);
    assert.equal(cursorAfter, undefined, 'Expired cursor must be cleared');
  }
  pass('8. CursorExpiredError clears local cursor cleanly');

  // 9. Account isolation & unsent-ops logout guard
  {
    const userA = 'user-iso-a';
    const userB = 'user-iso-b';
    const transport = new MockTransport();
    const engine = new WebSyncEngine(transport);
    await engine.setAuthenticatedUser(userA);
    await groupRepo.save(
      {
        id: '20000000-0000-4000-8000-000000000050',
        name: 'Private Group A',
        grade_level: 'Grade 9',
        academic_year_id: '30000000-0000-4000-8000-000000000001',
        academic_year: '2026-2027',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        deleted_at: null,
        device_id: 'test-device',
      },
      userA,
    );

    const logoutBlocked = await engine.logout({ userId: userA, force: false });
    assert.equal(logoutBlocked.unsentCount, 1);
    assert.equal(logoutBlocked.cleared, false);

    await engine.setAuthenticatedUser(userB);
    const groupsB = await groupRepo.findAll(userB);
    assert.equal(groupsB.length, 0, 'User B must never see User A local records');

    const logoutForced = await engine.logout({ userId: userA, force: true });
    assert.equal(logoutForced.cleared, true);
  }
  pass('9. Account isolation and unsent-ops logout guard');

  console.log(`\nTotal passed: ${results.length}/9`);
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
