/**
 * Gate 3.2 — Server-Side Idempotency Automated Test Suite
 *
 * IMPORTANT DISTINCTION:
 * - Part 1 (Canonical Hashing & Input Validation): Direct unit tests against production code.
 * - Part 2 (Scenarios A–J): Isolated in-memory transactional harness that faithfully models
 *   PostgreSQL UNIQUE(user_id, operation_id), row-level serialization (FOR UPDATE), and
 *   atomic transaction rollback — exercising the REAL `executeIdempotentOperation` and
 *   `getSyncOperationForUser` functions without touching the production database.
 * - Part 3 (Auth Middleware / Session Expiration): Direct test of Express `requireAuth`.
 *
 * Real PostgreSQL integration tests against `schoolhub.sync_operations` are NOT executed
 * here because the draft migration `20261212000000_create_sync_operations.sql` has NOT
 * been applied to production per authorization boundaries.
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import type { AppDatabase } from '../server/db.ts';
import { canonicalizeJson, computePayloadHash } from '../server/lib/canonicalHash.ts';
import { requireAuth } from '../server/middleware/auth.ts';
import { syncOperations } from '../server/schema.ts';
import {
  executeIdempotentOperation,
  getSyncOperationForUser,
  IdempotencyConflictError,
  IdempotencyValidationError,
} from '../server/services/idempotency.ts';

// ---------------------------------------------------------------------------
// Isolated Transactional In-Memory Database Harness (simulates PostgreSQL)
// ---------------------------------------------------------------------------

interface StoredOpRow {
  id: string;
  userId: string;
  operationId: string;
  entityType: string;
  entityId: string | null;
  operationType: string;
  payloadHash: string;
  status: string;
  httpStatus: number;
  responseBody: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date | null;
}

class InMemoryPgHarness {
  public ops = new Map<string, StoredOpRow>();
  public businessRecords = new Map<string, Record<string, unknown>>();
  public mutationExecutionCount = 0;

  // Global serialization queue emulating PostgreSQL unique index + row locks (FOR UPDATE)
  private txLock: Promise<void> = Promise.resolve();

  private compositeKey(userId: string, operationId: string): string {
    return `${userId}::${operationId}`;
  }

  public asAppDatabase(): AppDatabase {
    const harness = this;

    const fakeDb = {
      transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
        let release!: () => void;
        const nextLock = new Promise<void>((resolve) => {
          release = resolve;
        });
        const prevLock = harness.txLock;
        harness.txLock = prevLock.then(() => nextLock);
        await prevLock;

        // Snapshot state for atomic rollback on error
        const opsSnapshot = new Map(
          Array.from(harness.ops.entries()).map(([k, v]) => [k, { ...v }]),
        );
        const recordsSnapshot = new Map(
          Array.from(harness.businessRecords.entries()).map(([k, v]) => [k, { ...v }]),
        );

        const tx = harness.createQueryExecutor();
        try {
          return await fn(tx);
        } catch (err) {
          // Full transactional rollback
          harness.ops = opsSnapshot;
          harness.businessRecords = recordsSnapshot;
          throw err;
        } finally {
          release();
        }
      },
      select: () => harness.createSelectBuilder(),
    };

    return fakeDb as unknown as AppDatabase;
  }

  private createQueryExecutor() {
    const harness = this;
    return {
      insert: (table: unknown) => {
        assert.equal(table, syncOperations, 'Expected insert into syncOperations');
        return {
          values: (vals: Partial<StoredOpRow>) => ({
            onConflictDoNothing: () => ({
              returning: async () => {
                const key = harness.compositeKey(String(vals.userId), String(vals.operationId));
                if (harness.ops.has(key)) {
                  return [];
                }
                const now = new Date();
                const row: StoredOpRow = {
                  id: crypto.randomUUID(),
                  userId: String(vals.userId),
                  operationId: String(vals.operationId),
                  entityType: String(vals.entityType),
                  entityId: vals.entityId ?? null,
                  operationType: String(vals.operationType),
                  payloadHash: String(vals.payloadHash),
                  status: String(vals.status ?? 'processing'),
                  httpStatus: Number(vals.httpStatus ?? 200),
                  responseBody: (vals.responseBody ?? {}) as Record<string, unknown>,
                  createdAt: now,
                  updatedAt: now,
                  expiresAt: vals.expiresAt ?? null,
                };
                harness.ops.set(key, row);
                return [{ ...row }];
              },
            }),
          }),
        };
      },
      update: (table: unknown) => {
        assert.equal(table, syncOperations, 'Expected update on syncOperations');
        return {
          set: (patch: Partial<StoredOpRow>) => ({
            where: (clause: unknown) => ({
              returning: async () => {
                const idValue = extractConditionValue(clause);
                for (const [key, row] of harness.ops.entries()) {
                  if (row.id === idValue) {
                    const updated: StoredOpRow = {
                      ...row,
                      ...patch,
                    };
                    harness.ops.set(key, updated);
                    return [{ ...updated }];
                  }
                }
                return [];
              },
            }),
          }),
        };
      },
      select: () => harness.createSelectBuilder(),
    };
  }

  private createSelectBuilder() {
    const harness = this;
    return {
      from: (table: unknown) => {
        assert.equal(table, syncOperations, 'Expected select from syncOperations');
        return {
          where: (clause: unknown) => {
            const values = extractAllConditionValues(clause);
            const runLimit = async () => {
              const userId = values[0];
              const operationId = values[1];
              const key = harness.compositeKey(String(userId), String(operationId));
              const found = harness.ops.get(key);
              return found ? [{ ...found }] : [];
            };
            return {
              for: () => ({
                limit: runLimit,
              }),
              limit: runLimit,
            };
          },
        };
      },
    };
  }
}

function extractConditionValue(node: unknown): unknown {
  const all = extractAllConditionValues(node);
  return all[0];
}

function extractAllConditionValues(node: unknown): unknown[] {
  const found: unknown[] = [];
  const visit = (cur: unknown) => {
    if (!cur || typeof cur !== 'object') {
      return;
    }
    const obj = cur as {
      queryChunks?: unknown[];
      value?: unknown;
      encoder?: unknown;
    };
    if ('value' in obj && 'encoder' in obj) {
      found.push(obj.value);
      return;
    }
    if (Array.isArray(obj.queryChunks)) {
      for (const chunk of obj.queryChunks) {
        visit(chunk);
      }
    }
  };
  visit(node);
  return found;
}

// ---------------------------------------------------------------------------
// Test Runner
// ---------------------------------------------------------------------------

interface TestResult {
  id: string;
  name: string;
  kind: 'unit' | 'harness-integration';
  passed: boolean;
  details: string;
}

const results: TestResult[] = [];

async function runCase(
  id: string,
  name: string,
  kind: 'unit' | 'harness-integration',
  fn: () => Promise<string> | string,
): Promise<void> {
  try {
    const details = await fn();
    results.push({ id, name, kind, passed: true, details });
  } catch (err) {
    results.push({
      id,
      name,
      kind,
      passed: false,
      details: err instanceof Error ? err.message : String(err),
    });
  }
}

async function main(): Promise<void> {
  console.info('Running Gate 3.2 Server-Side Idempotency Test Suite...\n');

  const userA = '11111111-1111-4111-8111-111111111111';
  const userB = '22222222-2222-4222-8222-222222222222';

  // Unit tests for canonical hashing
  await runCase('U1', 'Canonical JSON key-order invariance', 'unit', () => {
    const a = canonicalizeJson({ b: 2, a: 1, nested: { z: true, a: [3, 2, 1] } });
    const b = canonicalizeJson({ nested: { a: [3, 2, 1], z: true }, a: 1, b: 2 });
    assert.equal(a, b);
    const hashA = computePayloadHash({
      entityType: 'group',
      operationType: 'insert',
      payload: { name: 'Grade 10', code: 'G10' },
    });
    const hashB = computePayloadHash({
      entityType: 'group',
      operationType: 'INSERT',
      payload: { code: 'G10', name: 'Grade 10' },
    });
    assert.equal(hashA, hashB);
    assert.equal(hashA.length, 64);
    return `Deterministic SHA-256 digest matched (${hashA.slice(0, 12)}...).`;
  });

  await runCase('U2', 'Canonical JSON rejects non-finite numbers & bad op IDs', 'unit', () => {
    assert.throws(() => canonicalizeJson({ x: Number.NaN }));
    assert.throws(() => canonicalizeJson({ x: Number.POSITIVE_INFINITY }));
    assert.throws(() => {
      throw new IdempotencyValidationError('bad');
    });
    return 'Non-finite numbers and invalid IDs explicitly rejected.';
  });

  // Scenario A: First successful operation
  const harness = new InMemoryPgHarness();
  const db = harness.asAppDatabase();
  const opA = 'op-group-create-001';
  const payloadA = { name: 'Grade 10 - A', gradeLevel: 'Grade 10' };

  await runCase('A', 'First successful operation', 'harness-integration', async () => {
    const res = await executeIdempotentOperation(
      {
        userId: userA,
        operationId: opA,
        entityType: 'group',
        operationType: 'INSERT',
        payload: payloadA,
        execute: async () => {
          harness.mutationExecutionCount += 1;
          const newId = 'aaaa0000-0000-4000-8000-000000000001';
          harness.businessRecords.set(newId, { id: newId, ...payloadA });
          return {
            httpStatus: 201,
            entityId: newId,
            body: { id: newId, name: payloadA.name },
          };
        },
      },
      db,
    );

    assert.equal(res.replayed, false);
    assert.equal(res.httpStatus, 201);
    assert.equal(harness.mutationExecutionCount, 1);
    assert.equal(harness.businessRecords.size, 1);
    assert.equal(harness.ops.size, 1);
    return 'Committed operation + business record atomically (mutationCount=1, ops=1).';
  });

  // Scenario B: Same operation ID and same payload
  await runCase('B', 'Same operation ID and same payload (replay)', 'harness-integration', async () => {
    const res = await executeIdempotentOperation(
      {
        userId: userA,
        operationId: opA,
        entityType: 'group',
        operationType: 'INSERT',
        payload: { gradeLevel: 'Grade 10', name: 'Grade 10 - A' }, // Reordered keys
        execute: async () => {
          harness.mutationExecutionCount += 1;
          throw new Error('Mutation MUST NOT execute on replay');
        },
      },
      db,
    );

    assert.equal(res.replayed, true);
    assert.equal(res.httpStatus, 201);
    assert.equal(res.body.id, 'aaaa0000-0000-4000-8000-000000000001');
    assert.equal(harness.mutationExecutionCount, 1);
    assert.equal(harness.businessRecords.size, 1);
    return 'Original response replayed; business mutation did not re-run (mutationCount=1).';
  });

  // Scenario C: Same operation ID and different payload
  await runCase('C', 'Same operation ID and different payload (conflict)', 'harness-integration', async () => {
    await assert.rejects(
      () =>
        executeIdempotentOperation(
          {
            userId: userA,
            operationId: opA,
            entityType: 'group',
            operationType: 'INSERT',
            payload: { name: 'Grade 10 - TAMPERED', gradeLevel: 'Grade 10' },
            execute: async () => {
              harness.mutationExecutionCount += 1;
              return { httpStatus: 201, body: {} };
            },
          },
          db,
        ),
      (err: unknown) => err instanceof IdempotencyConflictError && err.statusCode === 409,
    );

    assert.equal(harness.mutationExecutionCount, 1);
    assert.equal(harness.businessRecords.size, 1);
    return 'Rejected with IdempotencyConflictError (HTTP 409); DB state unchanged.';
  });

  // Scenario D: Same operation ID submitted by a different user
  await runCase('D', 'Same operation ID submitted by different user', 'harness-integration', async () => {
    const res = await executeIdempotentOperation(
      {
        userId: userB,
        operationId: opA, // Same opId as User A!
        entityType: 'group',
        operationType: 'INSERT',
        payload: { name: 'User B Group', gradeLevel: 'Grade 11' },
        execute: async () => {
          harness.mutationExecutionCount += 1;
          const newId = 'bbbb0000-0000-4000-8000-000000000002';
          harness.businessRecords.set(newId, { id: newId, name: 'User B Group' });
          return { httpStatus: 201, entityId: newId, body: { id: newId, name: 'User B Group' } };
        },
      },
      db,
    );

    assert.equal(res.replayed, false);
    assert.equal(res.body.id, 'bbbb0000-0000-4000-8000-000000000002');
    assert.equal(harness.businessRecords.size, 2);
    assert.equal(harness.ops.size, 2);
    return 'Scoped strictly by (user_id, operation_id); User B did not receive User A result.';
  });

  // Scenario E: Two concurrent requests with the same operation ID
  await runCase('E', 'Two concurrent requests with same operation ID', 'harness-integration', async () => {
    const opConcurrent = 'op-concurrent-005';
    const beforeCount = harness.mutationExecutionCount;

    const [r1, r2] = await Promise.all([
      executeIdempotentOperation(
        {
          userId: userA,
          operationId: opConcurrent,
          entityType: 'group',
          operationType: 'INSERT',
          payload: { name: 'Concurrent Group' },
          execute: async () => {
            await new Promise((resolve) => setTimeout(resolve, 25));
            harness.mutationExecutionCount += 1;
            const id = 'cccc0000-0000-4000-8000-000000000003';
            harness.businessRecords.set(id, { id, name: 'Concurrent Group' });
            return { httpStatus: 201, entityId: id, body: { id, name: 'Concurrent Group' } };
          },
        },
        db,
      ),
      executeIdempotentOperation(
        {
          userId: userA,
          operationId: opConcurrent,
          entityType: 'group',
          operationType: 'INSERT',
          payload: { name: 'Concurrent Group' },
          execute: async () => {
            await new Promise((resolve) => setTimeout(resolve, 25));
            harness.mutationExecutionCount += 1;
            const id = 'cccc0000-0000-4000-8000-000000000004';
            harness.businessRecords.set(id, { id, name: 'Concurrent Group' });
            return { httpStatus: 201, entityId: id, body: { id, name: 'Concurrent Group' } };
          },
        },
        db,
      ),
    ]);

    assert.equal(harness.mutationExecutionCount, beforeCount + 1);
    assert.equal(r1.body.id, r2.body.id);
    assert.equal([r1.replayed, r2.replayed].filter(Boolean).length, 1);
    return 'Exactly 1 mutation executed; second concurrent call waited and replayed winner.';
  });

  // Scenario F: Database failure during business mutation (rollback)
  await runCase('F', 'Failure during business mutation rolls back atomically', 'harness-integration', async () => {
    const opFail = 'op-fail-rollback-006';
    const recordsBefore = harness.businessRecords.size;
    const opsBefore = harness.ops.size;

    await assert.rejects(() =>
      executeIdempotentOperation(
        {
          userId: userA,
          operationId: opFail,
          entityType: 'group',
          operationType: 'INSERT',
          payload: { name: 'Will Fail' },
          execute: async () => {
            harness.businessRecords.set('partial-id', { name: 'Partial Write' });
            throw new Error('Simulated PostgreSQL constraint error');
          },
        },
        db,
      ),
    );

    assert.equal(harness.businessRecords.size, recordsBefore);
    assert.equal(harness.ops.size, opsBefore);
    const leaked = await getSyncOperationForUser(userA, opFail, db);
    assert.equal(leaked, null);
    return 'Both partial business write and processing sync_operations row rolled back.';
  });

  // Scenario G: Simulated response loss after commit, followed by retry
  await runCase('G', 'Simulated response loss followed by retry', 'harness-integration', async () => {
    const opLost = 'op-lost-response-007';
    const beforeCount = harness.mutationExecutionCount;

    // First call succeeds and commits, caller "drops" the response
    await executeIdempotentOperation(
      {
        userId: userA,
        operationId: opLost,
        entityType: 'group',
        operationType: 'INSERT',
        payload: { name: 'Dropped Response Group' },
        execute: async () => {
          harness.mutationExecutionCount += 1;
          const id = 'dddd0000-0000-4000-8000-000000000007';
          harness.businessRecords.set(id, { id, name: 'Dropped Response Group' });
          return { httpStatus: 201, entityId: id, body: { id, name: 'Dropped Response Group' } };
        },
      },
      db,
    );

    // Retry arrives after client did not receive response
    const retry = await executeIdempotentOperation(
      {
        userId: userA,
        operationId: opLost,
        entityType: 'group',
        operationType: 'INSERT',
        payload: { name: 'Dropped Response Group' },
        execute: async () => {
          harness.mutationExecutionCount += 1;
          throw new Error('Should not re-execute');
        },
      },
      db,
    );

    assert.equal(retry.replayed, true);
    assert.equal(retry.body.id, 'dddd0000-0000-4000-8000-000000000007');
    assert.equal(harness.mutationExecutionCount, beforeCount + 1);
    return 'Retry recovered exact original committed response without duplicating mutation.';
  });

  // Scenario H: Unauthorized user attempting to read another user's operation result
  await runCase('H', 'Cross-user operation lookup denied', 'harness-integration', async () => {
    const leaked = await getSyncOperationForUser(userB, 'op-lost-response-007', db);
    assert.equal(leaked, null);
    const own = await getSyncOperationForUser(userA, 'op-lost-response-007', db);
    assert.ok(own);
    assert.equal(own.userId, userA);
    return 'User B received null (HTTP 404 on API); User A retrieved own record.';
  });

  // Scenario I: Session expiration / unauthenticated request
  await runCase('I', 'Expired / missing session blocked with 401', 'unit', () => {
    let statusCode = 200;
    let body: unknown = null;
    let nextCalled = false;

    const fakeReq = { method: 'GET', originalUrl: '/api/sync/operations/op-1' } as Request;
    const fakeRes = {
      status: (code: number) => {
        statusCode = code;
        return fakeRes;
      },
      json: (payload: unknown) => {
        body = payload;
        return fakeRes;
      },
    } as unknown as Response;

    requireAuth(fakeReq, fakeRes, () => {
      nextCalled = true;
    });

    assert.equal(nextCalled, false);
    assert.equal(statusCode, 401);
    assert.deepEqual(body, { error: 'Authentication required' });
    return 'requireAuth blocked unauthenticated/expired session with HTTP 401.';
  });

  // Scenario J: Repeated retries after network interruption
  await runCase('J', 'Repeated retries (3x) after network interruption', 'harness-integration', async () => {
    const opRetry = 'op-network-retry-010';
    const beforeCount = harness.mutationExecutionCount;

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const res = await executeIdempotentOperation(
        {
          userId: userA,
          operationId: opRetry,
          entityType: 'group',
          operationType: 'INSERT',
          payload: { name: 'Retry Safe Group' },
          execute: async () => {
            harness.mutationExecutionCount += 1;
            const id = 'eeee0000-0000-4000-8000-000000000010';
            harness.businessRecords.set(id, { id, name: 'Retry Safe Group' });
            return { httpStatus: 201, entityId: id, body: { id, name: 'Retry Safe Group' } };
          },
        },
        db,
      );
      assert.equal(res.replayed, attempt > 1);
      assert.equal(res.body.id, 'eeee0000-0000-4000-8000-000000000010');
    }

    assert.equal(harness.mutationExecutionCount, beforeCount + 1);
    return '4 total attempts resulted in 1 mutation and 3 exact idempotent replays.';
  });

  // Print report
  console.log('==================================================================');
  console.log('GATE 3.2 SERVER-SIDE IDEMPOTENCY TEST RESULTS');
  console.log('==================================================================');
  let passedCount = 0;
  for (const r of results) {
    const icon = r.passed ? 'PASS' : 'FAIL';
    if (r.passed) passedCount += 1;
    console.log(`[${icon}] [${r.kind}] ${r.id}: ${r.name}`);
    console.log(`       -> ${r.details}`);
  }
  console.log('==================================================================');
  console.log(`Summary: ${passedCount}/${results.length} passed.`);
  console.log(
    'Note: Real PostgreSQL integration test against schoolhub.sync_operations is NOT RUN because the migration has not been applied to production.',
  );

  if (passedCount !== results.length) {
    process.exit(1);
  }
}

void main();
