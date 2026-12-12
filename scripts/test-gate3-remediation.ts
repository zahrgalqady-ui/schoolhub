/**
 * GATE 3 REMEDIATION — Real Isolated PostgreSQL Verification Suite
 *
 * Tests:
 * - R1: Atomic transactions (single tx for sync_operations + groups + change_log)
 * - R2: Gap-free change-log cursor (`xid8` + `pg_snapshot_xmin`) under delayed commits
 * - R3: Trigger-enforced version increments, tombstones, partial unique index, delete-vs-edit
 * - R4: Idempotency retention compaction, stale processing recovery, user isolation
 *
 * ISOLATION GUARANTEE:
 * - Creates a dedicated temporary schema `schoolhub_remed_<hex>` and drops it in `finally`.
 * - NEVER modifies production `schoolhub`.
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import postgres from 'postgres';
import { env } from '../server/env.ts';
import { computePayloadHash } from '../server/lib/canonicalHash.ts';
import { decodeSyncCursor, encodeSyncCursor } from '../server/lib/syncCursor.ts';

interface ResultRow {
  num: number;
  group: string;
  name: string;
  passed: boolean;
  details: string;
}

const results: ResultRow[] = [];

async function run(num: number, group: string, name: string, fn: () => Promise<string>): Promise<void> {
  try {
    const details = await fn();
    results.push({ num, group, name, passed: true, details });
  } catch (err) {
    results.push({
      num,
      group,
      name,
      passed: false,
      details: err instanceof Error ? err.message : String(err),
    });
  }
}

async function pullPage(
  sql: postgres.Sql,
  schema: string,
  entityType: string,
  cursor: string | null,
  limit: number,
) {
  const decoded = decodeSyncCursor(cursor);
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
        FROM ${sql(schema)}.sync_change_log c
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
        FROM ${sql(schema)}.sync_change_log c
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
    rows: pageRows,
    hasMore,
    nextCursor: last ? encodeSyncCursor(last.txid, last.change_id) : cursor,
  };
}

async function execIdempotentGroupOp(
  sql: postgres.Sql,
  schema: string,
  opts: {
    userId: string;
    operationId: string;
    entityId: string;
    operationType: 'INSERT' | 'UPDATE' | 'DELETE';
    payload: Record<string, unknown>;
    baseVersion?: number | null;
    failMidTx?: boolean;
  },
) {
  const payloadHash = computePayloadHash({
    entityType: 'group',
    operationType: opts.operationType,
    payload: {
      entityId: opts.entityId,
      baseVersion: opts.baseVersion ?? null,
      data: opts.payload,
    },
  });

  return sql.begin(async (tx) => {
    const [claimed] = await tx<Array<{ id: string }>>`
      INSERT INTO ${sql(schema)}.sync_operations
        (user_id, operation_id, entity_type, operation_type, payload_hash, status, http_status, response_body)
      VALUES
        (${opts.userId}::uuid, ${opts.operationId}, 'group', ${opts.operationType}, ${payloadHash}, 'processing', 200, '{}'::jsonb)
      ON CONFLICT (user_id, operation_id) DO NOTHING
      RETURNING id
    `;

    if (!claimed) {
      const [existing] = await tx<Array<Record<string, unknown>>>`
        SELECT * FROM ${sql(schema)}.sync_operations
        WHERE user_id = ${opts.userId}::uuid AND operation_id = ${opts.operationId}
        FOR UPDATE
        LIMIT 1
      `;
      if (!existing) return { code: 'OPERATION_IN_PROGRESS', status: 409, replayed: false, body: {} };
      if (String(existing.payload_hash) !== payloadHash) {
        return { code: 'IDEMPOTENCY_CONFLICT', status: 409, replayed: false, body: {} };
      }
      if (existing.status === 'processing') {
        return { code: 'OPERATION_IN_PROGRESS', status: 409, replayed: false, body: {} };
      }
      if (existing.status === 'needs_reconciliation') {
        return { code: 'OPERATION_NEEDS_RECONCILIATION', status: 409, replayed: false, body: {} };
      }
      if (existing.status === 'expired') {
        return { code: 'OPERATION_EXPIRED', status: 409, replayed: false, body: {} };
      }
      return {
        code: 'OK',
        status: Number(existing.http_status),
        replayed: true,
        body: (existing.response_body ?? {}) as Record<string, unknown>,
      };
    }

    if (opts.failMidTx) {
      await tx`
        INSERT INTO ${sql(schema)}.groups (id, name, grade_level, academic_year)
        VALUES (${opts.entityId}::uuid, ${String(opts.payload.name ?? 'Fail')}, 'G10', '2026')
      `;
      throw new Error('Forced mid-transaction failure');
    }

    let status = 200;
    let body: Record<string, unknown>;

    if (opts.operationType === 'INSERT') {
      const [row] = await tx<Array<Record<string, unknown>>>`
        INSERT INTO ${sql(schema)}.groups (id, name, grade_level, academic_year)
        VALUES (${opts.entityId}::uuid, ${String(opts.payload.name ?? 'G')}, ${String(opts.payload.grade_level ?? 'G10')}, ${String(opts.payload.academic_year ?? '2026')})
        RETURNING *
      `;
      status = 201;
      body = { status: 'ok', serverRecord: row };
    } else {
      const [existing] = await tx<Array<Record<string, unknown>>>`
        SELECT * FROM ${sql(schema)}.groups WHERE id = ${opts.entityId}::uuid FOR UPDATE
      `;
      if (!existing) {
        status = 404;
        body = { status: 'rejected', code: 'NOT_FOUND' };
      } else if (existing.deleted_at !== null) {
        if (opts.operationType === 'DELETE') {
          status = 200;
          body = { status: 'ok', serverRecord: existing };
        } else {
          status = 409;
          body = { status: 'conflict', code: 'RECORD_DELETED', reason: 'server_deleted', serverRecord: existing };
        }
      } else if (typeof opts.baseVersion === 'number' && opts.baseVersion !== Number(existing.version)) {
        status = 409;
        body = { status: 'conflict', code: 'VERSION_MISMATCH', reason: 'version_mismatch', serverRecord: existing };
      } else if (opts.operationType === 'DELETE') {
        const [del] = await tx<Array<Record<string, unknown>>>`
          UPDATE ${sql(schema)}.groups SET deleted_at = clock_timestamp() WHERE id = ${opts.entityId}::uuid RETURNING *
        `;
        status = 200;
        body = { status: 'ok', serverRecord: del };
      } else {
        const [upd] = await tx<Array<Record<string, unknown>>>`
          UPDATE ${sql(schema)}.groups
          SET name = ${String(opts.payload.name ?? existing.name)}
          WHERE id = ${opts.entityId}::uuid
          RETURNING *
        `;
        status = 200;
        body = { status: 'ok', serverRecord: upd };
      }
    }

    await tx`
      UPDATE ${sql(schema)}.sync_operations
      SET status = 'completed',
          http_status = ${status},
          response_body = ${sql.json(body as postgres.JSONValue)},
          entity_id = ${opts.entityId}::uuid,
          updated_at = NOW()
      WHERE id = ${claimed.id}::uuid
    `;

    return { code: 'OK', status, replayed: false, body };
  });
}

async function main(): Promise<void> {
  if (!env.databaseUrl) {
    throw new Error('DATABASE_URL is required');
  }
  const schema = `schoolhub_remed_${crypto.randomBytes(4).toString('hex')}`;
  const sql = postgres(env.databaseUrl, { ssl: 'require', prepare: false, max: 10 });
  const sql2 = postgres(env.databaseUrl, { ssl: 'require', prepare: false, max: 4 });
  const userA = 'aaaa1111-1111-4111-8111-111111111111';
  const userB = 'bbbb2222-2222-4222-8222-222222222222';

  try {
    // Provision exact draft migration DDL in isolated temp schema
    await sql.unsafe(`
      CREATE SCHEMA "${schema}";

      CREATE TABLE "${schema}".users (
        id UUID PRIMARY KEY,
        username TEXT NOT NULL UNIQUE
      );

      CREATE TABLE "${schema}".groups (
        id UUID PRIMARY KEY,
        name VARCHAR(120) NOT NULL,
        grade_level VARCHAR(64) NOT NULL,
        academic_year VARCHAR(32) NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        deleted_at TIMESTAMPTZ NULL
      );

      CREATE UNIQUE INDEX groups_name_year_unique_idx
        ON "${schema}".groups (name, academic_year)
        WHERE deleted_at IS NULL;

      CREATE TABLE "${schema}".sync_change_log (
        change_id BIGSERIAL PRIMARY KEY,
        txid xid8 NOT NULL DEFAULT pg_current_xact_id(),
        entity_type VARCHAR(64) NOT NULL,
        entity_id UUID NOT NULL,
        operation_type VARCHAR(16) NOT NULL,
        version INTEGER NOT NULL,
        record_snapshot JSONB NOT NULL,
        changed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
        CONSTRAINT sync_change_log_op_chk CHECK (operation_type IN ('INSERT', 'UPDATE', 'DELETE'))
      );

      CREATE INDEX sync_change_log_entity_cursor_idx
        ON "${schema}".sync_change_log (entity_type, txid ASC, change_id ASC);

      CREATE TABLE "${schema}".sync_operations (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES "${schema}".users(id) ON DELETE CASCADE,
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
        compacted_at TIMESTAMPTZ NULL,
        CONSTRAINT sync_operations_user_operation_unique UNIQUE (user_id, operation_id),
        CONSTRAINT sync_operations_status_chk CHECK (status IN ('processing', 'completed', 'failed', 'expired', 'needs_reconciliation'))
      );

      CREATE OR REPLACE FUNCTION "${schema}".bump_sync_metadata()
      RETURNS TRIGGER AS $$
      BEGIN
        NEW.updated_at := clock_timestamp();
        IF TG_OP = 'INSERT' THEN
          NEW.version := COALESCE(NEW.version, 1);
        ELSIF TG_OP = 'UPDATE' THEN
          NEW.version := COALESCE(OLD.version, 1) + 1;
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;

      CREATE TRIGGER groups_bump_sync_metadata_trg
        BEFORE INSERT OR UPDATE ON "${schema}".groups
        FOR EACH ROW EXECUTE FUNCTION "${schema}".bump_sync_metadata();

      CREATE OR REPLACE FUNCTION "${schema}".log_group_change()
      RETURNS TRIGGER AS $$
      DECLARE
        v_op VARCHAR(16);
      BEGIN
        IF TG_OP = 'INSERT' THEN
          v_op := CASE WHEN NEW.deleted_at IS NOT NULL THEN 'DELETE' ELSE 'INSERT' END;
        ELSIF TG_OP = 'UPDATE' THEN
          IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
            v_op := 'DELETE';
          ELSE
            v_op := 'UPDATE';
          END IF;
        ELSE
          RETURN OLD;
        END IF;
        INSERT INTO "${schema}".sync_change_log (txid, entity_type, entity_id, operation_type, version, record_snapshot, changed_at)
        VALUES (pg_current_xact_id(), 'group', NEW.id, v_op, NEW.version, to_jsonb(NEW), NEW.updated_at);
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;

      CREATE TRIGGER groups_log_change_trg
        AFTER INSERT OR UPDATE ON "${schema}".groups
        FOR EACH ROW EXECUTE FUNCTION "${schema}".log_group_change();

      INSERT INTO "${schema}".users VALUES ('${userA}', 'a'), ('${userB}', 'b');
    `);

    // -------------------------------------------------------------------------
    // R1: Atomic Transaction
    // -------------------------------------------------------------------------
    const gAtom = '10000000-0000-4000-8000-000000000001';
    const gFail = '10000000-0000-4000-8000-000000000002';
    const gConc = '10000000-0000-4000-8000-000000000003';

    await run(1, 'R1', 'Single transaction commits group, change_log, and sync_operations', async () => {
      const r = await execIdempotentGroupOp(sql, schema, {
        userId: userA,
        operationId: 'r1-ok',
        entityId: gAtom,
        operationType: 'INSERT',
        payload: { name: 'Atomic 1', grade_level: 'G10', academic_year: '2026' },
      });
      assert.equal(r.status, 201);
      const [logCnt] = await sql`SELECT COUNT(*)::int AS cnt FROM ${sql(schema)}.sync_change_log WHERE entity_id = ${gAtom}::uuid`;
      const [opCnt] = await sql`SELECT COUNT(*)::int AS cnt FROM ${sql(schema)}.sync_operations WHERE operation_id = 'r1-ok'`;
      assert.equal(logCnt?.cnt, 1);
      assert.equal(opCnt?.cnt, 1);
      return 'All 3 tables committed atomically inside 1 transaction.';
    });

    await run(2, 'R1', 'Forced mid-tx failure rolls back group, change_log, and sync_operations', async () => {
      let threw = false;
      try {
        await execIdempotentGroupOp(sql, schema, {
          userId: userA,
          operationId: 'r1-fail',
          entityId: gFail,
          operationType: 'INSERT',
          payload: { name: 'Rollback Me' },
          failMidTx: true,
        });
      } catch {
        threw = true;
      }
      assert.equal(threw, true);
      const [gCnt] = await sql`SELECT COUNT(*)::int AS cnt FROM ${sql(schema)}.groups WHERE id = ${gFail}::uuid`;
      const [lCnt] = await sql`SELECT COUNT(*)::int AS cnt FROM ${sql(schema)}.sync_change_log WHERE entity_id = ${gFail}::uuid`;
      const [oCnt] = await sql`SELECT COUNT(*)::int AS cnt FROM ${sql(schema)}.sync_operations WHERE operation_id = 'r1-fail'`;
      assert.equal(gCnt?.cnt, 0);
      assert.equal(lCnt?.cnt, 0);
      assert.equal(oCnt?.cnt, 0);
      return 'Rolled back cleanly: 0 groups, 0 change_log, 0 sync_operations.';
    });

    await run(3, 'R1', 'Concurrent duplicate requests execute exactly 1 mutation & 1 change_log', async () => {
      const replies = await Promise.all([
        execIdempotentGroupOp(sql, schema, {
          userId: userA,
          operationId: 'r1-conc',
          entityId: gConc,
          operationType: 'INSERT',
          payload: { name: 'Conc Group', grade_level: 'G10', academic_year: '2026' },
        }),
        execIdempotentGroupOp(sql, schema, {
          userId: userA,
          operationId: 'r1-conc',
          entityId: gConc,
          operationType: 'INSERT',
          payload: { name: 'Conc Group', grade_level: 'G10', academic_year: '2026' },
        }),
        execIdempotentGroupOp(sql, schema, {
          userId: userA,
          operationId: 'r1-conc',
          entityId: gConc,
          operationType: 'INSERT',
          payload: { name: 'Conc Group', grade_level: 'G10', academic_year: '2026' },
        }),
      ]);
      assert.equal(replies.filter((x) => !x.replayed).length, 1);
      assert.equal(replies.filter((x) => x.replayed).length, 2);
      const [lCnt] = await sql`SELECT COUNT(*)::int AS cnt FROM ${sql(schema)}.sync_change_log WHERE entity_id = ${gConc}::uuid`;
      assert.equal(lCnt?.cnt, 1);
      return '3 concurrent requests -> 1 original + 2 replays; 1 change_log row.';
    });

    // -------------------------------------------------------------------------
    // R2: Gap-Free Change Tracking (`xid8` + `pg_snapshot_xmin`)
    // -------------------------------------------------------------------------
    const basePage = await pullPage(sql, schema, 'group', null, 100);
    let r2Cursor = basePage.nextCursor;

    await run(4, 'R2', 'Delayed Tx A commits after Tx B: cursor never advances past Tx A', async () => {
      const gA = '20000000-0000-4000-8000-00000000000a';
      const gB = '20000000-0000-4000-8000-00000000000b';
      let releaseA!: () => void;
      let readyA!: () => void;
      const aInserted = new Promise<void>((r) => (readyA = r));
      const aGate = new Promise<void>((r) => (releaseA = r));

      const txA = sql2.begin(async (tx) => {
        await tx`INSERT INTO ${sql(schema)}.groups (id, name, grade_level, academic_year) VALUES (${gA}::uuid, 'Delayed A', 'G10', '2030')`;
        readyA();
        await aGate;
      });
      await aInserted;
      await sql`INSERT INTO ${sql(schema)}.groups (id, name, grade_level, academic_year) VALUES (${gB}::uuid, 'Fast B', 'G10', '2030')`;

      // While Tx A is uncommitted, safe_xmin holds back BOTH A and B!
      const whileOpen = await pullPage(sql, schema, 'group', r2Cursor, 10);
      assert.equal(whileOpen.rows.length, 0);
      assert.equal(whileOpen.nextCursor, r2Cursor);

      // Now Tx A commits
      releaseA();
      await txA;

      const afterCommit = await pullPage(sql, schema, 'group', r2Cursor, 10);
      const ids = afterCommit.rows.map((r) => r.entity_id);
      assert.deepEqual(ids, [gA, gB]);
      r2Cursor = afterCommit.nextCursor;
      return 'Held cursor safely while Tx A open; returned [A, B] in order after commit.';
    });

    await run(5, 'R2', '5 concurrent writers produce zero gaps', async () => {
      const ids = Array.from({ length: 5 }, (_, i) => `20000000-0000-4000-8000-00000000010${i}`);
      await Promise.all(
        ids.map((id, i) =>
          sql`INSERT INTO ${sql(schema)}.groups (id, name, grade_level, academic_year) VALUES (${id}::uuid, ${'P' + i}, 'G10', '2031')`,
        ),
      );
      const pulled = await pullPage(sql, schema, 'group', r2Cursor, 20);
      assert.equal(pulled.rows.length, 5);
      for (const id of ids) {
        assert.ok(pulled.rows.some((r) => r.entity_id === id));
      }
      r2Cursor = pulled.nextCursor;
      return 'All 5 concurrent inserts captured with 0 gaps.';
    });

    await run(6, 'R2', 'Equal timestamps ordered deterministically by (txid, change_id)', async () => {
      const e1 = '20000000-0000-4000-8000-000000000201';
      const e2 = '20000000-0000-4000-8000-000000000202';
      await sql.begin(async (tx) => {
        await tx`INSERT INTO ${sql(schema)}.groups (id, name, grade_level, academic_year) VALUES (${e1}::uuid, 'Eq1', 'G10', '2032')`;
        await tx`INSERT INTO ${sql(schema)}.groups (id, name, grade_level, academic_year) VALUES (${e2}::uuid, 'Eq2', 'G10', '2032')`;
      });
      const p1 = await pullPage(sql, schema, 'group', r2Cursor, 1);
      const p2 = await pullPage(sql, schema, 'group', p1.nextCursor, 1);
      assert.equal(p1.rows[0]?.entity_id, e1);
      assert.equal(p2.rows[0]?.entity_id, e2);
      r2Cursor = p2.nextCursor;
      return 'Paginated [Eq1] -> [Eq2] deterministically within same tx.';
    });

    await run(7, 'R2', 'Multiple changes to same entity capture INSERT, UPDATE, DELETE', async () => {
      const mId = '20000000-0000-4000-8000-000000000301';
      await sql`INSERT INTO ${sql(schema)}.groups (id, name, grade_level, academic_year) VALUES (${mId}::uuid, 'V1', 'G10', '2033')`;
      await sql`UPDATE ${sql(schema)}.groups SET name = 'V2' WHERE id = ${mId}::uuid`;
      await sql`UPDATE ${sql(schema)}.groups SET deleted_at = clock_timestamp() WHERE id = ${mId}::uuid`;
      const pulled = await pullPage(sql, schema, 'group', r2Cursor, 10);
      assert.deepEqual(
        pulled.rows.map((r) => `${r.operation_type}:v${r.version}`),
        ['INSERT:v1', 'UPDATE:v2', 'DELETE:v3'],
      );
      r2Cursor = pulled.nextCursor;
      return 'Captured full lifecycle: INSERT:v1 -> UPDATE:v2 -> DELETE:v3.';
    });

    await run(8, 'R2', 'Insert, update, and tombstone during pagination are all resumed safely', async () => {
      const x1 = '20000000-0000-4000-8000-000000000401';
      const x2 = '20000000-0000-4000-8000-000000000402';
      await sql`INSERT INTO ${sql(schema)}.groups (id, name, grade_level, academic_year) VALUES (${x1}::uuid, 'X1', 'G10', '2034')`;
      const pg1 = await pullPage(sql, schema, 'group', r2Cursor, 1);
      assert.equal(pg1.rows[0]?.entity_id, x1);

      // Mutate while client is "disconnected" between pages
      await sql`INSERT INTO ${sql(schema)}.groups (id, name, grade_level, academic_year) VALUES (${x2}::uuid, 'X2', 'G10', '2034')`;
      await sql`UPDATE ${sql(schema)}.groups SET name = 'X1-upd' WHERE id = ${x1}::uuid`;
      await sql`UPDATE ${sql(schema)}.groups SET deleted_at = clock_timestamp() WHERE id = ${x2}::uuid`;

      // Client resumes from saved cursor
      const pg2 = await pullPage(sql, schema, 'group', pg1.nextCursor, 10);
      assert.deepEqual(
        pg2.rows.map((r) => `${r.entity_id.slice(-2)}:${r.operation_type}`),
        ['02:INSERT', '01:UPDATE', '02:DELETE'],
      );
      // Repeated pull returns 0 and keeps cursor intact
      const pg3 = await pullPage(sql, schema, 'group', pg2.nextCursor, 10);
      assert.equal(pg3.rows.length, 0);
      assert.equal(pg3.nextCursor, pg2.nextCursor);
      r2Cursor = pg3.nextCursor;
      return 'Insert, update, and tombstone during pagination all resumed; repeated pull idempotent.';
    });

    // -------------------------------------------------------------------------
    // R3: Version, Triggers, Tombstones & Partial Unique Index
    // -------------------------------------------------------------------------
    await run(9, 'R3', 'Direct DB UPDATE triggers atomic version increment & updated_at bump', async () => {
      const dId = '30000000-0000-4000-8000-000000000001';
      await sql`INSERT INTO ${sql(schema)}.groups (id, name, grade_level, academic_year) VALUES (${dId}::uuid, 'Direct1', 'G10', '2035')`;
      const [before] = await sql`SELECT version, updated_at FROM ${sql(schema)}.groups WHERE id = ${dId}::uuid`;
      await new Promise((r) => setTimeout(r, 15));
      await sql`UPDATE ${sql(schema)}.groups SET name = 'Direct2' WHERE id = ${dId}::uuid`;
      const [after] = await sql`SELECT version, updated_at FROM ${sql(schema)}.groups WHERE id = ${dId}::uuid`;
      assert.equal(Number(before?.version), 1);
      assert.equal(Number(after?.version), 2);
      assert.ok(new Date(after!.updated_at).getTime() > new Date(before!.updated_at).getTime());
      return 'Direct SQL UPDATE bumped version 1->2 and advanced updated_at.';
    });

    await run(10, 'R3', 'Re-create after soft-delete succeeds via partial unique index', async () => {
      const s1 = '30000000-0000-4000-8000-000000000011';
      const s2 = '30000000-0000-4000-8000-000000000012';
      await sql`INSERT INTO ${sql(schema)}.groups (id, name, grade_level, academic_year) VALUES (${s1}::uuid, 'Reusable', 'G10', '2036')`;
      await sql`UPDATE ${sql(schema)}.groups SET deleted_at = clock_timestamp() WHERE id = ${s1}::uuid`;
      await sql`INSERT INTO ${sql(schema)}.groups (id, name, grade_level, academic_year) VALUES (${s2}::uuid, 'Reusable', 'G10', '2036')`;
      const active = await sql`SELECT id FROM ${sql(schema)}.groups WHERE name='Reusable' AND academic_year='2036' AND deleted_at IS NULL`;
      assert.equal(active.length, 1);
      assert.equal(active[0]?.id, s2);
      return 'Soft-deleted record preserved as tombstone; new active record created with same name/year.';
    });

    await run(11, 'R3', 'Delete-vs-edit conflict rejected on soft-deleted group', async () => {
      const s1 = '30000000-0000-4000-8000-000000000011';
      const res = await execIdempotentGroupOp(sql, schema, {
        userId: userA,
        operationId: 'r3-del-vs-edit',
        entityId: s1,
        operationType: 'UPDATE',
        payload: { name: 'Resurrect Attempt' },
        baseVersion: 1,
      });
      assert.equal(res.status, 409);
      assert.equal(res.body.code, 'RECORD_DELETED');
      return 'HTTP 409 RECORD_DELETED prevented silent resurrection.';
    });

    await run(12, 'R3', 'Concurrent updates produce monotonic versions with no lost increment', async () => {
      const cId = '30000000-0000-4000-8000-000000000020';
      await sql`INSERT INTO ${sql(schema)}.groups (id, name, grade_level, academic_year) VALUES (${cId}::uuid, 'C0', 'G10', '2037')`;
      await Promise.all([
        sql`UPDATE ${sql(schema)}.groups SET name = 'CA' WHERE id = ${cId}::uuid`,
        sql`UPDATE ${sql(schema)}.groups SET name = 'CB' WHERE id = ${cId}::uuid`,
        sql`UPDATE ${sql(schema)}.groups SET name = 'CC' WHERE id = ${cId}::uuid`,
      ]);
      const [final] = await sql`SELECT version FROM ${sql(schema)}.groups WHERE id = ${cId}::uuid`;
      assert.equal(Number(final?.version), 4);
      return '3 concurrent updates serialized cleanly to version=4.';
    });

    // -------------------------------------------------------------------------
    // R4: Idempotency Retention & Stale Processing
    // -------------------------------------------------------------------------
    await run(13, 'R4', 'Retry before expiration replays original committed response', async () => {
      const r = await execIdempotentGroupOp(sql, schema, {
        userId: userA,
        operationId: 'r1-ok',
        entityId: gAtom,
        operationType: 'INSERT',
        payload: { name: 'Atomic 1', grade_level: 'G10', academic_year: '2026' },
      });
      assert.equal(r.replayed, true);
      assert.equal(r.status, 201);
      return 'Replayed HTTP 201 from cached response_body.';
    });

    await run(14, 'R4', 'Compacted expired record rejects retry with OPERATION_EXPIRED (no duplicate)', async () => {
      await sql`
        UPDATE ${sql(schema)}.sync_operations
        SET expires_at = NOW() - INTERVAL '1 day'
        WHERE user_id = ${userA}::uuid AND operation_id = 'r1-ok'
      `;
      // Run compaction job (retains identity row!)
      await sql`
        UPDATE ${sql(schema)}.sync_operations
        SET status = 'expired', response_body = '{"compacted":true}'::jsonb, compacted_at = NOW()
        WHERE status IN ('completed', 'failed') AND expires_at < NOW()
      `;
      const retry = await execIdempotentGroupOp(sql, schema, {
        userId: userA,
        operationId: 'r1-ok',
        entityId: gAtom,
        operationType: 'INSERT',
        payload: { name: 'Atomic 1', grade_level: 'G10', academic_year: '2026' },
      });
      assert.equal(retry.status, 409);
      assert.equal(retry.code, 'OPERATION_EXPIRED');
      const [gCnt] = await sql`SELECT COUNT(*)::int AS cnt FROM ${sql(schema)}.groups WHERE id = ${gAtom}::uuid`;
      assert.equal(gCnt?.cnt, 1);
      return 'Compacted row blocked retry with 409 OPERATION_EXPIRED; 0 duplicate mutations.';
    });

    await run(15, 'R4', 'Duplicate during processing returns OPERATION_IN_PROGRESS; stale moves to needs_reconciliation', async () => {
      const pHash = computePayloadHash({
        entityType: 'group',
        operationType: 'INSERT',
        payload: { entityId: gFail, baseVersion: null, data: { name: 'InFlight' } },
      });
      await sql`
        INSERT INTO ${sql(schema)}.sync_operations
          (user_id, operation_id, entity_type, operation_type, payload_hash, status, updated_at)
        VALUES
          (${userA}::uuid, 'r4-proc', 'group', 'INSERT', ${pHash}, 'processing', NOW() - INTERVAL '10 minutes')
      `;
      const during = await execIdempotentGroupOp(sql, schema, {
        userId: userA,
        operationId: 'r4-proc',
        entityId: gFail,
        operationType: 'INSERT',
        payload: { name: 'InFlight' },
      });
      assert.equal(during.code, 'OPERATION_IN_PROGRESS');

      // Recover stale processing -> needs_reconciliation
      await sql`
        UPDATE ${sql(schema)}.sync_operations
        SET status = 'needs_reconciliation', updated_at = NOW()
        WHERE status = 'processing' AND updated_at < NOW() - INTERVAL '5 minutes'
      `;
      const after = await execIdempotentGroupOp(sql, schema, {
        userId: userA,
        operationId: 'r4-proc',
        entityId: gFail,
        operationType: 'INSERT',
        payload: { name: 'InFlight' },
      });
      assert.equal(after.code, 'OPERATION_NEEDS_RECONCILIATION');
      return 'In-flight returned OPERATION_IN_PROGRESS; stale recovered to needs_reconciliation (no blind retry).';
    });

    await run(16, 'R4', 'Same operation_id with mismatched payload rejected; User B isolated', async () => {
      const mismatch = await execIdempotentGroupOp(sql, schema, {
        userId: userA,
        operationId: 'r1-ok',
        entityId: gAtom,
        operationType: 'INSERT',
        payload: { name: 'TAMPERED' },
      });
      assert.equal(mismatch.code, 'IDEMPOTENCY_CONFLICT');

      const gUserB = '40000000-0000-4000-8000-000000000001';
      const userBRes = await execIdempotentGroupOp(sql, schema, {
        userId: userB,
        operationId: 'r1-ok', // Same operation_id as User A, isolated by user_id
        entityId: gUserB,
        operationType: 'INSERT',
        payload: { name: 'User B Own', grade_level: 'G10', academic_year: '2038' },
      });
      assert.equal(userBRes.status, 201);
      assert.equal(userBRes.replayed, false);
      return 'User A mismatch -> 409 IDEMPOTENCY_CONFLICT; User B same operation_id executed cleanly.';
    });
  } finally {
    await sql.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => undefined);
    await sql.end({ timeout: 5 }).catch(() => undefined);
    await sql2.end({ timeout: 5 }).catch(() => undefined);
  }

  console.log('==================================================================');
  console.log('GATE 3 REMEDIATION — REAL ISOLATED POSTGRESQL RESULTS');
  console.log(`Isolated schema: ${schema} (DROPPED after run; schoolhub untouched)`);
  console.log('==================================================================');
  let passed = 0;
  for (const r of results) {
    if (r.passed) passed += 1;
    console.log(`[${r.passed ? 'PASS' : 'FAIL'}] #${r.num} [${r.group}] ${r.name}`);
    console.log(`       -> ${r.details}`);
  }
  console.log('==================================================================');
  console.log(`Summary: ${passed}/${results.length} passed.`);
  process.exit(passed === results.length ? 0 : 1);
}

void main();
