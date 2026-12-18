/**
 * R4-1A — Secure Sync Pull Authorization Verification Suite
 *
 * Strictly DB-free (zero Supabase/PostgreSQL network connections, zero migrations/seeds).
 * Verifies BOTH:
 * 1) Structural SQL query constraints emitted by `defaultExecutePull` (WHERE, EXISTS, joins,
 *    ORDER BY publish_seq ASC, LIMIT, BigInt cursor, no client-supplied scope params).
 * 2) Actual relational evaluation of the emitted SQL clauses against an in-memory relational
 *    schema mirroring `schoolhub` tables (users, roles, teachers, academic_years, groups,
 *    students, parent_students, timetable_entries, sync_publish_state, sync_change_log).
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { getTableColumns } from 'drizzle-orm';
import { env } from '../server/env.ts';
import {
  createSyncRouter,
  defaultExecutePull,
  type RawSyncSqlClient,
  type SyncPullOutcome,
} from '../server/routes/syncOperations.ts';
import { parentStudents } from '../server/schema.ts';
import { IdempotencyConflictError } from '../server/services/idempotency.ts';
import { isSyncEngineEnabled } from '../src/core/sync/syncFeatureFlag.ts';
import type { AuthUser, UserRole } from '../shared/schemas.ts';

interface CapturedSqlQuery {
  sqlText: string;
  params: unknown[];
}

interface InMemorySyncDb {
  schemaMigrated: boolean;
  publishState: { stream_key: string; last_seq: string; min_retained_seq: string };
  roles: Array<{ id: string; name: string }>;
  users: Array<{ id: string; role_id: string; is_active: boolean }>;
  academic_years: Array<{ id: string; name: string; is_current: boolean }>;
  groups: Array<{
    id: string;
    name: string;
    grade_level: string;
    academic_year_id: string | null;
    academic_year: string;
    deleted_at: Date | null;
  }>;
  teachers: Array<{ id: string; user_id: string }>;
  students: Array<{ id: string; user_id: string; group_id: string | null }>;
  parent_students: Array<{ id: string; parent_user_id: string; student_id: string }>;
  timetable_entries: Array<{ id: string; group_id: string; teacher_id: string }>;
  sync_change_log: Array<{
    event_id: string;
    publish_seq: string;
    entity_type: string;
    entity_id: string | null;
    event_type: string;
    envelope_version: number;
    event_schema_version: number;
    ignorable: boolean;
    entity_version: number;
    actor_user_id: string | null;
    correlation_id: string | null;
    occurred_at: Date;
    payload: Record<string, unknown>;
  }>;
}

/**
 * Builds a strict SQL-evaluating mock of `RawSyncSqlClient` (`postgres.Sql` tagged template).
 * Rather than blindly returning fixtures, it parses and evaluates the ACTUAL SQL predicates
 * and EXISTS subqueries emitted by `defaultExecutePull` against `db`.
 * If `defaultExecutePull` omits any required SQL predicate (e.g. EXISTS, is_active,
 * academic_years.is_current, group_id match), rows will leak and assertions will fail.
 */
function createSqlEvaluatingClient(
  db: InMemorySyncDb,
  capturedQueries: CapturedSqlQuery[],
): RawSyncSqlClient {
  const sqlFn = (strings: TemplateStringsArray, ...values: unknown[]) => {
    let sqlText = '';
    for (let i = 0; i < strings.length; i += 1) {
      sqlText += strings[i];
      if (i < values.length) {
        sqlText += `$${i + 1}`;
      }
    }
    const normalized = sqlText.replace(/\s+/g, ' ').trim();
    capturedQueries.push({ sqlText: normalized, params: values });

    return Promise.resolve().then(() => {
      // 1. Gate E2 preflight check
      if (normalized.includes("to_regclass('schoolhub.sync_operations')")) {
        if (!db.schemaMigrated) {
          return [
            {
              ops_tbl: null,
              log_tbl: null,
              state_tbl: null,
              reg_tbl: null,
              audit_tbl: null,
              has_publish_seq: false,
            },
          ];
        }
        return [
          {
            ops_tbl: 'schoolhub.sync_operations',
            log_tbl: 'schoolhub.sync_change_log',
            state_tbl: 'schoolhub.sync_publish_state',
            reg_tbl: 'schoolhub.sync_event_registry',
            audit_tbl: 'schoolhub.group_lifecycle_audit_logs',
            has_publish_seq: true,
          },
        ];
      }

      // 2. Watermark lookup from sync_publish_state
      if (normalized.includes('FROM schoolhub.sync_publish_state')) {
        const streamKey = String(values[0] ?? '');
        if (db.publishState.stream_key === streamKey) {
          return [
            {
              last_seq: db.publishState.last_seq,
              min_retained_seq: db.publishState.min_retained_seq,
            },
          ];
        }
        return [];
      }

      // 3. Sync change log pull query — evaluate emitted SQL constraints faithfully
      if (normalized.includes('FROM schoolhub.sync_change_log c')) {
        const entityTypeParam = String(values[0] ?? '');
        const cursorSeqBigInt = BigInt(String(values[1] ?? '0'));
        const limitParam = Number(values[values.length - 1] ?? 51);

        // Extract EXISTS block if present in the emitted SQL
        const existsIdx = normalized.indexOf('AND EXISTS (');
        const existsSql = existsIdx >= 0 ? normalized.slice(existsIdx) : null;
        const requireEntityIdNotNull = normalized.includes('c.entity_id IS NOT NULL');
        const requirePayloadIdMatch = normalized.includes(
          "(NOT (c.payload ? 'id') OR c.payload->>'id' = c.entity_id::text)",
        );

        const evaluateExistsForRow = (rowEntityId: string | null): boolean => {
          if (!existsSql) {
            // If SQL omitted EXISTS altogether, allow row through so test catches leak!
            return true;
          }
          const userIdParam = String(values[2] ?? '');

          if (existsSql.includes("r.name = 'admin'")) {
            const checkActive = existsSql.includes('u.is_active = TRUE');
            return db.users.some((u) => {
              if (u.id !== userIdParam) return false;
              if (checkActive && !u.is_active) return false;
              const role = db.roles.find((r) => r.id === u.role_id);
              return role?.name === 'admin';
            });
          }

          if (existsSql.includes('FROM schoolhub.teachers t')) {
            const checkActive = existsSql.includes('u.is_active = TRUE');
            const checkRole = existsSql.includes("r.name = 'teacher'");
            const checkCurrentYear = existsSql.includes('ay.is_current = TRUE');
            const checkGroupMatch = existsSql.includes('te.group_id = c.entity_id');
            const checkYearScope =
              existsSql.includes('g.academic_year_id = ay.id') &&
              existsSql.includes('g.academic_year_id IS NULL AND g.academic_year = ay.name');

            return db.teachers.some((t) => {
              if (t.user_id !== userIdParam) return false;
              const u = db.users.find((usr) => usr.id === t.user_id);
              if (!u) return false;
              if (checkActive && !u.is_active) return false;
              const role = db.roles.find((r) => r.id === u.role_id);
              if (checkRole && role?.name !== 'teacher') return false;

              return db.timetable_entries.some((te) => {
                if (te.teacher_id !== t.id) return false;
                if (checkGroupMatch && te.group_id !== rowEntityId) return false;
                const g = db.groups.find((grp) => grp.id === te.group_id);
                if (!g) return false;
                const matchingYears = checkCurrentYear
                  ? db.academic_years.filter((ay) => ay.is_current)
                  : db.academic_years;
                return matchingYears.some((ay) => {
                  if (!checkYearScope) return true;
                  return (
                    g.academic_year_id === ay.id ||
                    (g.academic_year_id === null && g.academic_year === ay.name)
                  );
                });
              });
            });
          }

          if (existsSql.includes('FROM schoolhub.students s')) {
            const checkActive = existsSql.includes('u.is_active = TRUE');
            const checkRole = existsSql.includes("r.name = 'student'");
            const checkGroupMatch = existsSql.includes('s.group_id = c.entity_id');

            return db.students.some((s) => {
              if (s.user_id !== userIdParam) return false;
              const u = db.users.find((usr) => usr.id === s.user_id);
              if (!u) return false;
              if (checkActive && !u.is_active) return false;
              const role = db.roles.find((r) => r.id === u.role_id);
              if (checkRole && role?.name !== 'student') return false;
              const g = db.groups.find((grp) => grp.id === s.group_id);
              if (!g) return false;
              return !checkGroupMatch || s.group_id === rowEntityId;
            });
          }

          if (existsSql.includes('FROM schoolhub.parent_students ps')) {
            const checkParentActive = existsSql.includes('pu.is_active = TRUE');
            const checkParentRole = existsSql.includes("pr.name = 'parent'");
            const checkStudentActive = existsSql.includes('su.is_active = TRUE');
            const checkGroupMatch = existsSql.includes('s.group_id = c.entity_id');

            return db.parent_students.some((ps) => {
              if (ps.parent_user_id !== userIdParam) return false;
              const pu = db.users.find((usr) => usr.id === ps.parent_user_id);
              if (!pu) return false;
              if (checkParentActive && !pu.is_active) return false;
              const pr = db.roles.find((r) => r.id === pu.role_id);
              if (checkParentRole && pr?.name !== 'parent') return false;

              const s = db.students.find((st) => st.id === ps.student_id);
              if (!s) return false;
              const su = db.users.find((usr) => usr.id === s.user_id);
              if (!su) return false;
              if (checkStudentActive && !su.is_active) return false;
              const g = db.groups.find((grp) => grp.id === s.group_id);
              if (!g) return false;
              return !checkGroupMatch || s.group_id === rowEntityId;
            });
          }

          throw new Error(`Unrecognized EXISTS clause in SQL: ${existsSql}`);
        };

        const filtered = db.sync_change_log
          .filter((c) => {
            if (c.entity_type !== entityTypeParam) return false;
            if (BigInt(c.publish_seq) <= cursorSeqBigInt) return false;
            if (requireEntityIdNotNull && c.entity_id === null) return false;
            if (requirePayloadIdMatch && 'id' in c.payload && c.payload.id !== c.entity_id) {
              return false;
            }
            return evaluateExistsForRow(c.entity_id);
          })
          .sort((a, b) => {
            const diff = BigInt(a.publish_seq) - BigInt(b.publish_seq);
            return diff < 0n ? -1 : diff > 0n ? 1 : 0;
          })
          .slice(0, limitParam);

        return filtered.map((c) => ({
          event_id: c.event_id,
          publish_seq: c.publish_seq,
          entity_type: c.entity_type,
          entity_id: c.entity_id ?? '',
          event_type: c.event_type,
          envelope_version: c.envelope_version,
          event_schema_version: c.event_schema_version,
          ignorable: c.ignorable,
          entity_version: c.entity_version,
          actor_user_id: c.actor_user_id,
          correlation_id: c.correlation_id,
          occurred_at: c.occurred_at,
          payload: c.payload,
        }));
      }

      throw new Error(`Unexpected SQL executed in test: ${normalized}`);
    });
  };

  return sqlFn as unknown as RawSyncSqlClient;
}

const IDS = {
  roleAdmin: '00000000-0000-4000-8000-000000000001',
  roleTeacher: '00000000-0000-4000-8000-000000000002',
  roleStudent: '00000000-0000-4000-8000-000000000003',
  roleParent: '00000000-0000-4000-8000-000000000004',

  userAdmin: '10000000-0000-4000-8000-000000000001',
  userTeacher1: '10000000-0000-4000-8000-000000000002',
  userTeacherUnassigned: '10000000-0000-4000-8000-000000000003',
  userStudentA: '10000000-0000-4000-8000-000000000004',
  userStudentNoGroup: '10000000-0000-4000-8000-000000000005',
  userStudentInactive: '10000000-0000-4000-8000-000000000006',
  userParent1: '10000000-0000-4000-8000-000000000007',
  userParentUnlinked: '10000000-0000-4000-8000-000000000008',
  userParentInactiveChild: '10000000-0000-4000-8000-000000000009',

  yearCurrent: '20000000-0000-4000-8000-000000000001',
  yearOld: '20000000-0000-4000-8000-000000000002',

  groupA: '30000000-0000-4000-8000-000000000001',
  groupB: '30000000-0000-4000-8000-000000000002',
  groupOldYear: '30000000-0000-4000-8000-000000000003',
  groupInactiveChild: '30000000-0000-4000-8000-000000000004',

  teacher1: '40000000-0000-4000-8000-000000000001',
  teacherUnassigned: '40000000-0000-4000-8000-000000000002',

  studentA: '50000000-0000-4000-8000-000000000001',
  studentNoGroup: '50000000-0000-4000-8000-000000000002',
  studentInactive: '50000000-0000-4000-8000-000000000003',
};

function makeAuthUser(id: string, role: UserRole, isActive = true): AuthUser {
  return {
    id,
    username: `user_${role}`,
    email: `${role}@test.local`,
    fullName: `Test ${role}`,
    role,
    preferredLang: 'en',
    isActive,
    createdAt: '2026-12-01T00:00:00.000Z',
  };
}

function createFixtureDb(): InMemorySyncDb {
  const now = new Date('2026-12-18T00:00:00.000Z');
  return {
    schemaMigrated: true,
    publishState: {
      stream_key: 'schoolhub_groups',
      last_seq: '9007199254740997',
      min_retained_seq: '0',
    },
    roles: [
      { id: IDS.roleAdmin, name: 'admin' },
      { id: IDS.roleTeacher, name: 'teacher' },
      { id: IDS.roleStudent, name: 'student' },
      { id: IDS.roleParent, name: 'parent' },
    ],
    users: [
      { id: IDS.userAdmin, role_id: IDS.roleAdmin, is_active: true },
      { id: IDS.userTeacher1, role_id: IDS.roleTeacher, is_active: true },
      { id: IDS.userTeacherUnassigned, role_id: IDS.roleTeacher, is_active: true },
      { id: IDS.userStudentA, role_id: IDS.roleStudent, is_active: true },
      { id: IDS.userStudentNoGroup, role_id: IDS.roleStudent, is_active: true },
      { id: IDS.userStudentInactive, role_id: IDS.roleStudent, is_active: false },
      { id: IDS.userParent1, role_id: IDS.roleParent, is_active: true },
      { id: IDS.userParentUnlinked, role_id: IDS.roleParent, is_active: true },
      { id: IDS.userParentInactiveChild, role_id: IDS.roleParent, is_active: true },
    ],
    academic_years: [
      { id: IDS.yearCurrent, name: '2026-2027', is_current: true },
      { id: IDS.yearOld, name: '2025-2026', is_current: false },
    ],
    groups: [
      {
        id: IDS.groupA,
        name: 'Grade 10 - A',
        grade_level: '10',
        academic_year_id: IDS.yearCurrent,
        academic_year: '2026-2027',
        deleted_at: null,
      },
      {
        id: IDS.groupB,
        name: 'Grade 11 - B',
        grade_level: '11',
        academic_year_id: IDS.yearCurrent,
        academic_year: '2026-2027',
        deleted_at: null,
      },
      {
        id: IDS.groupOldYear,
        name: 'Old Year Group',
        grade_level: '9',
        academic_year_id: IDS.yearOld,
        academic_year: '2025-2026',
        deleted_at: null,
      },
      {
        id: IDS.groupInactiveChild,
        name: 'Grade 8 - C',
        grade_level: '8',
        academic_year_id: IDS.yearCurrent,
        academic_year: '2026-2027',
        deleted_at: null,
      },
    ],
    teachers: [
      { id: IDS.teacher1, user_id: IDS.userTeacher1 },
      { id: IDS.teacherUnassigned, user_id: IDS.userTeacherUnassigned },
    ],
    students: [
      { id: IDS.studentA, user_id: IDS.userStudentA, group_id: IDS.groupA },
      { id: IDS.studentNoGroup, user_id: IDS.userStudentNoGroup, group_id: null },
      { id: IDS.studentInactive, user_id: IDS.userStudentInactive, group_id: IDS.groupInactiveChild },
    ],
    parent_students: [
      { id: '60000000-0000-4000-8000-000000000001', parent_user_id: IDS.userParent1, student_id: IDS.studentA },
      {
        id: '60000000-0000-4000-8000-000000000002',
        parent_user_id: IDS.userParentInactiveChild,
        student_id: IDS.studentInactive,
      },
    ],
    timetable_entries: [
      // Teacher1 is assigned to GroupA (current year) AND GroupOldYear (non-current year)
      { id: '70000000-0000-4000-8000-000000000001', group_id: IDS.groupA, teacher_id: IDS.teacher1 },
      { id: '70000000-0000-4000-8000-000000000002', group_id: IDS.groupOldYear, teacher_id: IDS.teacher1 },
    ],
    sync_change_log: [
      {
        event_id: '80000000-0000-4000-8000-000000000001',
        publish_seq: '9007199254740993',
        entity_type: 'group',
        entity_id: IDS.groupA,
        event_type: 'GROUP_CREATED',
        envelope_version: 1,
        event_schema_version: 1,
        ignorable: false,
        entity_version: 1,
        actor_user_id: IDS.userAdmin,
        correlation_id: 'op-1',
        occurred_at: now,
        payload: { id: IDS.groupA, name: 'Grade 10 - A', version: 1, updated_at: now.toISOString(), deleted_at: null },
      },
      {
        event_id: '80000000-0000-4000-8000-000000000002',
        publish_seq: '9007199254740994',
        entity_type: 'group',
        entity_id: IDS.groupB,
        event_type: 'GROUP_CREATED',
        envelope_version: 1,
        event_schema_version: 1,
        ignorable: false,
        entity_version: 1,
        actor_user_id: IDS.userAdmin,
        correlation_id: 'op-2',
        occurred_at: now,
        payload: { id: IDS.groupB, name: 'Grade 11 - B', version: 1, updated_at: now.toISOString(), deleted_at: null },
      },
      {
        event_id: '80000000-0000-4000-8000-000000000003',
        publish_seq: '9007199254740995',
        entity_type: 'group',
        entity_id: IDS.groupOldYear,
        event_type: 'GROUP_UPDATED',
        envelope_version: 1,
        event_schema_version: 1,
        ignorable: false,
        entity_version: 2,
        actor_user_id: IDS.userAdmin,
        correlation_id: 'op-3',
        occurred_at: now,
        payload: { id: IDS.groupOldYear, name: 'Old Year Group', version: 2, updated_at: now.toISOString(), deleted_at: null },
      },
      {
        event_id: '80000000-0000-4000-8000-000000000004',
        publish_seq: '9007199254740996',
        entity_type: 'group',
        entity_id: IDS.groupInactiveChild,
        event_type: 'GROUP_CREATED',
        envelope_version: 1,
        event_schema_version: 1,
        ignorable: false,
        entity_version: 1,
        actor_user_id: IDS.userAdmin,
        correlation_id: 'op-4',
        occurred_at: now,
        payload: { id: IDS.groupInactiveChild, name: 'Grade 8 - C', version: 1, updated_at: now.toISOString(), deleted_at: null },
      },
      {
        event_id: '80000000-0000-4000-8000-000000000005',
        publish_seq: '9007199254740997',
        entity_type: 'group',
        entity_id: IDS.groupA,
        event_type: 'GROUP_UPDATED',
        envelope_version: 1,
        event_schema_version: 1,
        ignorable: false,
        entity_version: 2,
        actor_user_id: IDS.userAdmin,
        correlation_id: 'op-5',
        occurred_at: now,
        payload: { id: IDS.groupA, name: 'Grade 10 - A (Updated)', version: 2, updated_at: now.toISOString(), deleted_at: null },
      },
    ],
  };
}

async function withTestServer(
  db: InMemorySyncDb,
  capturedQueries: CapturedSqlQuery[],
  getHeaderUser: (req: express.Request) => AuthUser | undefined,
  fn: (baseUrl: string) => Promise<void>,
) {
  const sqlClient = createSqlEvaluatingClient(db, capturedQueries);
  const router = createSyncRouter({
    authMiddleware: (req, res, next) => {
      const user = getHeaderUser(req);
      if (!user) {
        res.status(401).json({ error: 'Authentication required' });
        return;
      }
      req.authUser = user;
      next();
    },
    executePull: (authUser, entityType, cursor, limit) =>
      defaultExecutePull(authUser, entityType, cursor, limit, sqlClient),
    executePush: async (_user, input) => {
      if (input.operationId === 'replay-op') {
        return { replayed: true, httpStatus: 200, body: { status: 'ok', eventType: 'GROUP_UPDATED' } };
      }
      if (input.operationId === 'conflict-op') {
        throw new IdempotencyConflictError();
      }
      return { replayed: false, httpStatus: 201, body: { status: 'ok', eventType: 'GROUP_CREATED' } };
    },
  });

  const app = express();
  app.use(express.json());
  app.use('/api/sync', router);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

let passed = 0;
let failed = 0;

async function runTest(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error('       ', err instanceof Error ? err.stack ?? err.message : err);
  }
}

console.log('Running R4-1A Secure Sync Pull Authorization Tests (DB-free SQL constraint verification)...\n');

await runTest('Baseline flags unchanged: RBAC_MODE=legacy and VITE_ENABLE_SYNC_ENGINE=false', () => {
  assert.equal(env.rbacMode, 'legacy');
  assert.equal(isSyncEngineEnabled(), false);
});

await runTest('Admin receives all group events with SQL-level admin verification and BigInt publish_seq order', async () => {
  const db = createFixtureDb();
  const captured: CapturedSqlQuery[] = [];
  const sql = createSqlEvaluatingClient(db, captured);

  const outcome = await defaultExecutePull(
    makeAuthUser(IDS.userAdmin, 'admin'),
    'group',
    'seq:9007199254740992',
    50,
    sql,
  );

  assert.equal(outcome.items.length, 5);
  assert.deepEqual(
    outcome.items.map((i) => i.publish_seq),
    [
      '9007199254740993',
      '9007199254740994',
      '9007199254740995',
      '9007199254740996',
      '9007199254740997',
    ],
  );
  assert.equal(outcome.nextCursor, 'seq:9007199254740997');
  assert.equal(outcome.pageEndSeq, '9007199254740997');

  const logQuery = captured.find((q) => q.sqlText.includes('FROM schoolhub.sync_change_log c'));
  assert(logQuery, 'Must execute query against sync_change_log');
  assert(logQuery.sqlText.includes("r.name = 'admin'"));
  assert(logQuery.sqlText.includes('u.is_active = TRUE'));
  assert(logQuery.sqlText.includes('ORDER BY c.publish_seq ASC'));
  assert.equal(logQuery.params[2], IDS.userAdmin);
});

await runTest('Teacher sees ONLY assigned current-year groups via SQL EXISTS (OD-08); other/old-year groups excluded in SQL', async () => {
  const db = createFixtureDb();
  const captured: CapturedSqlQuery[] = [];
  const sql = createSqlEvaluatingClient(db, captured);

  const outcome = await defaultExecutePull(
    makeAuthUser(IDS.userTeacher1, 'teacher'),
    'group',
    'seq:9007199254740992',
    50,
    sql,
  );

  assert.equal(outcome.items.length, 2);
  assert.deepEqual(
    outcome.items.map((i) => i.entity_id),
    [IDS.groupA, IDS.groupA],
  );
  assert.deepEqual(
    outcome.items.map((i) => i.publish_seq),
    ['9007199254740993', '9007199254740997'],
  );

  const logQueries = captured.filter((q) => q.sqlText.includes('FROM schoolhub.sync_change_log c'));
  assert.equal(logQueries.length, 1, 'Must execute single scoped SQL query (no N+1)');
  const q = logQueries[0]!;
  assert(q.sqlText.includes('FROM schoolhub.teachers t'));
  assert(q.sqlText.includes('INNER JOIN schoolhub.timetable_entries te'));
  assert(q.sqlText.includes('INNER JOIN schoolhub.academic_years ay ON ay.is_current = TRUE'));
  assert(q.sqlText.includes('te.group_id = c.entity_id'));
  assert(q.sqlText.includes('u.is_active = TRUE'));
  assert(q.sqlText.includes("r.name = 'teacher'"));
  assert(!q.sqlText.includes('lessons'), 'Teacher scope must never consult lessons (OD-08)');
});

await runTest('Student sees ONLY own group via SQL EXISTS; other groups excluded in SQL', async () => {
  const db = createFixtureDb();
  const captured: CapturedSqlQuery[] = [];
  const sql = createSqlEvaluatingClient(db, captured);

  const outcome = await defaultExecutePull(
    makeAuthUser(IDS.userStudentA, 'student'),
    'group',
    null,
    50,
    sql,
  );

  assert.equal(outcome.items.length, 2);
  assert(outcome.items.every((i) => i.entity_id === IDS.groupA));

  const q = captured.find((c) => c.sqlText.includes('FROM schoolhub.sync_change_log c'))!;
  assert(q.sqlText.includes('FROM schoolhub.students s'));
  assert(q.sqlText.includes('s.group_id = c.entity_id'));
  assert(q.sqlText.includes('u.is_active = TRUE'));
  assert(q.sqlText.includes("r.name = 'student'"));
});

await runTest('Parent sees ONLY linked active child groups; unlinked, revoked link, and inactive child blocked in SQL', async () => {
  const db = createFixtureDb();
  const captured: CapturedSqlQuery[] = [];
  const sql = createSqlEvaluatingClient(db, captured);

  // 1. Active parent linked to StudentA -> receives ONLY GroupA
  const linkedRes = await defaultExecutePull(
    makeAuthUser(IDS.userParent1, 'parent'),
    'group',
    null,
    50,
    sql,
  );
  assert.equal(linkedRes.items.length, 2);
  assert(linkedRes.items.every((i) => i.entity_id === IDS.groupA));

  const q = captured.find((c) => c.sqlText.includes('FROM schoolhub.sync_change_log c'))!;
  assert(q.sqlText.includes('FROM schoolhub.parent_students ps'));
  assert(q.sqlText.includes('pu.is_active = TRUE'));
  assert(q.sqlText.includes("pr.name = 'parent'"));
  assert(q.sqlText.includes('su.is_active = TRUE'));
  assert(q.sqlText.includes('s.group_id = c.entity_id'));

  // 2. Revoking/deleting the parent_students link row removes all access immediately
  db.parent_students = db.parent_students.filter((ps) => ps.parent_user_id !== IDS.userParent1);
  const revokedRes = await defaultExecutePull(
    makeAuthUser(IDS.userParent1, 'parent'),
    'group',
    null,
    50,
    sql,
  );
  assert.equal(revokedRes.items.length, 0);

  // 3. Parent linked to an inactive student account receives 0 events
  const inactiveChildRes = await defaultExecutePull(
    makeAuthUser(IDS.userParentInactiveChild, 'parent'),
    'group',
    null,
    50,
    sql,
  );
  assert.equal(inactiveChildRes.items.length, 0);

  // 4. Verify parent_students schema columns: no unverified status column exists (pending/rejected workflows absent)
  const cols = Object.keys(getTableColumns(parentStudents));
  assert.equal(cols.includes('status'), false);
});

await runTest('Users without assigned groups or linked children receive 0 events safely', async () => {
  const db = createFixtureDb();
  const captured: CapturedSqlQuery[] = [];
  const sql = createSqlEvaluatingClient(db, captured);

  const teacherRes = await defaultExecutePull(
    makeAuthUser(IDS.userTeacherUnassigned, 'teacher'),
    'group',
    null,
    50,
    sql,
  );
  assert.equal(teacherRes.items.length, 0);

  const studentRes = await defaultExecutePull(
    makeAuthUser(IDS.userStudentNoGroup, 'student'),
    'group',
    null,
    50,
    sql,
  );
  assert.equal(studentRes.items.length, 0);

  const parentRes = await defaultExecutePull(
    makeAuthUser(IDS.userParentUnlinked, 'parent'),
    'group',
    null,
    50,
    sql,
  );
  assert.equal(parentRes.items.length, 0);
});

await runTest('Fail-closed on unauthenticated, unknown role, inactive user, invalid UUID, and mismatched event payload', async () => {
  const db = createFixtureDb();
  const captured: CapturedSqlQuery[] = [];
  const sql = createSqlEvaluatingClient(db, captured);

  // Missing authUser -> 401
  await assert.rejects(
    () => defaultExecutePull(undefined as unknown as AuthUser, 'group', null, 50, sql),
    (err: unknown) => (err as { statusCode?: number }).statusCode === 401,
  );

  // Unknown role -> 403 and zero SQL queries
  await assert.rejects(
    () =>
      defaultExecutePull(
        makeAuthUser(IDS.userAdmin, 'superadmin' as UserRole),
        'group',
        null,
        50,
        sql,
      ),
    (err: unknown) => (err as { statusCode?: number }).statusCode === 403,
  );

  // Inactive user -> 403 and zero SQL queries
  await assert.rejects(
    () => defaultExecutePull(makeAuthUser(IDS.userAdmin, 'admin', false), 'group', null, 50, sql),
    (err: unknown) => (err as { statusCode?: number }).statusCode === 403,
  );

  // Invalid UUID -> 403 and zero SQL queries
  await assert.rejects(
    () => defaultExecutePull(makeAuthUser('not-a-uuid', 'admin'), 'group', null, 50, sql),
    (err: unknown) => (err as { statusCode?: number }).statusCode === 403,
  );

  assert.equal(captured.length, 0, 'Invalid auth/role must fail closed before querying DB');

  // Event with missing entity_id or mismatched payload.id must be rejected by SQL for non-admin
  db.sync_change_log.push(
    {
      event_id: '80000000-0000-4000-8000-000000000098',
      publish_seq: '9007199254740998',
      entity_type: 'group',
      entity_id: null,
      event_type: 'GROUP_UPDATED',
      envelope_version: 1,
      event_schema_version: 1,
      ignorable: false,
      entity_version: 3,
      actor_user_id: IDS.userAdmin,
      correlation_id: 'op-bad-1',
      occurred_at: new Date(),
      payload: { id: IDS.groupA },
    },
    {
      event_id: '80000000-0000-4000-8000-000000000099',
      publish_seq: '9007199254740999',
      entity_type: 'group',
      entity_id: IDS.groupA,
      event_type: 'GROUP_UPDATED',
      envelope_version: 1,
      event_schema_version: 1,
      ignorable: false,
      entity_version: 3,
      actor_user_id: IDS.userAdmin,
      correlation_id: 'op-bad-2',
      occurred_at: new Date(),
      payload: { id: IDS.groupB },
    },
  );

  const teacherRes = await defaultExecutePull(
    makeAuthUser(IDS.userTeacher1, 'teacher'),
    'group',
    null,
    50,
    sql,
  );
  assert.equal(teacherRes.items.length, 2, 'Malformed events must be filtered out in SQL');
});

await runTest('HTTP integration: spoofed role/groupId/userId from client cannot widen pull scope; pagination & 401/410/503/push intact', async () => {
  const db = createFixtureDb();
  const captured: CapturedSqlQuery[] = [];

  await withTestServer(
    db,
    captured,
    (req) => {
      const mode = req.headers['x-test-user'];
      if (mode === 'teacher1') return makeAuthUser(IDS.userTeacher1, 'teacher');
      if (mode === 'unknown') return makeAuthUser(IDS.userAdmin, 'unknown' as UserRole);
      return undefined;
    },
    async (baseUrl) => {
      // 1. Unauthenticated -> 401
      const unauth = await fetch(`${baseUrl}/api/sync/pull?entityType=group`);
      assert.equal(unauth.status, 401);

      // 2. Unknown role -> 403
      const badRole = await fetch(`${baseUrl}/api/sync/pull?entityType=group`, {
        headers: { 'x-test-user': 'unknown' },
      });
      assert.equal(badRole.status, 403);

      // 3. Spoofed query params & headers on teacher1 cannot escalate to admin or access groupB
      captured.length = 0;
      const spoofedUrl =
        `${baseUrl}/api/sync/pull?entityType=group&limit=1` +
        `&role=admin&groupId=${IDS.groupB}&userId=${IDS.userAdmin}`;
      const page1Res = await fetch(spoofedUrl, {
        headers: {
          'x-test-user': 'teacher1',
          'x-role': 'admin',
          'x-user-id': IDS.userAdmin,
        },
      });
      assert.equal(page1Res.status, 200);
      const page1 = (await page1Res.json()) as SyncPullOutcome;
      assert.equal(page1.items.length, 1);
      assert.equal(page1.items[0]!.entity_id, IDS.groupA);
      assert.equal(page1.items[0]!.publish_seq, '9007199254740993');
      assert.equal(page1.hasMore, true);
      assert.equal(page1.nextCursor, 'seq:9007199254740993');

      // Verify SQL params contain ONLY session teacher ID, never spoofed admin/groupB
      const sqlQuery = captured.find((q) => q.sqlText.includes('FROM schoolhub.sync_change_log c'))!;
      assert.equal(sqlQuery.params[2], IDS.userTeacher1);
      assert.equal(sqlQuery.params.includes(IDS.userAdmin), false);
      assert.equal(sqlQuery.params.includes(IDS.groupB), false);
      assert.equal(sqlQuery.params.includes('admin'), false);

      // 4. Page 2 preserves BigInt cursor and reaches end cleanly
      const page2Res = await fetch(
        `${baseUrl}/api/sync/pull?entityType=group&limit=1&cursor=${encodeURIComponent(page1.nextCursor!)}`,
        { headers: { 'x-test-user': 'teacher1' } },
      );
      assert.equal(page2Res.status, 200);
      const page2 = (await page2Res.json()) as SyncPullOutcome;
      assert.equal(page2.items.length, 1);
      assert.equal(page2.items[0]!.entity_id, IDS.groupA);
      assert.equal(page2.items[0]!.publish_seq, '9007199254740997');
      assert.equal(page2.hasMore, false);

      // 5. 410 CURSOR_EXPIRED preserved
      db.publishState.min_retained_seq = '9007199254740990';
      const expiredRes = await fetch(
        `${baseUrl}/api/sync/pull?entityType=group&cursor=seq:9007199254740980`,
        { headers: { 'x-test-user': 'teacher1' } },
      );
      assert.equal(expiredRes.status, 410);
      const expiredJson = (await expiredRes.json()) as { code: string };
      assert.equal(expiredJson.code, 'CURSOR_EXPIRED');
      db.publishState.min_retained_seq = '0';

      // 6. 503 SYNC_SCHEMA_NOT_MIGRATED preserved
      db.schemaMigrated = false;
      const unmigratedRes = await fetch(`${baseUrl}/api/sync/pull?entityType=group`, {
        headers: { 'x-test-user': 'teacher1' },
      });
      assert.equal(unmigratedRes.status, 503);
      const unmigratedJson = (await unmigratedRes.json()) as { code: string };
      assert.equal(unmigratedJson.code, 'SYNC_SCHEMA_NOT_MIGRATED');
      db.schemaMigrated = true;

      // 7. POST /api/sync/push & idempotency unaffected
      const replayRes = await fetch(`${baseUrl}/api/sync/push`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-user': 'teacher1' },
        body: JSON.stringify({
          operationId: 'replay-op',
          entityType: 'group',
          entityId: IDS.groupA,
          operationType: 'UPDATE',
          payload: { name: 'A' },
        }),
      });
      assert.equal(replayRes.status, 200);
      assert.equal(replayRes.headers.get('x-idempotent-replay'), 'true');

      const conflictRes = await fetch(`${baseUrl}/api/sync/push`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-user': 'teacher1' },
        body: JSON.stringify({
          operationId: 'conflict-op',
          entityType: 'group',
          entityId: IDS.groupA,
          operationType: 'UPDATE',
          payload: { name: 'B' },
        }),
      });
      assert.equal(conflictRes.status, 409);
      assert.equal(((await conflictRes.json()) as { code: string }).code, 'IDEMPOTENCY_CONFLICT');
    },
  );
});

console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
if (failed > 0) {
  process.exit(1);
}
