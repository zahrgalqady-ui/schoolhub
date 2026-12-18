/**
 * SchoolHub — R3-A + R3-B Group Lifecycle Compatibility Remediation Tests
 *
 * Strictly isolated unit & Express HTTP mock harness:
 * - Zero PostgreSQL / Supabase connections
 * - Zero SQL execution against any live database
 * - Uses Drizzle `PgDialect` / `drizzle.mock()` for SQL compilation checks
 *   and in-memory Express HTTP mocks for end-to-end route & authz verification.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { and, eq, or, sql, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/postgres-js';
import express, { type NextFunction, type Request, type Response } from 'express';
import type { AppDatabase } from '../server/db.ts';
import {
  getAllowedGroupIdsForParent,
  getAssignedGroupIdsForTeacher,
  getGroupIdForStudent,
  resolveTeacherAssignedGroupIds,
} from '../server/lib/scope.ts';
import {
  createGroupsRouter,
  GROUP_LIFECYCLE_SCHEMA_READY,
  isGroupLifecycleSchemaReady,
} from '../server/routes/groups.ts';
import { createAuthRouter } from '../server/routes/auth.ts';
import { createStudentsRouter } from '../server/routes/students.ts';
import { createUsersRouter } from '../server/routes/users.ts';
import {
  groups,
  parentStudents,
  permissionAuditLogs,
  students,
  teachers,
  timetableEntries,
  users,
} from '../server/schema.ts';
import type { AuthUser, UserRole } from '../shared/schemas.ts';

const dialect = new PgDialect();
const mockDrizzle = drizzle.mock();

let passed = 0;
let failed = 0;

async function test(id: string, name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    passed += 1;
    console.info(`[PASS] ${id}: ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`[FAIL] ${id}: ${name}`);
    console.error(error);
  }
}

function buildAuthUser(role: UserRole, id: string): AuthUser {
  return {
    id,
    username: `${role}_user`,
    email: `${role}@schoolhub.local`,
    fullName: `${role.toUpperCase()} User`,
    role,
    preferredLang: 'en',
    isActive: true,
    createdAt: '2026-09-01T00:00:00.000Z',
  };
}

const IDS = {
  adminUser: '10000000-0000-4000-8000-000000000001',
  teacher1User: '10000000-0000-4000-8000-000000000002',
  teacher2User: '10000000-0000-4000-8000-000000000003',
  student1User: '10000000-0000-4000-8000-000000000004',
  student2User: '10000000-0000-4000-8000-000000000005',
  parent1User: '10000000-0000-4000-8000-000000000006',
  parent2User: '10000000-0000-4000-8000-000000000007',
  roleAdmin: '20000000-0000-4000-8000-000000000001',
  roleTeacher: '20000000-0000-4000-8000-000000000002',
  roleStudent: '20000000-0000-4000-8000-000000000003',
  roleParent: '20000000-0000-4000-8000-000000000004',
  yearCurrent: '30000000-0000-4000-8000-000000000001',
  yearOld: '30000000-0000-4000-8000-000000000002',
  groupA: '40000000-0000-4000-8000-000000000001',
  groupB: '40000000-0000-4000-8000-000000000002',
  groupOld: '40000000-0000-4000-8000-000000000003',
  teacher1Rec: '50000000-0000-4000-8000-000000000001',
  teacher2Rec: '50000000-0000-4000-8000-000000000002',
  student1Rec: '60000000-0000-4000-8000-000000000001',
  student2Rec: '60000000-0000-4000-8000-000000000002',
  parentLink1: '70000000-0000-4000-8000-000000000001',
};

interface QueryTrace {
  kind: 'select' | 'insert' | 'update' | 'delete';
  sql: string;
}

function assertNoForbiddenGroupColumns(traces: QueryTrace[], contextLabel: string): void {
  for (const t of traces) {
    assert.equal(
      /\bdeleted_at\b|\bdeletedAt\b/i.test(t.sql),
      false,
      `${contextLabel}: SQL/clause must not reference deleted_at/deletedAt -> ${t.sql}`,
    );
    assert.equal(
      /"groups"\."version"|\bgroups\.version\b/i.test(t.sql),
      false,
      `${contextLabel}: SQL/clause must not reference groups.version -> ${t.sql}`,
    );
  }
}

/**
 * Lightweight SQL-inspecting & query-routing Drizzle mock that checks EVERY
 * generated Drizzle column selection and WHERE/JOIN condition with PgDialect.
 */
function createRecordingMockDb(options?: {
  onSelectCall?: (callIndex: number, fields: Record<string, unknown> | undefined) => void;
  failPostCommitSelect?: () => boolean;
}) {
  const traces: QueryTrace[] = [];
  let selectCallIndex = 0;

  const store = {
    roles: [
      { id: IDS.roleAdmin, name: 'admin' },
      { id: IDS.roleTeacher, name: 'teacher' },
      { id: IDS.roleStudent, name: 'student' },
      { id: IDS.roleParent, name: 'parent' },
    ],
    users: [
      {
        id: IDS.adminUser,
        roleId: IDS.roleAdmin,
        username: 'admin',
        email: 'admin@schoolhub.local',
        fullName: 'Admin User',
        preferredLang: 'en',
        isActive: true,
        createdAt: new Date('2026-09-01T00:00:00Z'),
      },
      {
        id: IDS.teacher1User,
        roleId: IDS.roleTeacher,
        username: 'teacher1',
        email: 'teacher1@schoolhub.local',
        fullName: 'Layla Hassan',
        preferredLang: 'en',
        isActive: true,
        createdAt: new Date('2026-09-01T00:00:00Z'),
      },
      {
        id: IDS.teacher2User,
        roleId: IDS.roleTeacher,
        username: 'teacher2',
        email: 'teacher2@schoolhub.local',
        fullName: 'Omar Mansour',
        preferredLang: 'en',
        isActive: true,
        createdAt: new Date('2026-09-01T00:00:00Z'),
      },
      {
        id: IDS.student1User,
        roleId: IDS.roleStudent,
        username: 'student1',
        email: 'student1@schoolhub.local',
        fullName: 'Amina Hassan',
        preferredLang: 'ar',
        isActive: true,
        createdAt: new Date('2026-09-01T00:00:00Z'),
      },
      {
        id: IDS.student2User,
        roleId: IDS.roleStudent,
        username: 'student2',
        email: 'student2@schoolhub.local',
        fullName: 'Zaid Khalid',
        preferredLang: 'en',
        isActive: true,
        createdAt: new Date('2026-09-01T00:00:00Z'),
      },
      {
        id: IDS.parent1User,
        roleId: IDS.roleParent,
        username: 'parent1',
        email: 'parent1@schoolhub.local',
        fullName: 'Fatimah Al-Ali',
        preferredLang: 'ar',
        isActive: true,
        createdAt: new Date('2026-09-01T00:00:00Z'),
      },
      {
        id: IDS.parent2User,
        roleId: IDS.roleParent,
        username: 'parent2',
        email: 'parent2@schoolhub.local',
        fullName: 'Nadia Saleh',
        preferredLang: 'en',
        isActive: true,
        createdAt: new Date('2026-09-01T00:00:00Z'),
      },
    ],
    teachers: [
      { id: IDS.teacher1Rec, userId: IDS.teacher1User, employeeCode: 'TCH-01', specialization: 'Math', phone: null },
      { id: IDS.teacher2Rec, userId: IDS.teacher2User, employeeCode: 'TCH-02', specialization: 'Science', phone: null },
    ],
    academicYears: [
      { id: IDS.yearCurrent, name: '2026-2027', isCurrent: true },
      { id: IDS.yearOld, name: '2025-2026', isCurrent: false },
    ],
    // Strictly 7 base columns ONLY (zero deletedAt, zero version!)
    groups: [
      {
        id: IDS.groupA,
        name: 'Grade 10 - Section A',
        gradeLevel: 'Grade 10',
        academicYearId: IDS.yearCurrent,
        academicYear: '2026-2027',
        createdAt: new Date('2026-09-01T00:00:00Z'),
        updatedAt: new Date('2026-09-01T00:00:00Z'),
      },
      {
        id: IDS.groupB,
        name: 'Grade 10 - Section B',
        gradeLevel: 'Grade 10',
        academicYearId: IDS.yearCurrent,
        academicYear: '2026-2027',
        createdAt: new Date('2026-09-01T00:00:00Z'),
        updatedAt: new Date('2026-09-01T00:00:00Z'),
      },
      {
        id: IDS.groupOld,
        name: 'Grade 9 - Legacy',
        gradeLevel: 'Grade 9',
        academicYearId: IDS.yearOld,
        academicYear: '2025-2026',
        createdAt: new Date('2025-09-01T00:00:00Z'),
        updatedAt: new Date('2025-09-01T00:00:00Z'),
      },
    ],
    students: [
      {
        id: IDS.student1Rec,
        userId: IDS.student1User,
        groupId: IDS.groupA,
        studentCode: 'STD-101',
        dateOfBirth: '2011-03-14',
        createdAt: new Date('2026-09-01T00:00:00Z'),
      },
      {
        id: IDS.student2Rec,
        userId: IDS.student2User,
        groupId: IDS.groupB,
        studentCode: 'STD-102',
        dateOfBirth: '2011-05-20',
        createdAt: new Date('2026-09-01T00:00:00Z'),
      },
    ],
    timetableEntries: [
      { id: '80000000-0000-4000-8000-000000000001', teacherId: IDS.teacher1Rec, groupId: IDS.groupA },
      { id: '80000000-0000-4000-8000-000000000002', teacherId: IDS.teacher1Rec, groupId: IDS.groupOld },
    ],
    parentStudents: [
      {
        id: IDS.parentLink1,
        parentUserId: IDS.parent1User,
        studentId: IDS.student1Rec,
        relationship: 'parent',
        createdAt: new Date('2026-09-02T00:00:00Z'),
      },
    ],
    permissionAuditLogs: [] as Array<Record<string, unknown>>,
    committedMutations: {
      userUpdates: 0,
      studentUpdates: 0,
      parentChildInserts: 0,
      auditInserts: 0,
    },
  };

  function compileSqlSafe(fragment: SQL<unknown> | undefined): string {
    if (!fragment) return '';
    try {
      return dialect.sqlToQuery(fragment).sql;
    } catch {
      return String(fragment);
    }
  }

  function resolveSelectColumnsSql(fields: Record<string, unknown> | undefined): string {
    if (!fields) return '*';
    const keys: string[] = [];
    for (const [k, v] of Object.entries(fields)) {
      if (v && typeof v === 'object' && 'name' in v && 'table' in v) {
        const col = v as { name: string; table: { [Symbol.toStringTag]?: string } };
        keys.push(`${k}:${col.name}`);
      } else {
        keys.push(k);
      }
    }
    return keys.join(',');
  }

  function makeExecutor(isTx = false) {
    return {
      select: (fields?: Record<string, unknown>) => {
        const selectDistinctFlag = false;
        return buildSelectFrom(fields, selectDistinctFlag);
      },
      selectDistinct: (fields?: Record<string, unknown>) => {
        return buildSelectFrom(fields, true);
      },
      insert: (table: unknown) => ({
        values: (rawValues: unknown) => {
          const rowsToInsert = Array.isArray(rawValues) ? rawValues : [rawValues];
          if (table === parentStudents) {
            const inserted: Array<Record<string, unknown>> = [];
            for (const row of rowsToInsert as Array<{ parentUserId: string; studentId: string; relationship?: string }>) {
              const dup = store.parentStudents.find(
                (p) => p.parentUserId === row.parentUserId && p.studentId === row.studentId,
              );
              if (!dup) {
                const newRow = {
                  id: `70000000-0000-4000-8000-00000000000${store.parentStudents.length + 2}`,
                  parentUserId: row.parentUserId,
                  studentId: row.studentId,
                  relationship: row.relationship ?? 'parent',
                  createdAt: new Date(),
                };
                store.parentStudents.push(newRow);
                store.committedMutations.parentChildInserts += 1;
                inserted.push(newRow);
              }
            }
            traces.push({ kind: 'insert', sql: 'INSERT INTO schoolhub.parent_students' });
            return {
              onConflictDoNothing: () => ({
                returning: async () => inserted.map((r) => ({ id: r.id })),
              }),
              returning: async () => inserted,
            };
          }
          if (table === permissionAuditLogs) {
            for (const r of rowsToInsert) {
              store.permissionAuditLogs.push(r as Record<string, unknown>);
              store.committedMutations.auditInserts += 1;
            }
            traces.push({ kind: 'insert', sql: 'INSERT INTO schoolhub.permission_audit_logs' });
            return Promise.resolve([]);
          }
          traces.push({ kind: 'insert', sql: 'INSERT INTO unknown' });
          return Promise.resolve([]);
        },
      }),
      update: (table: unknown) => ({
        set: (patch: Record<string, unknown>) => ({
          where: (cond: SQL<unknown>) => {
            const condCompiled = compileSqlSafe(cond);
            traces.push({ kind: 'update', sql: `UPDATE ${String(table)} WHERE ${condCompiled}` });
            if (table === users) {
              const { params } = dialect.sqlToQuery(cond);
              const targetId = params[0] as string;
              const u = store.users.find((x) => x.id === targetId);
              if (u) {
                Object.assign(u, patch);
                store.committedMutations.userUpdates += 1;
              }
            } else if (table === students) {
              const { params } = dialect.sqlToQuery(cond);
              const targetId = params[0] as string;
              const s = store.students.find((x) => x.id === targetId);
              if (s) {
                Object.assign(s, patch);
                store.committedMutations.studentUpdates += 1;
              }
            }
            return Promise.resolve([]);
          },
        }),
      }),
      delete: () => ({
        where: async () => [],
      }),
      transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
        // Snapshot for rollback if tx throws before commit
        const usersSnap = store.users.map((u) => ({ ...u }));
        const studentsSnap = store.students.map((s) => ({ ...s }));
        const parentStudentsSnap = store.parentStudents.map((p) => ({ ...p }));
        const auditSnap = [...store.permissionAuditLogs];
        try {
          return await fn(makeExecutor(true));
        } catch (err) {
          store.users = usersSnap;
          store.students = studentsSnap;
          store.parentStudents = parentStudentsSnap;
          store.permissionAuditLogs = auditSnap;
          throw err;
        }
      },
    };

    function buildSelectFrom(fields: Record<string, unknown> | undefined, _distinct: boolean) {
      return {
        from: (table: unknown) => {
          selectCallIndex += 1;
          const callNo = selectCallIndex;
          const joins: Array<{ table: unknown; onSql: string }> = [];
          let whereClause: SQL<unknown> | undefined;
          let limitVal: number | undefined;
          let offsetVal = 0;

          const finish = async (): Promise<unknown[]> => {
            if (options?.onSelectCall) {
              options.onSelectCall(callNo, fields);
            }
            const whereSql = compileSqlSafe(whereClause);
            const whereParams = whereClause ? dialect.sqlToQuery(whereClause).params : [];
            const sqlSummary = [
              `SELECT [${resolveSelectColumnsSql(fields)}]`,
              `FROM ${table === groups ? 'schoolhub.groups' : table === students ? 'schoolhub.students' : table === users ? 'schoolhub.users' : table === teachers ? 'schoolhub.teachers' : table === parentStudents ? 'schoolhub.parent_students' : table === timetableEntries ? 'schoolhub.timetable_entries' : 'other'}`,
              ...joins.map((j) => `JOIN ${j.table === groups ? 'schoolhub.groups' : 'other'} ON ${j.onSql}`),
              whereSql ? `WHERE ${whereSql}` : '',
            ]
              .filter(Boolean)
              .join(' ');
            traces.push({ kind: 'select', sql: sqlSummary });

            if (!isTx && options?.failPostCommitSelect?.()) {
              throw new Error('SIMULATED_POST_COMMIT_READ_FAILURE');
            }

            // Route-specific deterministic resolution for the test fixtures
            if (table === groups) {
              // Subquery-free count or list of groups
              if (fields && 'total' in fields) {
                return [{ total: store.groups.length }];
              }
              if (fields && 'id' in fields && 'name' in fields && Object.keys(fields).length === 2) {
                const targetGroupId = whereParams[0] as string | undefined;
                return store.groups
                  .filter((g) => !targetGroupId || g.id === targetGroupId)
                  .map((g) => ({ id: g.id, name: g.name }));
              }
              // GET /api/groups main query
              let filtered = [...store.groups];
              if (whereSql.includes('"schoolhub"."groups"."id" in')) {
                const allowed = new Set(whereParams as string[]);
                filtered = filtered.filter((g) => allowed.has(g.id));
              } else if (whereSql.includes('"schoolhub"."groups"."id" =')) {
                const targetId = whereParams[0] as string;
                filtered = filtered.filter((g) => g.id === targetId);
              }
              const mapped = filtered.map((g) => ({
                ...g,
                studentCount: store.students.filter((s) => s.groupId === g.id).length,
                totalCount: filtered.length,
              }));
              const sliced = mapped.slice(offsetVal, limitVal !== undefined ? offsetVal + limitVal : undefined);
              return sliced;
            }

            if (table === teachers) {
              // resolveTeacherAssignedGroupIds: returns groupId list for teacher
              if (fields && 'groupId' in fields) {
                const userIdParam = whereParams.find(
                  (p) => p === IDS.teacher1User || p === IDS.teacher2User,
                );
                const teacher = store.teachers.find((t) => t.userId === userIdParam);
                if (!teacher) return [];
                const activeYear = store.academicYears.find((y) => y.isCurrent);
                if (!activeYear) return [];
                return store.timetableEntries
                  .filter((e) => e.teacherId === teacher.id)
                  .filter((e) => {
                    const g = store.groups.find((gr) => gr.id === e.groupId);
                    return g && g.academicYearId === activeYear.id;
                  })
                  .map((e) => ({ groupId: e.groupId }));
              }
              // teacher profile lookup
              const uid = whereParams[0] as string;
              return store.teachers.filter((t) => t.userId === uid);
            }

            if (table === timetableEntries) {
              const teacherIdParam = whereParams[0] as string;
              const yearIdParam = whereParams[1] as string;
              return store.timetableEntries
                .filter((e) => e.teacherId === teacherIdParam)
                .filter((e) => {
                  const g = store.groups.find((gr) => gr.id === e.groupId);
                  return g && g.academicYearId === yearIdParam;
                })
                .map((e) => ({ groupId: e.groupId }));
            }

            if (table === parentStudents) {
              if (fields && 'linkId' in fields && 'studentCode' in fields) {
                const parentId = whereParams[0] as string;
                return store.parentStudents
                  .filter((ps) => ps.parentUserId === parentId)
                  .map((ps) => {
                    const st = store.students.find((s) => s.id === ps.studentId)!;
                    const u = store.users.find((usr) => usr.id === st.userId)!;
                    const g = store.groups.find((grp) => grp.id === st.groupId) ?? null;
                    return {
                      linkId: ps.id,
                      studentId: st.id,
                      userId: st.userId,
                      studentCode: st.studentCode,
                      fullName: u.fullName,
                      username: u.username,
                      email: u.email,
                      groupId: g?.id ?? null,
                      groupName: g?.name ?? null,
                      relationship: ps.relationship,
                      isActive: u.isActive,
                      linkedAt: ps.createdAt,
                    };
                  });
              }
              if (fields && 'linkId' in fields && 'parentUserId' in fields) {
                const studentId = whereParams[0] as string;
                return store.parentStudents
                  .filter((ps) => ps.studentId === studentId)
                  .map((ps) => {
                    const pu = store.users.find((usr) => usr.id === ps.parentUserId)!;
                    return {
                      linkId: ps.id,
                      parentUserId: pu.id,
                      fullName: pu.fullName,
                      username: pu.username,
                      email: pu.email,
                      relationship: ps.relationship,
                      isActive: pu.isActive,
                      linkedAt: ps.createdAt,
                    };
                  });
              }
              if (fields && 'groupId' in fields && Object.keys(fields).length === 1) {
                const parentId = whereParams[0] as string;
                return store.parentStudents
                  .filter((ps) => ps.parentUserId === parentId)
                  .map((ps) => {
                    const st = store.students.find((s) => s.id === ps.studentId);
                    return { groupId: st?.groupId ?? null };
                  });
              }
              // parent linked student lookup in GET /students/:id/parents
              const parentId = whereParams[0] as string;
              const studentId = whereParams[1] as string;
              const link = store.parentStudents.find(
                (ps) => ps.parentUserId === parentId && ps.studentId === studentId,
              );
              if (!link) return [];
              const st = store.students.find((s) => s.id === link.studentId)!;
              const u = store.users.find((usr) => usr.id === st.userId)!;
              const g = store.groups.find((grp) => grp.id === st.groupId) ?? null;
              return [
                {
                  id: st.id,
                  userId: st.userId,
                  studentCode: st.studentCode,
                  fullName: u.fullName,
                  groupId: st.groupId,
                  groupName: g?.name ?? null,
                },
              ];
            }

            if (table === students) {
              if (fields && 'total' in fields) {
                if (whereSql.includes('in')) {
                  const gids = new Set(whereParams as string[]);
                  return [{ total: store.students.filter((s) => s.groupId && gids.has(s.groupId)).length }];
                }
                return [{ total: store.students.length }];
              }
              if (fields && 'groupId' in fields && Object.keys(fields).length === 1) {
                const userIdParam = whereParams[0] as string;
                const st = store.students.find((s) => s.userId === userIdParam);
                return st ? [{ groupId: st.groupId }] : [];
              }
              if (fields && 'id' in fields && 'userId' in fields && Object.keys(fields).length === 2) {
                const ids = new Set(whereParams as string[]);
                return store.students.filter((s) => ids.has(s.id)).map((s) => ({ id: s.id, userId: s.userId }));
              }
              if (fields && 'studentId' in fields) {
                if ('userId' in fields) {
                  // GET /api/users batch student profiles
                  const uids = new Set(whereParams as string[]);
                  return store.students
                    .filter((s) => uids.has(s.userId))
                    .map((s) => ({
                      userId: s.userId,
                      studentId: s.id,
                      studentCode: s.studentCode,
                      dateOfBirth: s.dateOfBirth,
                      groupId: s.groupId,
                      groupName: store.groups.find((g) => g.id === s.groupId)?.name ?? null,
                    }));
                }
                // GET /api/auth/account OR loadUserAccountDetails
                const uid = whereParams[0] as string;
                return store.students
                  .filter((s) => s.userId === uid)
                  .map((s) => ({
                    studentId: s.id,
                    studentCode: s.studentCode,
                    dateOfBirth: s.dateOfBirth,
                    groupId: s.groupId,
                    groupName: store.groups.find((g) => g.id === s.groupId)?.name ?? null,
                  }));
              }
              if (fields && 'userId' in fields && 'studentCode' in fields && 'fullName' in fields && !('email' in fields)) {
                // GET /api/students/:id/parents student meta lookup
                let matches = [...store.students];
                if (whereSql.includes('or')) {
                  // student role self lookup
                  const authUid = whereParams[0] as string;
                  const targetId = whereParams[1] as string;
                  matches = matches.filter(
                    (s) => s.userId === authUid && (s.id === targetId || s.userId === targetId),
                  );
                } else if (whereSql.includes('in')) {
                  // teacher scoped lookup
                  const targetId = whereParams[0] as string;
                  const gids = new Set(whereParams.slice(1) as string[]);
                  matches = matches.filter((s) => s.id === targetId && s.groupId && gids.has(s.groupId));
                } else {
                  const targetId = whereParams[0] as string;
                  matches = matches.filter((s) => s.id === targetId);
                }
                return matches.map((s) => ({
                  id: s.id,
                  userId: s.userId,
                  studentCode: s.studentCode,
                  fullName: store.users.find((u) => u.id === s.userId)!.fullName,
                  groupId: s.groupId,
                  groupName: store.groups.find((g) => g.id === s.groupId)?.name ?? null,
                }));
              }
              // Teacher/Admin students list or GET /groups/:id/students
              let matchedStudents = [...store.students];
              if (whereSql.includes('"schoolhub"."students"."user_id" =')) {
                const uid = whereParams[0] as string;
                matchedStudents = matchedStudents.filter((s) => s.userId === uid);
              } else if (whereSql.includes('"schoolhub"."students"."group_id" in')) {
                const gids = new Set(whereParams as string[]);
                matchedStudents = matchedStudents.filter((s) => s.groupId && gids.has(s.groupId));
              } else if (whereSql.includes('"schoolhub"."students"."group_id" =')) {
                const gid = whereParams[0] as string;
                matchedStudents = matchedStudents.filter((s) => s.groupId === gid);
              }
              return matchedStudents.map((s) => {
                const u = store.users.find((usr) => usr.id === s.userId)!;
                const g = store.groups.find((grp) => grp.id === s.groupId) ?? null;
                return {
                  id: s.id,
                  userId: s.userId,
                  groupId: s.groupId,
                  groupName: g?.name ?? null,
                  studentCode: s.studentCode,
                  dateOfBirth: s.dateOfBirth,
                  fullName: u.fullName,
                  username: u.username,
                  email: u.email,
                  isActive: u.isActive,
                };
              });
            }

            if (table === users) {
              if (fields && 'total' in fields) {
                return [{ total: store.users.length }];
              }
              if (fields && 'roleName' in fields) {
                const targetId = whereParams[0] as string | undefined;
                const filtered = targetId && whereSql.includes('"schoolhub"."users"."id" =')
                  ? store.users.filter((u) => u.id === targetId)
                  : store.users;
                return filtered.map((u) => ({
                  ...u,
                  roleName: store.roles.find((r) => r.id === u.roleId)!.name,
                }));
              }
              // duplicate email check (ne(users.id, id))
              return [];
            }

            return [];
          };

          const builder: Record<string, unknown> = {
            as: () => ({ groupId: students.groupId, studentCount: sql`0` }),
            innerJoin: (jTbl: unknown, onCond: SQL<unknown>) => {
              joins.push({ table: jTbl, onSql: compileSqlSafe(onCond) });
              return builder;
            },
            leftJoin: (jTbl: unknown, onCond: SQL<unknown>) => {
              joins.push({ table: jTbl, onSql: compileSqlSafe(onCond) });
              return builder;
            },
            where: (cond: SQL<unknown> | undefined) => {
              whereClause = cond;
              return builder;
            },
            groupBy: () => builder,
            orderBy: () => builder,
            limit: (n: number) => {
              limitVal = n;
              return builder;
            },
            offset: (n: number) => {
              offsetVal = n;
              return builder;
            },
            then: (resolve: (rows: unknown[]) => unknown, reject?: (err: unknown) => unknown) =>
              finish().then(resolve, reject),
          };

          return builder;
        },
      };
    }
  }

  return {
    db: makeExecutor(false) as unknown as AppDatabase,
    traces,
    store,
  };
}

async function withExpressApp(
  configureRoutes: (app: express.Application, setActor: (user: AuthUser | null) => void) => void,
  runTests: (baseUrl: string, setActor: (user: AuthUser | null) => void) => Promise<void>,
): Promise<void> {
  let currentActor: AuthUser | null = null;
  const app = express();
  app.use(express.json());
  app.use((req: Request, _res: Response, next: NextFunction) => {
    req.authUser = currentActor ?? undefined;
    next();
  });
  configureRoutes(app, (user) => {
    currentActor = user;
  });
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Internal server error' });
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    server.close();
    throw new Error('Failed to bind ephemeral test port');
  }
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await runTests(baseUrl, (user) => {
      currentActor = user;
    });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  }
}

async function main(): Promise<void> {
  // =========================================================================
  // R3-A TESTS
  // =========================================================================

  await test('R3A-1', 'GET /api/groups succeeds across admin, teacher, student, parent without deleted_at or version and preserves role scope', async () => {
    const mock = createRecordingMockDb();
    await withExpressApp(
      (app) => {
        app.use('/api/groups', createGroupsRouter(() => mock.db));
      },
      async (baseUrl, setActor) => {
        // Admin -> all 3 groups
        setActor(buildAuthUser('admin', IDS.adminUser));
        const adminRes = await fetch(`${baseUrl}/api/groups`);
        assert.equal(adminRes.status, 200);
        const adminBody = (await adminRes.json()) as { items: Array<Record<string, unknown>>; total: number };
        assert.equal(adminBody.items.length, 3);
        assert.equal('deletedAt' in adminBody.items[0], false);
        assert.equal('version' in adminBody.items[0], false);

        // Teacher1 -> only current-year assigned group (groupA, NOT groupB or groupOld)
        setActor(buildAuthUser('teacher', IDS.teacher1User));
        const teacherRes = await fetch(`${baseUrl}/api/groups`);
        assert.equal(teacherRes.status, 200);
        const teacherBody = (await teacherRes.json()) as { items: Array<{ id: string }> };
        assert.deepEqual(teacherBody.items.map((g) => g.id), [IDS.groupA]);

        // Student1 -> only own group (groupA)
        setActor(buildAuthUser('student', IDS.student1User));
        const studentRes = await fetch(`${baseUrl}/api/groups`);
        assert.equal(studentRes.status, 200);
        const studentBody = (await studentRes.json()) as { items: Array<{ id: string }> };
        assert.deepEqual(studentBody.items.map((g) => g.id), [IDS.groupA]);

        // Parent1 -> only linked children's group (groupA)
        setActor(buildAuthUser('parent', IDS.parent1User));
        const parentRes = await fetch(`${baseUrl}/api/groups`);
        assert.equal(parentRes.status, 200);
        const parentBody = (await parentRes.json()) as { items: Array<{ id: string }> };
        assert.deepEqual(parentBody.items.map((g) => g.id), [IDS.groupA]);
      },
    );
    assertNoForbiddenGroupColumns(mock.traces, 'R3A-1 GET /api/groups');
  });

  await test('R3A-2', 'GET /api/groups/:id/students works with permission scope & explicit columns without deleted_at or version', async () => {
    const mock = createRecordingMockDb();
    await withExpressApp(
      (app) => {
        app.use('/api/groups', createGroupsRouter(() => mock.db));
      },
      async (baseUrl, setActor) => {
        // Admin allowed on any group
        setActor(buildAuthUser('admin', IDS.adminUser));
        const adminRes = await fetch(`${baseUrl}/api/groups/${IDS.groupA}/students`);
        assert.equal(adminRes.status, 200);
        const adminBody = (await adminRes.json()) as { items: Array<{ id: string; email?: string }> };
        assert.equal(adminBody.items.length, 1);
        assert.equal(typeof adminBody.items[0].email, 'string');

        // Assigned teacher1 allowed on groupA (restricted projection, no email), denied on groupB
        setActor(buildAuthUser('teacher', IDS.teacher1User));
        const tAllowed = await fetch(`${baseUrl}/api/groups/${IDS.groupA}/students`);
        assert.equal(tAllowed.status, 200);
        const tBody = (await tAllowed.json()) as { items: Array<Record<string, unknown>> };
        assert.equal(tBody.items.length, 1);
        assert.equal('email' in tBody.items[0], false);

        const tForbidden = await fetch(`${baseUrl}/api/groups/${IDS.groupB}/students`);
        assert.equal(tForbidden.status, 403);

        // Student & Parent forbidden (403)
        setActor(buildAuthUser('student', IDS.student1User));
        assert.equal((await fetch(`${baseUrl}/api/groups/${IDS.groupA}/students`)).status, 403);
        setActor(buildAuthUser('parent', IDS.parent1User));
        assert.equal((await fetch(`${baseUrl}/api/groups/${IDS.groupA}/students`)).status, 403);
      },
    );
    assertNoForbiddenGroupColumns(mock.traces, 'R3A-2 GET /api/groups/:id/students');
  });

  await test('R3A-3', 'Scope helpers for teacher, parent, and student build SQL without deleted_at or version', async () => {
    const mock = createRecordingMockDb();
    const teacherGroups = await getAssignedGroupIdsForTeacher(mock.db, IDS.teacher1Rec, {
      id: IDS.yearCurrent,
      name: '2026-2027',
    });
    assert.deepEqual(teacherGroups, [IDS.groupA]);

    const resolvedTeacherGroups = await resolveTeacherAssignedGroupIds(mock.db, IDS.teacher1User);
    assert.deepEqual(resolvedTeacherGroups, [IDS.groupA]);

    const parentGroups = await getAllowedGroupIdsForParent(mock.db, IDS.parent1User);
    assert.deepEqual(parentGroups, [IDS.groupA]);

    const studentGroup = await getGroupIdForStudent(mock.db, IDS.student1User);
    assert.equal(studentGroup, IDS.groupA);

    assertNoForbiddenGroupColumns(mock.traces, 'R3A-3 scope helpers');

    // Direct PgDialect compilation check on Drizzle expressions
    const compiledTeacherWhere = dialect.sqlToQuery(
      and(
        eq(timetableEntries.teacherId, IDS.teacher1Rec),
        or(
          eq(groups.academicYearId, IDS.yearCurrent),
          eq(groups.academicYear, '2026-2027'),
        ),
      )!,
    ).sql;
    assert.equal(/deleted_at|version/i.test(compiledTeacherWhere), false);
  });

  await test('R3A-4', 'GET /api/users and GET /api/users/:id work with students present without deleted_at or version', async () => {
    const mock = createRecordingMockDb();
    await withExpressApp(
      (app) => {
        app.use('/api/users', createUsersRouter(() => mock.db));
      },
      async (baseUrl, setActor) => {
        setActor(buildAuthUser('admin', IDS.adminUser));
        const listRes = await fetch(`${baseUrl}/api/users`);
        assert.equal(listRes.status, 200);
        const listBody = (await listRes.json()) as {
          items: Array<{ id: string; role: string; studentProfile: { groupName: string | null } | null }>;
        };
        const st1 = listBody.items.find((u) => u.id === IDS.student1User);
        assert.equal(st1?.studentProfile?.groupName, 'Grade 10 - Section A');

        const detailRes = await fetch(`${baseUrl}/api/users/${IDS.student1User}`);
        assert.equal(detailRes.status, 200);
        const detailBody = (await detailRes.json()) as {
          user: { id: string; studentProfile: { groupName: string | null } | null };
        };
        assert.equal(detailBody.user.studentProfile?.groupName, 'Grade 10 - Section A');

        // Non-admin blocked
        setActor(buildAuthUser('teacher', IDS.teacher1User));
        assert.equal((await fetch(`${baseUrl}/api/users`)).status, 403);
      },
    );
    assertNoForbiddenGroupColumns(mock.traces, 'R3A-4 GET /api/users');
  });

  await test('R3A-5', 'GET /api/auth/account succeeds for student without groups.deleted_at or groups.version', async () => {
    const mock = createRecordingMockDb();
    await withExpressApp(
      (app) => {
        app.use('/api/auth', createAuthRouter(() => mock.db));
      },
      async (baseUrl, setActor) => {
        setActor(buildAuthUser('student', IDS.student1User));
        const res = await fetch(`${baseUrl}/api/auth/account`);
        assert.equal(res.status, 200);
        const body = (await res.json()) as {
          account: { role: string; studentProfile: { groupId: string | null; groupName: string | null } | null };
        };
        assert.equal(body.account.role, 'student');
        assert.equal(body.account.studentProfile?.groupId, IDS.groupA);
        assert.equal(body.account.studentProfile?.groupName, 'Grade 10 - Section A');
      },
    );
    assertNoForbiddenGroupColumns(mock.traces, 'R3A-5 GET /api/auth/account');
  });

  await test('R3A-6', 'GET /api/students succeeds for teacher with scope preserved and without deleted_at or version', async () => {
    const mock = createRecordingMockDb();
    await withExpressApp(
      (app) => {
        app.use('/api/students', createStudentsRouter(() => mock.db));
      },
      async (baseUrl, setActor) => {
        setActor(buildAuthUser('teacher', IDS.teacher1User));
        const okRes = await fetch(`${baseUrl}/api/students`);
        assert.equal(okRes.status, 200);
        const okBody = (await okRes.json()) as { items: Array<{ id: string; groupId: string }> };
        assert.deepEqual(okBody.items.map((s) => s.groupId), [IDS.groupA]);

        // Unassigned groupId still blocked with 403
        const deniedRes = await fetch(`${baseUrl}/api/students?groupId=${IDS.groupB}`);
        assert.equal(deniedRes.status, 403);
      },
    );
    assertNoForbiddenGroupColumns(mock.traces, 'R3A-6 GET /api/students');
  });

  await test('R3A-7', 'GET /api/students/:id/parents preserves role access boundaries across all 4 roles without deleted_at', async () => {
    const mock = createRecordingMockDb();
    await withExpressApp(
      (app) => {
        app.use('/api/students', createStudentsRouter(() => mock.db));
      },
      async (baseUrl, setActor) => {
        // Admin -> 200
        setActor(buildAuthUser('admin', IDS.adminUser));
        assert.equal((await fetch(`${baseUrl}/api/students/${IDS.student1Rec}/parents`)).status, 200);

        // Student1 self -> 200, Student2 cross-access -> 403
        setActor(buildAuthUser('student', IDS.student1User));
        assert.equal((await fetch(`${baseUrl}/api/students/${IDS.student1Rec}/parents`)).status, 200);
        assert.equal((await fetch(`${baseUrl}/api/students/${IDS.student2Rec}/parents`)).status, 403);

        // Parent1 linked child -> 200, Parent2 unlinked -> 403
        setActor(buildAuthUser('parent', IDS.parent1User));
        assert.equal((await fetch(`${baseUrl}/api/students/${IDS.student1Rec}/parents`)).status, 200);
        assert.equal((await fetch(`${baseUrl}/api/students/${IDS.student2Rec}/parents`)).status, 403);
        setActor(buildAuthUser('parent', IDS.parent2User));
        assert.equal((await fetch(`${baseUrl}/api/students/${IDS.student1Rec}/parents`)).status, 403);

        // Teacher1 assigned to groupA -> 200 for student1, 403 for student2
        setActor(buildAuthUser('teacher', IDS.teacher1User));
        assert.equal((await fetch(`${baseUrl}/api/students/${IDS.student1Rec}/parents`)).status, 200);
        assert.equal((await fetch(`${baseUrl}/api/students/${IDS.student2Rec}/parents`)).status, 403);
      },
    );
    assertNoForbiddenGroupColumns(mock.traces, 'R3A-7 GET /api/students/:id/parents');
  });

  await test('R3A-8', 'POST /api/users/:id/children does not falsely return 500 if post-COMMIT response read fails', async () => {
    let shouldFailPostCommit = false;
    const mock = createRecordingMockDb({
      onSelectCall: (callNo) => {
        // Call 1 = parent check, Call 2 = students check, Call 3 = post-COMMIT fetchLinkedChildrenForParent
        if (callNo === 3) {
          shouldFailPostCommit = true;
        }
      },
      failPostCommitSelect: () => shouldFailPostCommit,
    });

    await withExpressApp(
      (app) => {
        app.use('/api/users', createUsersRouter(() => mock.db));
      },
      async (baseUrl, setActor) => {
        setActor(buildAuthUser('admin', IDS.adminUser));
        const res = await fetch(`${baseUrl}/api/users/${IDS.parent1User}/children`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ studentIds: [IDS.student2Rec] }),
        });
        // Must NOT return misleading 500 after COMMIT
        assert.equal(res.status, 201);
        const body = (await res.json()) as {
          ok: boolean;
          addedCount: number;
          items: unknown[];
          partialResponse?: boolean;
        };
        assert.equal(body.ok, true);
        assert.equal(body.addedCount, 1);
        assert.equal(body.partialResponse, true);
        assert.deepEqual(body.items, []);
        // Mutation actually persisted
        assert.equal(mock.store.committedMutations.parentChildInserts, 1);
      },
    );
  });

  await test('R3A-9', 'PATCH /api/users/:id does not falsely return 500 if post-COMMIT user reload fails', async () => {
    let shouldFailPostCommit = false;
    const mock = createRecordingMockDb({
      onSelectCall: (callNo) => {
        // Call 1 = existing user, Call 2 = group check, (inside tx: student select has isTx=true),
        // Call 3 (non-tx) = post-COMMIT loadUserAccountDetails
        if (callNo === 4) {
          shouldFailPostCommit = true;
        }
      },
      failPostCommitSelect: () => shouldFailPostCommit,
    });

    await withExpressApp(
      (app) => {
        app.use('/api/users', createUsersRouter(() => mock.db));
      },
      async (baseUrl, setActor) => {
        setActor(buildAuthUser('admin', IDS.adminUser));
        const res = await fetch(`${baseUrl}/api/users/${IDS.student1User}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ fullName: 'Amina Updated', groupId: IDS.groupB }),
        });
        // Must NOT return misleading 500 after COMMIT
        assert.equal(res.status, 200);
        const body = (await res.json()) as {
          user: { fullName: string; studentProfile: { groupId: string | null; groupName: string | null } | null };
          partialResponse?: boolean;
        };
        assert.equal(body.user.fullName, 'Amina Updated');
        assert.equal(body.user.studentProfile?.groupId, IDS.groupB);
        assert.equal(body.user.studentProfile?.groupName, 'Grade 10 - Section B');
        assert.equal(body.partialResponse, true);
        assert.equal(mock.store.committedMutations.userUpdates, 1);
        assert.equal(mock.store.committedMutations.studentUpdates, 1);
      },
    );
  });

  await test('R3A-10', 'server/seed.ts uses explicit { id, name } groups projection and Drizzle SQL compiles cleanly without deleted_at or version', () => {
    const seedSrc = fs.readFileSync(path.resolve(process.cwd(), 'server/seed.ts'), 'utf8');
    assert.equal(
      /db\.select\(\)\.from\(groups\)/.test(seedSrc),
      false,
      'server/seed.ts must not call db.select().from(groups) without column projection',
    );
    assert.ok(seedSrc.includes('id: groups.id'));
    assert.ok(seedSrc.includes('name: groups.name'));

    const selectSql = mockDrizzle
      .select({
        id: groups.id,
        name: groups.name,
      })
      .from(groups)
      .toSQL();

    assert.match(selectSql.sql, /select "id", "name" from "schoolhub"\."groups"/i);
    assert.equal(/deleted_at|version/i.test(selectSql.sql), false);

    assert.equal(
      /\.insert\(groups\)/.test(seedSrc),
      false,
      'server/seed.ts must not call db.insert(groups) because Drizzle schema includes unapplied version/deleted_at',
    );
    assert.match(
      seedSrc,
      /INSERT INTO schoolhub\.groups \(name, grade_level, academic_year_id, academic_year\)/,
    );
  });

  // =========================================================================
  // R3-B TESTS
  // =========================================================================

  await test('R3B-1', 'archive, restore, and DELETE return 503 GROUP_LIFECYCLE_SCHEMA_NOT_READY with zero DB queries or writes', async () => {
    assert.equal(GROUP_LIFECYCLE_SCHEMA_READY, false);
    assert.equal(isGroupLifecycleSchemaReady(), false);

    let dbProviderInvoked = 0;
    const strictUntouchedDb = new Proxy(
      {},
      {
        get(_target, prop) {
          throw new Error(`Database method "${String(prop)}" must NOT be called when schema is not ready`);
        },
      },
    ) as unknown as AppDatabase;

    const router = createGroupsRouter(() => {
      dbProviderInvoked += 1;
      return strictUntouchedDb;
    });

    await withExpressApp(
      (app) => {
        app.use('/api/groups', router);
      },
      async (baseUrl, setActor) => {
        setActor(buildAuthUser('admin', IDS.adminUser));

        const archiveRes = await fetch(`${baseUrl}/api/groups/${IDS.groupA}/archive`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ expectedVersion: 1 }),
        });
        assert.equal(archiveRes.status, 503);
        const archiveBody = (await archiveRes.json()) as { code: string; error: string };
        assert.equal(archiveBody.code, 'GROUP_LIFECYCLE_SCHEMA_NOT_READY');
        assert.equal(/\b(sql|select|update|delete|deleted_at|version)\b/i.test(archiveBody.error), false);

        const restoreRes = await fetch(`${baseUrl}/api/groups/${IDS.groupA}/restore`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ expectedVersion: 2 }),
        });
        assert.equal(restoreRes.status, 503);
        const restoreBody = (await restoreRes.json()) as { code: string; error: string };
        assert.equal(restoreBody.code, 'GROUP_LIFECYCLE_SCHEMA_NOT_READY');
        assert.equal(/\b(sql|select|update|delete|deleted_at|version)\b/i.test(restoreBody.error), false);

        const deleteRes = await fetch(`${baseUrl}/api/groups/${IDS.groupA}`, {
          method: 'DELETE',
        });
        assert.equal(deleteRes.status, 503);
        const deleteBody = (await deleteRes.json()) as { code: string; error: string };
        assert.equal(deleteBody.code, 'GROUP_LIFECYCLE_SCHEMA_NOT_READY');
        assert.equal(/\b(sql|select|update|delete|deleted_at|version)\b/i.test(deleteBody.error), false);
      },
    );

    assert.equal(dbProviderInvoked, 0, 'dbProvider must never be invoked by isolated lifecycle endpoints');
  });

  await test('R3B-2', 'Schema guard cannot be bypassed via query params, request headers, or env vars', async () => {
    const prevEnvValues = {
      GROUP_LIFECYCLE_SCHEMA_READY: process.env.GROUP_LIFECYCLE_SCHEMA_READY,
      ENABLE_GROUP_LIFECYCLE: process.env.ENABLE_GROUP_LIFECYCLE,
      BYPASS_SCHEMA_CHECK: process.env.BYPASS_SCHEMA_CHECK,
    };
    process.env.GROUP_LIFECYCLE_SCHEMA_READY = 'true';
    process.env.ENABLE_GROUP_LIFECYCLE = 'true';
    process.env.BYPASS_SCHEMA_CHECK = '1';

    let dbProviderInvoked = 0;
    const router = createGroupsRouter(() => {
      dbProviderInvoked += 1;
      throw new Error('Must not reach DB');
    });

    try {
      await withExpressApp(
        (app) => {
          app.use('/api/groups', router);
        },
        async (baseUrl, setActor) => {
          setActor(buildAuthUser('admin', IDS.adminUser));

          const bypassHeaders = {
            'content-type': 'application/json',
            'x-bypass-schema-check': 'true',
            'x-group-lifecycle-ready': 'true',
            'x-override': '1',
          };
          const qs = '?force=true&bypass=1&lifecycleReady=true&skipSchemaCheck=true';

          const r1 = await fetch(`${baseUrl}/api/groups/${IDS.groupA}/archive${qs}`, {
            method: 'POST',
            headers: bypassHeaders,
            body: JSON.stringify({ expectedVersion: 1 }),
          });
          assert.equal(r1.status, 503);
          assert.equal(((await r1.json()) as { code: string }).code, 'GROUP_LIFECYCLE_SCHEMA_NOT_READY');

          const r2 = await fetch(`${baseUrl}/api/groups/${IDS.groupA}/restore${qs}`, {
            method: 'POST',
            headers: bypassHeaders,
            body: JSON.stringify({ expectedVersion: 1 }),
          });
          assert.equal(r2.status, 503);
          assert.equal(((await r2.json()) as { code: string }).code, 'GROUP_LIFECYCLE_SCHEMA_NOT_READY');

          const r3 = await fetch(`${baseUrl}/api/groups/${IDS.groupA}${qs}`, {
            method: 'DELETE',
            headers: bypassHeaders,
          });
          assert.equal(r3.status, 503);
          assert.equal(((await r3.json()) as { code: string }).code, 'GROUP_LIFECYCLE_SCHEMA_NOT_READY');
        },
      );
      assert.equal(dbProviderInvoked, 0);
    } finally {
      for (const [k, v] of Object.entries(prevEnvValues)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  await test('R3B-3', 'Auth (401), RBAC/Role (403), and Validation (400) execute BEFORE 503 on archive, restore, and DELETE', async () => {
    const router = createGroupsRouter(() => {
      throw new Error('DB must not be called');
    });

    await withExpressApp(
      (app) => {
        app.use('/api/groups', router);
      },
      async (baseUrl, setActor) => {
        // Unauthenticated -> 401
        setActor(null);
        assert.equal(
          (await fetch(`${baseUrl}/api/groups/${IDS.groupA}/archive`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ expectedVersion: 1 }),
          })).status,
          401,
        );
        assert.equal(
          (await fetch(`${baseUrl}/api/groups/${IDS.groupA}/restore`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ expectedVersion: 1 }),
          })).status,
          401,
        );
        assert.equal((await fetch(`${baseUrl}/api/groups/${IDS.groupA}`, { method: 'DELETE' })).status, 401);

        // Non-admin roles -> 403
        for (const role of ['teacher', 'student', 'parent'] as const) {
          setActor(buildAuthUser(role, IDS.teacher1User));
          assert.equal(
            (await fetch(`${baseUrl}/api/groups/${IDS.groupA}/archive`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ expectedVersion: 1 }),
            })).status,
            403,
          );
          assert.equal(
            (await fetch(`${baseUrl}/api/groups/${IDS.groupA}/restore`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ expectedVersion: 1 }),
            })).status,
            403,
          );
          assert.equal((await fetch(`${baseUrl}/api/groups/${IDS.groupA}`, { method: 'DELETE' })).status, 403);
        }

        // Invalid UUID / body for admin -> 400
        setActor(buildAuthUser('admin', IDS.adminUser));
        assert.equal(
          (await fetch(`${baseUrl}/api/groups/not-a-uuid/archive`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ expectedVersion: 1 }),
          })).status,
          400,
        );
        assert.equal(
          (await fetch(`${baseUrl}/api/groups/${IDS.groupA}/restore`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ expectedVersion: -5 }),
          })).status,
          400,
        );
        assert.equal((await fetch(`${baseUrl}/api/groups/not-a-uuid`, { method: 'DELETE' })).status, 400);
      },
    );
  });

  console.info('------------------------------------------------------------------');
  console.info(`R3 Group Lifecycle Compatibility Summary: ${passed}/${passed + failed} passed, ${failed} failed.`);
  console.info('Database mode: 100% mocked/stubbed (zero PostgreSQL connections or SQL execution).');
  console.info('------------------------------------------------------------------');

  if (failed > 0) {
    process.exitCode = 1;
  }
}

void main();
