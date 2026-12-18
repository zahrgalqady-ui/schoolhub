/**
 * SchoolHub / EduPage — R1 Fix groups.deleted_at Runtime Failure Tests
 *
 * Isolated unit & Express HTTP mock harness:
 * - Zero PostgreSQL / Supabase connections
 * - Zero SQL / migration / seed execution
 * - Verifies `GET /api/edupage/live-bar` and `GET /api/edupage/options`
 *   build valid queries without referencing non-existent `groups.deleted_at`
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { asc, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/postgres-js';
import express from 'express';
import type { AppDatabase } from '../server/db.ts';
import { createEdupageRouter } from '../server/routes/edupage.ts';
import {
  academicYears,
  groups,
  parentStudents,
  periods,
  rooms,
  schoolInvoices,
  students,
  subjects,
  teachers,
  timetableEntries,
} from '../server/schema.ts';
import type { AuthUser, UserRole } from '../shared/schemas.ts';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    passed += 1;
    console.log(`[PASS] ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`[FAIL] ${name}`);
    console.error(err);
  }
}

interface RecordedSelectQuery {
  table: unknown;
  selectedFields: Record<string, unknown> | undefined;
  hasWhere: boolean;
  whereSql: string | null;
}

function createMockEdupageDb(options?: {
  groupsCount?: number;
  groupRows?: Array<{ id: string; name: string }>;
}) {
  const dialect = new PgDialect();
  const executedSqlQueries: string[] = [];
  const selectQueries: RecordedSelectQuery[] = [];
  const groupsCount = options?.groupsCount ?? 3;
  const mockGroupRows = options?.groupRows ?? [
    { id: 'grp-1', name: 'Grade 10 - Section A' },
    { id: 'grp-2', name: 'Grade 10 - Section B' },
    { id: 'grp-3', name: 'Grade 11 - Section A' },
  ];

  const db = {
    execute: async (query: SQL<unknown>) => {
      const compiled = dialect.sqlToQuery(query);
      executedSqlQueries.push(compiled.sql);
      return [
        {
          groups_count: groupsCount,
          subjects_count: 8,
          students_count: 15,
          periods_count: 6,
        },
      ];
    },
    select: (fields?: Record<string, unknown>) => ({
      from: (table: unknown) => {
        const record: RecordedSelectQuery = {
          table,
          selectedFields: fields,
          hasWhere: false,
          whereSql: null,
        };
        selectQueries.push(record);

        const resolveRows = () => {
          if (table === academicYears) {
            return [
              { id: 'ay-1', name: '2026-2027', isCurrent: true },
            ];
          }
          if (table === periods) {
            return [
              {
                id: 'per-1',
                orderIndex: 1,
                label: 'Period 1',
                labelAr: 'الحصة 1',
                startTime: '08:00',
                endTime: '08:45',
                isBreak: false,
              },
            ];
          }
          if (table === timetableEntries) {
            return [
              {
                id: 'tt-1',
                periodId: 'per-1',
                subjectName: 'Mathematics',
                subjectNameAr: 'الرياضيات',
                subjectColor: '#2563EB',
                groupName: 'Grade 10 - Section A',
                teacherName: 'Layla Hassan',
                roomName: 'Room 101',
              },
            ];
          }
          if (table === schoolInvoices) {
            return [
              {
                id: 'inv-1',
                invoiceNumber: '04-26-007191',
                title: 'Term 2 Tuition Fees',
                titleAr: 'رسوم الفصل الثاني',
                amountCents: 345000,
                currency: 'AED',
              },
            ];
          }
          if (table === students) {
            if (fields && 'studentCode' in fields) {
              return [
                {
                  id: 'stu-1',
                  studentCode: 'STU-1001',
                  fullName: 'Youssef Kareem',
                },
              ];
            }
            return [{ id: 'stu-1', groupId: 'grp-1' }];
          }
          if (table === parentStudents) {
            return [{ id: 'stu-1', groupId: 'grp-1' }];
          }
          if (table === teachers) {
            return [
              {
                id: 'tch-1',
                fullName: 'Layla Hassan',
                specialization: 'Mathematics',
              },
            ];
          }
          if (table === subjects) {
            return [{ id: 'sub-1', name: 'Mathematics', nameAr: 'الرياضيات' }];
          }
          if (table === groups) {
            return mockGroupRows;
          }
          if (table === rooms) {
            return [{ id: 'room-1', name: 'Room 101' }];
          }
          return [];
        };

        const builder: Record<string, unknown> = {
          innerJoin: () => builder,
          leftJoin: () => builder,
          where: (condition?: SQL<unknown>) => {
            record.hasWhere = Boolean(condition);
            if (condition) {
              try {
                record.whereSql = dialect.sqlToQuery(condition).sql;
              } catch {
                record.whereSql = String(condition);
              }
            }
            return builder;
          },
          orderBy: () => builder,
          limit: async () => resolveRows(),
          then: (resolve: (rows: unknown[]) => unknown) =>
            Promise.resolve(resolveRows()).then(resolve),
        };

        return builder;
      },
    }),
  };

  return {
    db: db as unknown as AppDatabase,
    executedSqlQueries,
    selectQueries,
  };
}

function makeAuthUser(role: UserRole): AuthUser {
  return {
    id: `user-${role}-1`,
    username: `${role}.user`,
    email: `${role}@schoolhub.local`,
    fullName: `${role} User`,
    role,
    preferredLang: 'ar',
    isActive: true,
    createdAt: new Date('2026-09-01T00:00:00Z').toISOString(),
  };
}

async function withTestServer(
  mockDb: AppDatabase,
  getRoleHeader: () => UserRole | null,
  fn: (baseUrl: string, setRole: (role: UserRole | null) => void) => Promise<void>,
): Promise<void> {
  let activeRole: UserRole | null = getRoleHeader();
  const app = express();
  app.use((req, _res, next) => {
    if (activeRole) {
      req.authUser = makeAuthUser(activeRole);
    }
    next();
  });
  app.use('/api/edupage', createEdupageRouter(() => mockDb));

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    server.close();
    throw new Error('Failed to bind ephemeral port');
  }
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl, (role) => {
      activeRole = role;
    });
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
}

async function main(): Promise<void> {
  await test('R1-1: server/routes/edupage.ts has zero references to groups.deleted_at or deletedAt', () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), 'server/routes/edupage.ts'),
      'utf8',
    );
    assert.equal(
      /deleted_at|deletedAt/.test(src),
      false,
      'server/routes/edupage.ts must not reference deleted_at or deletedAt',
    );
    assert.equal(
      /groups\.version/.test(src),
      false,
      'server/routes/edupage.ts must not assume unapplied groups.version column',
    );
  });

  await test('R1-2: Drizzle SQL compilation for EduPage /options groups query omits deleted_at and version', () => {
    const mockDrizzle = drizzle.mock();
    const compiled = mockDrizzle
      .select({
        id: groups.id,
        name: groups.name,
      })
      .from(groups)
      .orderBy(asc(groups.name))
      .limit(100)
      .toSQL();

    assert.match(compiled.sql, /from "schoolhub"\."groups"/i);
    assert.match(compiled.sql, /select "id", "name"/i);
    assert.equal(
      /deleted_at|version/i.test(compiled.sql),
      false,
      `Compiled /options groups SQL must not reference deleted_at or version: ${compiled.sql}`,
    );
    assert.deepEqual(compiled.params, [100]);
  });

  await test('R1-3: GET /api/edupage/live-bar executes without groups.deleted_at and preserves role behavior', async () => {
    const mock = createMockEdupageDb({ groupsCount: 3 });

    await withTestServer(mock.db, () => 'admin', async (baseUrl, setRole) => {
      // Unauthenticated request remains 401
      setRole(null);
      const unauthRes = await fetch(`${baseUrl}/api/edupage/live-bar`);
      assert.equal(unauthRes.status, 401);

      // Admin request succeeds and returns expected setupStatus + alerts
      setRole('admin');
      const adminRes = await fetch(`${baseUrl}/api/edupage/live-bar`);
      assert.equal(adminRes.status, 200);
      const adminBody = (await adminRes.json()) as {
        academicYearName: string | null;
        setupStatus: { groupsCount: number; needsSetup: boolean };
        unpaidInvoicesCount: number;
      };
      assert.equal(adminBody.academicYearName, '2026-2027');
      assert.equal(adminBody.setupStatus.groupsCount, 3);
      assert.equal(adminBody.setupStatus.needsSetup, false);
      assert.equal(adminBody.unpaidInvoicesCount, 1);

      // Verify raw SQL executed for live-bar counts queries schoolhub.groups WITHOUT deleted_at
      assert.equal(mock.executedSqlQueries.length, 1);
      const countSql = mock.executedSqlQueries[0];
      assert.match(countSql, /FROM\s+schoolhub\.groups/i);
      assert.equal(
        /deleted_at/i.test(countSql),
        false,
        `live-bar count SQL must not reference deleted_at: ${countSql}`,
      );

      // Teacher, Student, Parent remain functional with 200
      for (const role of ['teacher', 'student', 'parent'] as const) {
        setRole(role);
        const roleRes = await fetch(`${baseUrl}/api/edupage/live-bar`);
        assert.equal(roleRes.status, 200);
      }
    });
  });

  await test('R1-4: GET /api/edupage/options builds groups query without deleted_at and preserves admin/teacher authorization', async () => {
    const mock = createMockEdupageDb({
      groupRows: [
        { id: 'grp-1', name: 'Grade 10 - Section A' },
        { id: 'grp-2', name: 'Grade 10 - Section B' },
      ],
    });

    await withTestServer(mock.db, () => 'admin', async (baseUrl, setRole) => {
      // Unauthenticated -> 401
      setRole(null);
      const unauthRes = await fetch(`${baseUrl}/api/edupage/options`);
      assert.equal(unauthRes.status, 401);

      // Student & Parent remain forbidden -> 403
      for (const forbiddenRole of ['student', 'parent'] as const) {
        setRole(forbiddenRole);
        const forbiddenRes = await fetch(`${baseUrl}/api/edupage/options`);
        assert.equal(forbiddenRes.status, 403);
      }

      // Admin & Teacher succeed -> 200
      for (const allowedRole of ['admin', 'teacher'] as const) {
        setRole(allowedRole);
        const okRes = await fetch(`${baseUrl}/api/edupage/options`);
        assert.equal(okRes.status, 200);
        const body = (await okRes.json()) as {
          groups: Array<{ id: string; name: string }>;
          students: unknown[];
          teachers: unknown[];
          subjects: unknown[];
          periods: unknown[];
          rooms: unknown[];
        };
        assert.equal(body.groups.length, 2);
        assert.deepEqual(body.groups[0], { id: 'grp-1', name: 'Grade 10 - Section A' });
        assert.equal(body.students.length, 1);
        assert.equal(body.teachers.length, 1);
        assert.equal(body.subjects.length, 1);
        assert.equal(body.periods.length, 1);
        assert.equal(body.rooms.length, 1);
      }

      // Assert every groups query in /options had zero where(deletedAt) filter and selected only {id, name}
      const groupQueries = mock.selectQueries.filter((q) => q.table === groups);
      assert.equal(groupQueries.length, 2);
      for (const gq of groupQueries) {
        assert.deepEqual(Object.keys(gq.selectedFields ?? {}), ['id', 'name']);
        assert.equal(gq.hasWhere, false, '/options groups query must not apply isNull(groups.deletedAt)');
        assert.equal(gq.whereSql, null);
      }
    });
  });

  await test('R1-5: /live-bar setupStatus marks needsSetup=true when groupsCount is 0', async () => {
    const mock = createMockEdupageDb({ groupsCount: 0 });
    await withTestServer(mock.db, () => 'admin', async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/edupage/live-bar`);
      assert.equal(res.status, 200);
      const body = (await res.json()) as {
        setupStatus: { groupsCount: number; needsSetup: boolean };
      };
      assert.equal(body.setupStatus.groupsCount, 0);
      assert.equal(body.setupStatus.needsSetup, true);
    });
  });

  console.log('------------------------------------------------------------------');
  console.log(`R1 EduPage Groups Tests Summary: ${passed}/${passed + failed} passed, ${failed} failed.`);
  console.log('Database mode: 100% mocked/stubbed (zero PostgreSQL connections or SQL writes).');
  console.log('------------------------------------------------------------------');

  if (failed > 0) {
    process.exitCode = 1;
  }
}

void main();
