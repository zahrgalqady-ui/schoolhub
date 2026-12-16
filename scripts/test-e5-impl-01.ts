import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import {
  decodePublishSeqCursor,
  encodePublishSeqCursor,
  isCursorExpired,
} from '../server/lib/syncCursor.ts';
import {
  createSyncRouter,
  syncPushBodySchema,
  type SyncPullOutcome,
} from '../server/routes/syncOperations.ts';
import {
  archiveGroupInTx,
  restoreGroupInTx,
  setLifecycleContext,
  type GroupLifecycleTx,
} from '../server/services/groupLifecycleService.ts';
import { IdempotencyConflictError } from '../server/services/idempotency.ts';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error('       ', err instanceof Error ? err.message : err);
  }
}

async function withServer(
  router: express.Router,
  fn: (baseUrl: string) => Promise<void>,
) {
  const app = express();
  app.use(express.json());
  app.use('/api/sync', router);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

console.log('Running R3.2.3-E5-IMPL-01 database-free unit tests...\n');

// 1. BIGINT publish_seq cursor tests
await test('encode/decode publish_seq preserves BIGINT precision beyond Number.MAX_SAFE_INTEGER', () => {
  const huge = 900719925474099312345n;
  const encoded = encodePublishSeqCursor(huge);
  assert.equal(encoded, 'seq:900719925474099312345');
  assert.equal(decodePublishSeqCursor(encoded), huge);
  assert.equal(decodePublishSeqCursor('900719925474099312345'), huge);
});

await test('decodePublishSeqCursor returns null for empty input and throws on malformed input', () => {
  assert.equal(decodePublishSeqCursor(null), null);
  assert.equal(decodePublishSeqCursor(''), null);
  assert.equal(decodePublishSeqCursor('   '), null);
  assert.equal(decodePublishSeqCursor('0'), 0n);
  assert.equal(decodePublishSeqCursor('seq:0'), 0n);
  assert.throws(() => decodePublishSeqCursor('seq:-1'), /Malformed sync cursor/);
  assert.throws(() => decodePublishSeqCursor('12:34'), /Malformed sync cursor/);
  assert.throws(() => decodePublishSeqCursor('seq:abc'), /Malformed sync cursor/);
  assert.throws(() => encodePublishSeqCursor('0'), /Malformed sync cursor/);
  assert.throws(() => encodePublishSeqCursor('-5'), /Malformed sync cursor/);
});

// 2. Non-false-positive CURSOR_EXPIRED boundary tests
await test('isCursorExpired handles minRetainedSeq boundaries without false positives', () => {
  assert.equal(isCursorExpired(0n, 0n), false);
  assert.equal(isCursorExpired(0n, 1n), false);
  assert.equal(isCursorExpired(99n, 100n), false, 'cursor at minRetainedSeq - 1 must remain valid');
  assert.equal(isCursorExpired(100n, 100n), false);
  assert.equal(isCursorExpired(98n, 100n), true, 'cursor below minRetainedSeq - 1 must expire');
  assert.equal(isCursorExpired(0n, 100n), true, 'initial 0 cursor when events purged must expire');
});

// 3. Push schema supports all 5 operation types (mapping to 4 lifecycle events)
await test('syncPushBodySchema accepts INSERT, UPDATE, DELETE, ARCHIVE, RESTORE', () => {
  const base = {
    operationId: 'op-123',
    entityType: 'group',
    entityId: '20000000-0000-4000-8000-000000000001',
    payload: { name: 'Grade 10 A' },
  };
  for (const op of ['INSERT', 'UPDATE', 'DELETE', 'ARCHIVE', 'RESTORE'] as const) {
    const parsed = syncPushBodySchema.parse({ ...base, operationType: op });
    assert.equal(parsed.operationType, op);
  }
  assert.throws(() => syncPushBodySchema.parse({ ...base, operationType: 'HARD_DELETE' }));
});

// 4. SET LOCAL lifecycle attribution context tests
await test('setLifecycleContext executes transaction-local set_config calls and sanitizes source', async () => {
  const calls: Array<{ query: unknown }> = [];
  const fakeTx = {
    execute: async (query: unknown) => {
      calls.push({ query });
      return [];
    },
  } as unknown as GroupLifecycleTx;

  await setLifecycleContext(fakeTx, {
    actorUserId: '10000000-0000-4000-8000-000000000001',
    correlationId: 'x'.repeat(200),
    source: 'api',
  });
  assert.equal(calls.length, 3, 'Must execute exactly 3 set_config statements inside tx');

  const queryText = JSON.stringify(calls);
  assert(queryText.includes('schoolhub.actor_user_id'));
  assert(queryText.includes('schoolhub.correlation_id'));
  assert(queryText.includes('schoolhub.lifecycle_source'));
  assert(queryText.includes('"api"'));

  calls.length = 0;
  await setLifecycleContext(fakeTx, { source: 'untrusted' as 'api' });
  const fallbackText = JSON.stringify(calls);
  assert(fallbackText.includes('"direct_sql"'), 'Untrusted source must fall back to direct_sql');
});

// 5. InTx lifecycle functions preserve NO_OP idempotency and invoke SET LOCAL context
await test('archiveGroupInTx & restoreGroupInTx honor SET LOCAL context and NO_OP idempotency', async () => {
  let setConfigCount = 0;
  const now = new Date('2026-12-15T00:00:00.000Z');
  const archivedRow = {
    id: '20000000-0000-4000-8000-000000000001',
    name: 'G10-A',
    gradeLevel: '10',
    academicYearId: '30000000-0000-4000-8000-000000000001',
    academicYear: '2026-2027',
    version: 3,
    deletedAt: now,
    createdAt: now,
    updatedAt: now,
  };
  const activeRow = { ...archivedRow, deletedAt: null };

  const makeMockTx = (row: Omit<typeof archivedRow, 'deletedAt'> & { deletedAt: Date | null }) =>
    ({
      execute: async () => {
        setConfigCount += 1;
        return [];
      },
      select: () => ({
        from: () => ({
          where: () => ({
            for: () => ({
              limit: async () => [row],
            }),
          }),
        }),
      }),
    }) as unknown as GroupLifecycleTx;

  const archRes = await archiveGroupInTx(makeMockTx(archivedRow), archivedRow.id, 99, {
    actorUserId: 'u-1',
    correlationId: 'op-arch-1',
    source: 'api',
  });
  assert.equal(archRes.action, 'NO_OP');
  assert.equal(archRes.group.version, 3);
  assert.equal(setConfigCount, 3);

  setConfigCount = 0;
  const restRes = await restoreGroupInTx(makeMockTx(activeRow), activeRow.id, 99, {
    actorUserId: 'u-1',
    correlationId: 'op-rest-1',
    source: 'api',
  });
  assert.equal(restRes.action, 'NO_OP');
  assert.equal(restRes.group.version, 3);
  assert.equal(setConfigCount, 3);
});

// 6. Router HTTP contract tests (no real DB)
await test('GET /api/sync/pull returns 410 CURSOR_EXPIRED and 503 SYNC_SCHEMA_NOT_MIGRATED cleanly', async () => {
  const router = createSyncRouter({
    authMiddleware: (req, _res, next) => {
      req.authUser = {
        id: '10000000-0000-4000-8000-000000000001',
        username: 'admin',
        email: 'admin@test.local',
        fullName: 'Admin',
        role: 'admin',
        preferredLang: 'en',
        isActive: true,
        createdAt: new Date().toISOString(),
      };
      next();
    },
    executePull: async (_user, _entity, cursor) => {
      if (cursor === 'seq:5') {
        const err = new Error('Cursor expired');
        (err as Error & { code?: string; statusCode?: number }).code = 'CURSOR_EXPIRED';
        (err as Error & { code?: string; statusCode?: number }).statusCode = 410;
        throw err;
      }
      if (cursor === 'seq:9') {
        const err = new Error('Not migrated');
        (err as Error & { code?: string }).code = 'SYNC_SCHEMA_NOT_MIGRATED';
        throw err;
      }
      if (cursor === 'bad:cursor') {
        throw new Error('Malformed sync cursor: expected positive integer publish_seq');
      }
      return {
        items: [
          {
            event_id: '50000000-0000-4000-8000-000000000001',
            publish_seq: '900719925474099312345',
            entity_type: 'group',
            entity_id: '20000000-0000-4000-8000-000000000001',
            event_type: 'GROUP_ARCHIVED',
            envelope_version: 1,
            event_schema_version: 1,
            ignorable: false,
            entity_version: 2,
            actor_user_id: '10000000-0000-4000-8000-000000000001',
            correlation_id: 'op-arch',
            occurred_at: '2026-12-15T00:00:00.000Z',
            payload: { id: '20000000-0000-4000-8000-000000000001', version: 2 },
            id: '20000000-0000-4000-8000-000000000001',
            updated_at: '2026-12-15T00:00:00.000Z',
            version: 2,
            deleted_at: '2026-12-15T00:00:00.000Z',
          },
        ],
        nextCursor: 'seq:900719925474099312345',
        pageEndSeq: '900719925474099312345',
        minRetainedSeq: '0',
        hasMore: false,
        serverTime: '2026-12-15T00:00:00.000Z',
      } satisfies SyncPullOutcome;
    },
    executePush: async (_user, input) => {
      if (input.operationId === 'replay-op') {
        return { replayed: true, httpStatus: 200, body: { status: 'ok', eventType: 'GROUP_UPDATED' } };
      }
      if (input.operationId === 'conflict-op') {
        throw new IdempotencyConflictError();
      }
      return { replayed: false, httpStatus: 200, body: { status: 'ok', eventType: 'GROUP_RESTORED' } };
    },
  });

  await withServer(router, async (baseUrl) => {
    const expiredRes = await fetch(`${baseUrl}/api/sync/pull?entityType=group&cursor=seq:5`);
    assert.equal(expiredRes.status, 410);
    const expiredJson = (await expiredRes.json()) as { code: string };
    assert.equal(expiredJson.code, 'CURSOR_EXPIRED');

    const unmigratedRes = await fetch(`${baseUrl}/api/sync/pull?entityType=group&cursor=seq:9`);
    assert.equal(unmigratedRes.status, 503);

    const badRes = await fetch(`${baseUrl}/api/sync/pull?entityType=group&cursor=bad:cursor`);
    assert.equal(badRes.status, 400);

    const okRes = await fetch(`${baseUrl}/api/sync/pull?entityType=group`);
    assert.equal(okRes.status, 200);
    const okJson = (await okRes.json()) as SyncPullOutcome;
    const item = okJson.items[0] as unknown as Record<string, unknown>;
    for (const key of [
      'event_id',
      'publish_seq',
      'entity_type',
      'entity_id',
      'event_type',
      'envelope_version',
      'event_schema_version',
      'ignorable',
      'entity_version',
      'actor_user_id',
      'correlation_id',
      'occurred_at',
      'payload',
      'id',
      'updated_at',
      'version',
      'deleted_at',
    ]) {
      assert.equal(key in item, true, `Missing required snake_case/compat key: ${key}`);
    }
    assert.equal('eventId' in item, false);
    assert.equal('publishSeq' in item, false);
    assert.equal(typeof okJson.items[0].publish_seq, 'string');
    assert.equal(okJson.items[0].publish_seq, '900719925474099312345');
    assert.equal(okJson.items[0].event_type, 'GROUP_ARCHIVED');
    assert.equal(okJson.nextCursor, 'seq:900719925474099312345');
    assert.equal(okJson.pageEndSeq, '900719925474099312345');
    assert.equal(okJson.minRetainedSeq, '0');

    const replayRes = await fetch(`${baseUrl}/api/sync/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operationId: 'replay-op',
        entityType: 'group',
        entityId: '20000000-0000-4000-8000-000000000001',
        operationType: 'UPDATE',
        payload: { name: 'A' },
      }),
    });
    assert.equal(replayRes.status, 200);
    assert.equal(replayRes.headers.get('x-idempotent-replay'), 'true');

    const conflictRes = await fetch(`${baseUrl}/api/sync/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operationId: 'conflict-op',
        entityType: 'group',
        entityId: '20000000-0000-4000-8000-000000000001',
        operationType: 'UPDATE',
        payload: { name: 'B' },
      }),
    });
    assert.equal(conflictRes.status, 409);
    const conflictJson = (await conflictRes.json()) as { code: string };
    assert.equal(conflictJson.code, 'IDEMPOTENCY_CONFLICT');
  });
});

console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
if (failed > 0) {
  process.exit(1);
}
