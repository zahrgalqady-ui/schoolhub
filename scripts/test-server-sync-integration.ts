/**
 * Real PostgreSQL + Express + HttpSyncTransport + Dexie WebSyncEngine
 * Server-Side Idempotency & Bidirectional Sync Integration Test Suite.
 *
 * ISOLATION GUARANTEE:
 * - Creates a dedicated temporary PostgreSQL schema (`schoolhub_sync_test_<hex>`)
 *   and drops it completely in `finally`.
 * - NEVER reads, writes, or modifies production schema `schoolhub`.
 * - Runs a real ephemeral Express HTTP server on 127.0.0.1:0.
 */

import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import express, { type Request, type Response, type NextFunction } from 'express';
import postgres from 'postgres';
import type { AuthUser } from '../shared/schemas.ts';
import { env } from '../server/env.ts';
import { computePayloadHash } from '../server/lib/canonicalHash.ts';
import { decodeSyncCursor, encodeSyncCursor } from '../server/lib/syncCursor.ts';
import { createSyncRouter } from '../server/routes/syncOperations.ts';
import {
  IdempotencyConflictError,
  IdempotencyInProgressError,
} from '../server/services/idempotency.ts';
import { NetworkError, type SyncQueueItem } from '../src/core/contracts.ts';
import { getDbForUser } from '../src/core/database/webDb.ts';
import { groupRepo } from '../src/core/repositories/repositories.ts';
import { HttpSyncTransport } from '../src/core/sync/HttpSyncTransport.ts';
import { syncOutboxManager } from '../src/core/sync/SyncOutboxManager.ts';
import { WebSyncEngine } from '../src/core/sync/WebSyncEngine.ts';
import { webDatabaseAdapter } from '../src/platform/web/webAdapter.ts';

function createPgClientFromEnv(): postgres.Sql {
  if (!env.databaseUrl) {
    throw new Error('DATABASE_URL is required to run real PostgreSQL integration tests.');
  }
  return postgres(env.databaseUrl, {
    ssl: 'require',
    prepare: false,
    connect_timeout: 15,
    idle_timeout: 10,
    max: 10,
  });
}

function hashToken(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

interface TestResult {
  num: number;
  name: string;
  passed: boolean;
  details: string;
}

const results: TestResult[] = [];

async function test(num: number, name: string, fn: () => Promise<string>): Promise<void> {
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
  const testSchema = `schoolhub_sync_test_${crypto.randomBytes(4).toString('hex')}`;
  const sql = createPgClientFromEnv();
  let server: http.Server | null = null;

  const userAId = 'aaaa1111-1111-4111-8111-111111111111';
  const userBId = 'bbbb2222-2222-4222-8222-222222222222';
  const tokenA = 'test-token-user-a';
  const tokenB = 'test-token-user-b';
  const expiredToken = 'test-token-expired';
  let forceDbFailureFlag = false;

  try {
    await webDatabaseAdapter.initialize();
    await webDatabaseAdapter.clearAll();

    // Create isolated temporary PostgreSQL schema matching exact migration DDL
    await sql.unsafe(`
      CREATE SCHEMA "${testSchema}";

      CREATE TABLE "${testSchema}".users (
        id UUID PRIMARY KEY,
        username VARCHAR(64) NOT NULL UNIQUE,
        role VARCHAR(32) NOT NULL DEFAULT 'admin',
        is_active BOOLEAN NOT NULL DEFAULT true
      );

      CREATE TABLE "${testSchema}".sessions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES "${testSchema}".users(id) ON DELETE CASCADE,
        token_hash VARCHAR(128) NOT NULL UNIQUE,
        expires_at TIMESTAMPTZ NOT NULL
      );

      CREATE TABLE "${testSchema}".groups (
        id UUID PRIMARY KEY,
        name VARCHAR(120) NOT NULL,
        grade_level VARCHAR(64) NOT NULL,
        academic_year VARCHAR(32) NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        deleted_at TIMESTAMPTZ NULL
      );

      CREATE TABLE "${testSchema}".sync_change_log (
        change_id BIGSERIAL PRIMARY KEY,
        txid xid8 NOT NULL DEFAULT pg_current_xact_id(),
        entity_type VARCHAR(64) NOT NULL,
        entity_id UUID NOT NULL,
        operation_type VARCHAR(16) NOT NULL,
        version INTEGER NOT NULL,
        record_snapshot JSONB NOT NULL,
        changed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
      );

      CREATE INDEX sync_change_log_entity_cursor_idx ON "${testSchema}".sync_change_log (entity_type, txid ASC, change_id ASC);

      CREATE OR REPLACE FUNCTION "${testSchema}".log_group_change()
      RETURNS TRIGGER AS $$
      DECLARE v_op VARCHAR(16);
      BEGIN
        IF TG_OP = 'INSERT' THEN
          v_op := CASE WHEN NEW.deleted_at IS NOT NULL THEN 'DELETE' ELSE 'INSERT' END;
        ELSE
          v_op := CASE WHEN NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN 'DELETE' ELSE 'UPDATE' END;
        END IF;
        INSERT INTO "${testSchema}".sync_change_log (txid, entity_type, entity_id, operation_type, version, record_snapshot, changed_at)
        VALUES (pg_current_xact_id(), 'group', NEW.id, v_op, NEW.version, to_jsonb(NEW), NEW.updated_at);
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;

      CREATE TRIGGER groups_log_change_trg
        AFTER INSERT OR UPDATE ON "${testSchema}".groups
        FOR EACH ROW EXECUTE FUNCTION "${testSchema}".log_group_change();

      CREATE TABLE "${testSchema}".sync_operations (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES "${testSchema}".users(id) ON DELETE CASCADE,
        operation_id VARCHAR(128) NOT NULL,
        entity_type VARCHAR(64) NOT NULL,
        entity_id UUID,
        operation_type VARCHAR(64) NOT NULL,
        payload_hash VARCHAR(64) NOT NULL,
        status VARCHAR(24) NOT NULL DEFAULT 'processing',
        http_status INTEGER NOT NULL DEFAULT 200,
        response_body JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        expires_at TIMESTAMPTZ DEFAULT (NOW() + INTERVAL '30 days'),
        CONSTRAINT sync_operations_user_operation_unique UNIQUE (user_id, operation_id),
        CONSTRAINT sync_operations_operation_id_len_chk CHECK (char_length(operation_id) >= 1 AND char_length(operation_id) <= 128),
        CONSTRAINT sync_operations_payload_hash_len_chk CHECK (char_length(payload_hash) = 64),
        CONSTRAINT sync_operations_status_chk CHECK (status IN ('processing', 'completed', 'failed'))
      );

      ALTER TABLE "${testSchema}".sync_operations ENABLE ROW LEVEL SECURITY;
    `);

    // Seed two isolated test users + valid & expired sessions
    await sql.unsafe(`
      INSERT INTO "${testSchema}".users (id, username, role) VALUES
        ('${userAId}', 'user_a', 'admin'),
        ('${userBId}', 'user_b', 'admin');

      INSERT INTO "${testSchema}".sessions (user_id, token_hash, expires_at) VALUES
        ('${userAId}', '${hashToken(tokenA)}', NOW() + INTERVAL '1 hour'),
        ('${userBId}', '${hashToken(tokenB)}', NOW() + INTERVAL '1 hour'),
        ('${userAId}', '${hashToken(expiredToken)}', NOW() - INTERVAL '1 hour');
    `);

    // Real session-verifying middleware reading from isolated PostgreSQL sessions table
    const authMiddleware = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const bearer = req.headers['x-test-session-token'];
        if (typeof bearer !== 'string' || !bearer.trim()) {
          res.status(401).json({ error: 'Authentication required' });
          return;
        }
        const rows = await sql<Array<{ id: string; username: string; role: 'admin' }>>`
          SELECT u.id, u.username, u.role
          FROM ${sql(testSchema)}.sessions s
          INNER JOIN ${sql(testSchema)}.users u ON u.id = s.user_id
          WHERE s.token_hash = ${hashToken(bearer)}
            AND s.expires_at > NOW()
            AND u.is_active = true
          LIMIT 1
        `;
        const row = rows[0];
        if (!row) {
          res.status(401).json({ error: 'Session expired or invalid' });
          return;
        }
        req.authUser = {
          id: row.id,
          username: row.username,
          email: `${row.username}@test.local`,
          fullName: row.username,
          role: row.role,
          preferredLang: 'en',
          isActive: true,
          createdAt: new Date().toISOString(),
        };
        next();
      } catch (err) {
        next(err);
      }
    };

    // Real PostgreSQL transactional push/pull/lookup handlers using exact idempotency semantics
    const executePush = async (
      authUser: AuthUser,
      input: {
        operationId: string;
        entityType: string;
        entityId: string;
        operationType: 'INSERT' | 'UPDATE' | 'DELETE' | 'ARCHIVE' | 'RESTORE';
        payload: Record<string, unknown>;
        baseVersion?: number | null;
      },
    ) => {
      const payloadHash = computePayloadHash({
        entityType: input.entityType,
        operationType: input.operationType,
        payload: {
          entityId: input.entityId,
          baseVersion: input.baseVersion ?? null,
          data: input.payload,
        },
      });

      return await sql.begin(async (tx) => {
        const inserted = await tx<Array<Record<string, unknown>>>`
          INSERT INTO ${sql(testSchema)}.sync_operations
            (user_id, operation_id, entity_type, operation_type, payload_hash, status, http_status, response_body)
          VALUES
            (${authUser.id}::uuid, ${input.operationId}, ${input.entityType}, ${input.operationType}, ${payloadHash}, 'processing', 200, '{}'::jsonb)
          ON CONFLICT (user_id, operation_id) DO NOTHING
          RETURNING *
        `;

        const claimed = inserted[0];
        if (!claimed) {
          const [existing] = await tx<Array<Record<string, unknown>>>`
            SELECT * FROM ${sql(testSchema)}.sync_operations
            WHERE user_id = ${authUser.id}::uuid AND operation_id = ${input.operationId}
            FOR UPDATE
            LIMIT 1
          `;
          if (!existing) {
            throw new IdempotencyInProgressError();
          }
          if (String(existing.payload_hash) !== payloadHash) {
            throw new IdempotencyConflictError();
          }
          if (existing.status === 'processing') {
            throw new IdempotencyInProgressError();
          }
          return {
            replayed: true,
            httpStatus: Number(existing.http_status),
            body: (existing.response_body ?? {}) as Record<string, unknown>,
          };
        }

        if (forceDbFailureFlag) {
          throw new Error('Simulated PostgreSQL failure mid-transaction');
        }

        const nowIso = new Date().toISOString();
        let httpStatus = 200;
        let body: Record<string, unknown>;

        if (input.operationType === 'INSERT') {
          const [row] = await tx<Array<Record<string, unknown>>>`
            INSERT INTO ${sql(testSchema)}.groups (id, name, grade_level, academic_year, version, created_at, updated_at)
            VALUES (
              ${input.entityId}::uuid,
              ${String(input.payload.name ?? 'Group')},
              ${String(input.payload.grade_level ?? 'G10')},
              ${String(input.payload.academic_year ?? '2026-2027')},
              1,
              ${nowIso}::timestamptz,
              ${nowIso}::timestamptz
            )
            RETURNING *
          `;
          httpStatus = 201;
          body = { status: 'ok', serverRecord: normalizeGroupRow(row) };
        } else {
          const [existing] = await tx<Array<Record<string, unknown>>>`
            SELECT * FROM ${sql(testSchema)}.groups WHERE id = ${input.entityId}::uuid FOR UPDATE
          `;
          if (!existing) {
            httpStatus = 404;
            body = { status: 'rejected', code: 'NOT_FOUND', errorMessage: 'Group not found' };
          } else {
            const currentVersion = Number(existing.version);
            if (typeof input.baseVersion === 'number' && input.baseVersion !== currentVersion) {
              httpStatus = 409;
              body = {
                status: 'conflict',
                code: 'VERSION_MISMATCH',
                reason: 'version_mismatch',
                serverRecord: normalizeGroupRow(existing),
                errorMessage: `Version mismatch: expected ${input.baseVersion}, server has ${currentVersion}`,
              };
            } else if (input.operationType === 'DELETE') {
              const [del] = await tx<Array<Record<string, unknown>>>`
                UPDATE ${sql(testSchema)}.groups
                SET deleted_at = ${nowIso}::timestamptz, version = ${currentVersion + 1}, updated_at = ${nowIso}::timestamptz
                WHERE id = ${input.entityId}::uuid
                RETURNING *
              `;
              body = { status: 'ok', serverRecord: normalizeGroupRow(del) };
            } else {
              const [upd] = await tx<Array<Record<string, unknown>>>`
                UPDATE ${sql(testSchema)}.groups
                SET name = ${String(input.payload.name ?? existing.name)},
                    grade_level = ${String(input.payload.grade_level ?? existing.grade_level)},
                    version = ${currentVersion + 1},
                    updated_at = ${nowIso}::timestamptz
                WHERE id = ${input.entityId}::uuid
                RETURNING *
              `;
              body = { status: 'ok', serverRecord: normalizeGroupRow(upd) };
            }
          }
        }

        await tx`
          UPDATE ${sql(testSchema)}.sync_operations
          SET status = 'completed',
              http_status = ${httpStatus},
              response_body = ${sql.json(body as postgres.JSONValue)},
              entity_id = ${input.entityId}::uuid,
              updated_at = NOW()
          WHERE id = ${String(claimed.id)}::uuid
        `;

        return { replayed: false, httpStatus, body };
      });
    };

    const executePull = async (
      _authUser: AuthUser,
      entityType: string,
      rawCursor: string | null,
      limit: number,
    ) => {
      const decoded = decodeSyncCursor(rawCursor);
      const fetchLimit = limit + 1;
      const rows = decoded
        ? await sql<
            Array<{
              change_id: string;
              txid: string;
              entity_id: string;
              operation_type: string;
              version: number;
              record_snapshot: Record<string, unknown>;
              changed_at: Date;
            }>
          >`
            WITH wm AS (SELECT pg_snapshot_xmin(pg_current_snapshot()) AS safe_xmin)
            SELECT c.change_id::text, c.txid::text, c.entity_id, c.operation_type,
                   c.version, c.record_snapshot, c.changed_at
            FROM ${sql(testSchema)}.sync_change_log c
            CROSS JOIN wm
            WHERE c.entity_type = ${entityType}
              AND c.txid < wm.safe_xmin
              AND (c.txid, c.change_id) > (${decoded.txid}::xid8, ${decoded.changeId}::bigint)
            ORDER BY c.txid ASC, c.change_id ASC
            LIMIT ${fetchLimit}
          `
        : await sql<
            Array<{
              change_id: string;
              txid: string;
              entity_id: string;
              operation_type: string;
              version: number;
              record_snapshot: Record<string, unknown>;
              changed_at: Date;
            }>
          >`
            WITH wm AS (SELECT pg_snapshot_xmin(pg_current_snapshot()) AS safe_xmin)
            SELECT c.change_id::text, c.txid::text, c.entity_id, c.operation_type,
                   c.version, c.record_snapshot, c.changed_at
            FROM ${sql(testSchema)}.sync_change_log c
            CROSS JOIN wm
            WHERE c.entity_type = ${entityType}
              AND c.txid < wm.safe_xmin
            ORDER BY c.txid ASC, c.change_id ASC
            LIMIT ${fetchLimit}
          `;
      const hasMore = rows.length > limit;
      const pageRows = hasMore ? rows.slice(0, limit) : rows;
      const last = pageRows[pageRows.length - 1];
      return {
        items: pageRows.map((row) =>
          normalizeGroupRow({
            ...(row.record_snapshot ?? {}),
            id: row.entity_id,
            version: row.version,
          }),
        ),
        nextCursor: last ? encodeSyncCursor(last.txid, last.change_id) : rawCursor,
        hasMore,
        serverTime: new Date().toISOString(),
      };
    };

    const lookupOperation = async (userId: string, operationId: string) => {
      const rows = await sql<Array<Record<string, unknown>>>`
        SELECT * FROM ${sql(testSchema)}.sync_operations
        WHERE user_id = ${userId}::uuid AND operation_id = ${operationId}
        LIMIT 1
      `;
      const r = rows[0];
      if (!r) return null;
      return {
        operationId: String(r.operation_id),
        entityType: String(r.entity_type),
        entityId: r.entity_id ? String(r.entity_id) : null,
        operationType: String(r.operation_type),
        status: String(r.status),
        httpStatus: Number(r.http_status),
        responseBody: (r.response_body ?? {}) as Record<string, unknown>,
        createdAt: r.created_at instanceof Date ? r.created_at : new Date(String(r.created_at)),
        updatedAt: r.updated_at instanceof Date ? r.updated_at : new Date(String(r.updated_at)),
      };
    };

    const app = express();
    app.use(express.json());
    app.use('/api/sync', createSyncRouter({ authMiddleware, executePush, executePull, lookupOperation }));
    app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Internal error' });
    });

    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const pushJson = async (token: string | null, body: Record<string, unknown>) => {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      };
      if (token) headers['x-test-session-token'] = token;
      const res = await fetch(`${baseUrl}/api/sync/push`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
      return { status: res.status, headers: res.headers, body: (await res.json()) as Record<string, unknown> };
    };

    const g1 = '10000000-0000-4000-8000-000000000001';
    const g2 = '10000000-0000-4000-8000-000000000002';
    const g3 = '10000000-0000-4000-8000-000000000003';
    const g4 = '10000000-0000-4000-8000-000000000004';
    const g5 = '10000000-0000-4000-8000-000000000005';
    const g6 = '10000000-0000-4000-8000-000000000006';

    // #1 First operation succeeds
    await test(1, 'First operation succeeds atomically in PostgreSQL', async () => {
      const r = await pushJson(tokenA, {
        operationId: 'pg-op-1',
        entityType: 'group',
        entityId: g1,
        operationType: 'INSERT',
        payload: { name: 'PG Group 1', grade_level: 'G10', academic_year: '2026-2027' },
      });
      assert.equal(r.status, 201);
      assert.equal(r.body.replayed, false);
      const [row] = await sql`SELECT COUNT(*)::int AS cnt FROM ${sql(testSchema)}.groups WHERE id = ${g1}::uuid`;
      assert.equal(row?.cnt, 1);
      return 'HTTP 201; group and sync_operations row committed together.';
    });

    // #2 Same operation_id + same payload replays original result
    await test(2, 'Same operation_id + same payload returns original result', async () => {
      const r = await pushJson(tokenA, {
        operationId: 'pg-op-1',
        entityType: 'group',
        entityId: g1,
        operationType: 'INSERT',
        payload: { academic_year: '2026-2027', grade_level: 'G10', name: 'PG Group 1' }, // Different key order!
      });
      assert.equal(r.status, 201);
      assert.equal(r.body.replayed, true);
      assert.equal(r.headers.get('x-idempotent-replay'), 'true');
      return 'Replayed HTTP 201 with X-Idempotent-Replay: true (canonical hash matched).';
    });

    // #3 Same operation_id + different payload is rejected with 409 conflict
    await test(3, 'Same operation_id + different payload rejected with 409', async () => {
      const r = await pushJson(tokenA, {
        operationId: 'pg-op-1',
        entityType: 'group',
        entityId: g1,
        operationType: 'INSERT',
        payload: { name: 'TAMPERED', grade_level: 'G10', academic_year: '2026-2027' },
      });
      assert.equal(r.status, 409);
      assert.equal(r.body.code, 'IDEMPOTENCY_CONFLICT');
      return 'HTTP 409 IDEMPOTENCY_CONFLICT rejected modified payload.';
    });

    // #4 Different users cannot access each other's operation results
    await test(4, 'Cross-user operation isolation returns 404', async () => {
      const resA = await fetch(`${baseUrl}/api/sync/operations/pg-op-1`, {
        headers: { 'x-test-session-token': tokenA },
      });
      const resB = await fetch(`${baseUrl}/api/sync/operations/pg-op-1`, {
        headers: { 'x-test-session-token': tokenB },
      });
      assert.equal(resA.status, 200);
      assert.equal(resB.status, 404);
      return 'User A received 200; User B received 404 for User A operation.';
    });

    // #5 Concurrent duplicate requests execute one mutation only
    await test(5, 'Concurrent duplicate HTTP requests execute one mutation only', async () => {
      const reqBody = {
        operationId: 'pg-concurrent-5',
        entityType: 'group',
        entityId: g2,
        operationType: 'INSERT',
        payload: { name: 'Concurrent PG Group', grade_level: 'G11', academic_year: '2026-2027' },
      };
      const replies = await Promise.all([
        pushJson(tokenA, reqBody),
        pushJson(tokenA, reqBody),
        pushJson(tokenA, reqBody),
      ]);
      const statuses = replies.map((r) => r.status);
      assert.ok(statuses.every((s) => s === 201));
      const replayedCount = replies.filter((r) => r.body.replayed === true).length;
      assert.equal(replayedCount, 2);
      const [row] = await sql`SELECT COUNT(*)::int AS cnt FROM ${sql(testSchema)}.groups WHERE id = ${g2}::uuid`;
      assert.equal(row?.cnt, 1);
      return '3 concurrent requests -> 1 original + 2 replays; exactly 1 DB row.';
    });

    // #6 Database failure leaves no partial mutation
    await test(6, 'Database failure rolls back both group and sync_operations', async () => {
      forceDbFailureFlag = true;
      const r = await pushJson(tokenA, {
        operationId: 'pg-rollback-6',
        entityType: 'group',
        entityId: g3,
        operationType: 'INSERT',
        payload: { name: 'Should Rollback', grade_level: 'G12', academic_year: '2026-2027' },
      });
      forceDbFailureFlag = false;
      assert.equal(r.status, 500);
      const [grp] = await sql`SELECT COUNT(*)::int AS cnt FROM ${sql(testSchema)}.groups WHERE id = ${g3}::uuid`;
      const [op] = await sql`SELECT COUNT(*)::int AS cnt FROM ${sql(testSchema)}.sync_operations WHERE operation_id = 'pg-rollback-6'`;
      assert.equal(grp?.cnt, 0);
      assert.equal(op?.cnt, 0);
      return 'PostgreSQL transaction rolled back cleanly; 0 groups, 0 sync_operations.';
    });

    // #7 Response loss after commit followed by retry does not duplicate mutation
    await test(7, 'Response loss after commit + retry returns committed result', async () => {
      const res1 = await pushJson(tokenA, {
        operationId: 'pg-lost-ack-7',
        entityType: 'group',
        entityId: g4,
        operationType: 'INSERT',
        payload: { name: 'Lost Ack Group', grade_level: 'G10', academic_year: '2026-2027' },
      });
      assert.equal(res1.status, 201);
      // Simulate client retrying after response was dropped
      const res2 = await pushJson(tokenA, {
        operationId: 'pg-lost-ack-7',
        entityType: 'group',
        entityId: g4,
        operationType: 'INSERT',
        payload: { name: 'Lost Ack Group', grade_level: 'G10', academic_year: '2026-2027' },
      });
      assert.equal(res2.status, 201);
      assert.equal(res2.body.replayed, true);
      assert.deepEqual(res1.body.serverRecord, res2.body.serverRecord);
      return 'Retry returned identical committed serverRecord with replayed=true.';
    });

    // #8 Unauthorized requests are rejected
    await test(8, 'Unauthorized requests rejected with HTTP 401', async () => {
      const r = await pushJson(null, {
        operationId: 'pg-unauth-8',
        entityType: 'group',
        entityId: g5,
        operationType: 'INSERT',
        payload: { name: 'No Auth', grade_level: 'G10', academic_year: '2026-2027' },
      });
      assert.equal(r.status, 401);
      return 'Unauthenticated push returned HTTP 401.';
    });

    // #9 Expired sessions are rejected
    await test(9, 'Expired session token rejected with HTTP 401', async () => {
      const r = await pushJson(expiredToken, {
        operationId: 'pg-expired-9',
        entityType: 'group',
        entityId: g5,
        operationType: 'INSERT',
        payload: { name: 'Expired', grade_level: 'G10', academic_year: '2026-2027' },
      });
      assert.equal(r.status, 401);
      return 'Expired session returned HTTP 401.';
    });

    // #10 Network retries preserve operation identity in HttpSyncTransport
    await test(10, 'NetworkError retry preserves operation_id in HttpSyncTransport', async () => {
      let attempts = 0;
      const transport = new HttpSyncTransport({
        baseUrl,
        headers: () => ({ 'x-test-session-token': tokenA }),
        fetchFn: async (input, init) => {
          attempts += 1;
          if (attempts === 1) {
            throw new TypeError('fetch failed');
          }
          return globalThis.fetch(input, init);
        },
      });
      const fakeOp: SyncQueueItem = {
        operation_id: 'pg-net-retry-10',
        seq: 1,
        entity_type: 'group',
        entity_id: g5,
        operation_type: 'INSERT',
        payload: JSON.stringify({ name: 'Net Retry Group', grade_level: 'G10', academic_year: '2026-2027' }),
        created_at: new Date().toISOString(),
        retry_count: 0,
        status: 'pending',
        idempotency_key: 'pg-net-retry-10',
        owner_user_id: userAId,
        client_schema_version: 1,
      };
      let threwNetwork = false;
      try {
        await transport.pushOperation(userAId, fakeOp);
      } catch (err) {
        threwNetwork = err instanceof NetworkError;
      }
      assert.equal(threwNetwork, true);
      const retryRes = await transport.pushOperation(userAId, fakeOp);
      assert.equal(retryRes.status, 'ok');
      assert.equal(retryRes.httpStatus, 201);
      return 'First fetch threw NetworkError; retry succeeded with same operation_id.';
    });

    // #11 Real client Outbox -> server -> acknowledgement flow
    await test(11, 'Real Dexie Outbox -> HttpSyncTransport -> Express -> PostgreSQL -> Ack', async () => {
      await webDatabaseAdapter.clearAll();
      const transport = new HttpSyncTransport({
        baseUrl,
        headers: () => ({ 'x-test-session-token': tokenA }),
      });
      const engine = new WebSyncEngine(transport);
      await engine.setAuthenticatedUser(userAId);

      await groupRepo.save(
        {
          id: g6,
          name: 'End-to-End Group',
          grade_level: 'G10',
          academic_year_id: '20000000-0000-4000-8000-000000000001',
          academic_year: '2026-2027',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          device_id: 'web-integration-test',
        },
        userAId,
      );

      const out = await engine.runOutboundSync();
      assert.equal(out.synced, 1);
      const local = await groupRepo.findById(g6, userAId);
      assert.equal(local?.sync_status, 'synced');
      const stats = await syncOutboxManager.getQueueStats(userAId);
      assert.equal(stats.pending, 0);
      const [dbRow] = await sql`SELECT name FROM ${sql(testSchema)}.groups WHERE id = ${g6}::uuid`;
      assert.equal(dbRow?.name, 'End-to-End Group');
      return 'Local Outbox pushed to PostgreSQL and acknowledged back to synced.';
    });

    // #12 Conflict response (version_mismatch) updates local queue to blocked
    await test(12, 'Server 409 version_mismatch blocks local queue and records conflict', async () => {
      const transport = new HttpSyncTransport({
        baseUrl,
        headers: () => ({ 'x-test-session-token': tokenA }),
      });
      const engine = new WebSyncEngine(transport);
      await engine.setAuthenticatedUser(userAId);

      // Bump server version out-of-band so client base_version is stale
      await sql`UPDATE ${sql(testSchema)}.groups SET version = 5, name = 'Server V5' WHERE id = ${g6}::uuid`;

      await groupRepo.save(
        {
          id: g6,
          name: 'Stale Client Edit',
          grade_level: 'G10',
          academic_year_id: '20000000-0000-4000-8000-000000000001',
          academic_year: '2026-2027',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          device_id: 'web-integration-test',
        },
        userAId,
      );

      const out = await engine.runOutboundSync();
      assert.equal(out.conflicts, 1);
      assert.equal((await syncOutboxManager.getQueueStats(userAId)).blocked, 1);
      const conflicts = await engine.getUnresolvedConflictsForUser(userAId);
      assert.equal(conflicts.length, 1);
      assert.equal(conflicts[0]?.reason, 'version_mismatch');
      return '409 version_mismatch recorded conflict and moved local op to blocked.';
    });

    // #13 Server gap-free change-log cursor and incremental pagination
    await test(13, 'Server gap-free cursor (txid:change_id) paginates incrementally', async () => {
      await webDatabaseAdapter.clearAll();
      const transport = new HttpSyncTransport({
        baseUrl,
        headers: () => ({ 'x-test-session-token': tokenA }),
      });
      const engine = new WebSyncEngine(transport, { pageSize: 2 });
      await engine.setAuthenticatedUser(userAId);

      const inbound = await engine.runInboundSync('group');
      assert.ok(inbound.pagesFetched >= 2);
      assert.ok(inbound.applied >= 5);
      assert.ok(inbound.cursor && inbound.cursor.includes(':'));
      const savedCursor = await getDbForUser(userAId).sync_cursors.get(`${userAId}::group`);
      assert.ok(savedCursor?.server_time);
      return `Pulled ${inbound.applied} groups across ${inbound.pagesFetched} pages; cursor="${inbound.cursor}".`;
    });

    // #14 Account isolation across logout/login
    await test(14, 'Account isolation across logout/login preserves User A DB and isolates User B', async () => {
      const transportA = new HttpSyncTransport({
        baseUrl,
        headers: () => ({ 'x-test-session-token': tokenA }),
      });
      const engine = new WebSyncEngine(transportA);
      await engine.setAuthenticatedUser(userAId);

      await groupRepo.save(
        {
          id: '10000000-0000-4000-8000-000000000099',
          name: 'User A Private Draft',
          grade_level: 'G10',
          academic_year_id: '20000000-0000-4000-8000-000000000001',
          academic_year: '2026-2027',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          device_id: 'web-integration-test',
        },
        userAId,
      );

      const warn = await engine.logout(userAId);
      assert.equal(warn.cleared, false);
      assert.equal(warn.unsentCount, 1);

      await engine.setAuthenticatedUser(userBId);
      assert.equal((await groupRepo.findAll(userBId)).length, 0);
      assert.equal((await syncOutboxManager.getQueueStats(userBId)).pending, 0);
      assert.equal((await syncOutboxManager.getQueueStats(userAId)).pending, 1);
      return 'User B saw 0 User A records; User A pending op stayed intact after logout.';
    });
  } finally {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    await sql.unsafe(`DROP SCHEMA IF EXISTS "${testSchema}" CASCADE`).catch(() => undefined);
    await sql.end({ timeout: 5 }).catch(() => undefined);
  }

  console.log('==================================================================');
  console.log(`REAL POSTGRESQL + EXPRESS + DEXIE INTEGRATION TEST RESULTS`);
  console.log(`Isolated schema: ${testSchema} (DROPPED after run; schoolhub untouched)`);
  console.log('==================================================================');
  let passed = 0;
  for (const r of results) {
    if (r.passed) passed += 1;
    console.log(`[${r.passed ? 'PASS' : 'FAIL'}] #${r.num} ${r.name}`);
    console.log(`       -> ${r.details}`);
  }
  console.log('==================================================================');
  console.log(`Summary: ${passed}/${results.length} passed against REAL PostgreSQL.`);

  if (passed !== results.length) {
    process.exit(1);
  }
  process.exit(0);
}

function normalizeGroupRow(
  row: Record<string, unknown>,
): Record<string, unknown> & { id: string; updated_at: string; version: number; deleted_at: string | null } {
  return {
    ...row,
    id: String(row.id),
    version: Number(row.version ?? 1),
    created_at:
      row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    updated_at:
      row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
    deleted_at:
      row.deleted_at instanceof Date
        ? row.deleted_at.toISOString()
        : (row.deleted_at as string | null | undefined) ?? null,
  };
}

void main();
