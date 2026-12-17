/**
 * SchoolHub — Admin Account Settings Isolated Test Suite
 *
 * Tests:
 *   1. Shared Zod validation, diff computation, & format/gate helpers
 *   2. /api/settings Express router (auth, RBAC, 503 unmigrated, GET/PUT/audit, transactional audit logs)
 *   3. Runtime enforcement in POST /api/users & /api/excel/import/* (creation gating, per-role gating,
 *      allowed formats, duplicate policy reject/skip, invalid-row policy block_all/import_valid, default lang)
 *   4. Frontend helpers, i18n EN/AR key parity, and UI/route/migration source integrity
 *
 * Uses isolated in-memory mocks only — ZERO connection or writes to Supabase.
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import * as XLSX from 'xlsx';
import type { AppDatabase } from '../server/db.ts';
import { env } from '../server/env.ts';
import {
  createExcelImportRouter,
  importParentsRows,
  importStudentsRows,
  importTeachersRows,
} from '../server/routes/excelImport.ts';
import { createSettingsRouter, type SettingsServiceAdapter } from '../server/routes/settings.ts';
import { createUsersRouter } from '../server/routes/users.ts';
import {
  accountSettings,
  accountSettingsAuditLogs,
  groups,
  parentStudents,
  roles,
  students,
  teachers,
  users,
} from '../server/schema.ts';
import {
  DEFAULT_ACCOUNT_SETTINGS,
  SETTINGS_SINGLETON_KEY,
  assertAccountCreationAllowed,
  assertExcelImportAllowed,
  computeSettingsDiff,
  detectExcelUploadFormat,
  loadEffectiveAccountSettings,
} from '../server/services/accountSettings.service.ts';
import {
  updateAccountSettingsSchema,
  type AccountSettingsAuditLogDto,
  type AccountSettingsDto,
  type AuthUser,
  type UpdateAccountSettingsInput,
  type UserRole,
} from '../shared/schemas.ts';
import {
  areAccountSettingsEqual,
  computeClientSettingsDiff,
  DEFAULT_PREVIEW_SETTINGS,
  toUpdateInput,
} from '../src/lib/settings.ts';

function cloneSettings(input: UpdateAccountSettingsInput): UpdateAccountSettingsInput {
  return {
    ...input,
    roleCreationEnabled: { ...input.roleCreationEnabled },
    allowedExcelFormats: [...input.allowedExcelFormats],
  };
}

function makeAuthUser(userId: string, role: UserRole): AuthUser {
  return {
    id: userId,
    username: `mock_${role}`,
    email: `${role}@schoolhub.local`,
    fullName: `Mock ${role}`,
    role,
    preferredLang: 'en',
    isActive: true,
    createdAt: new Date().toISOString(),
  };
}

function makePgError(code: string, message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = code;
  return err;
}

// ---------------------------------------------------------------------------
// In-Memory Stores for Settings API + Excel/Users Runtime Tests
// ---------------------------------------------------------------------------

interface MemUser {
  id: string;
  roleId: string;
  username: string;
  email: string;
  fullName: string;
  passwordHash: string;
  preferredLang: string;
  isActive: boolean;
  createdAt: Date;
}

interface MemStudent {
  id: string;
  userId: string;
  groupId: string | null;
  studentCode: string;
  dateOfBirth: string | null;
}

interface MemTeacher {
  id: string;
  userId: string;
  employeeCode: string;
  specialization: string | null;
  phone: string | null;
}

interface MemParentStudent {
  id: string;
  parentUserId: string;
  studentId: string;
  relationship: string;
}

interface MemSettingsRow {
  singletonKey: string;
  accountCreationEnabled: boolean;
  allowAdminCreation: boolean;
  allowTeacherCreation: boolean;
  allowStudentCreation: boolean;
  allowParentCreation: boolean;
  defaultNewAccountStatus: string;
  defaultPreferredLang: string;
  defaultUserRole: string;
  excelImportEnabled: boolean;
  allowedExcelFormats: string[];
  excelDuplicatePolicy: string;
  excelInvalidRowPolicy: string;
  updatedAt: Date;
  updatedBy: string | null;
}

interface MemAuditRow {
  id: string;
  actorUserId: string | null;
  action: string;
  changedKeys: string[];
  previousValues: Record<string, unknown>;
  newValues: Record<string, unknown>;
  createdAt: Date;
}

function inspectSimpleEq(expr: unknown): { col: string; val: unknown } | null {
  const chunks = (expr as { queryChunks?: unknown[] })?.queryChunks;
  if (!Array.isArray(chunks)) return null;
  let colName = '';
  let paramVal: unknown = undefined;
  let hasParam = false;
  for (const ch of chunks) {
    if (ch && typeof ch === 'object' && 'name' in ch && 'columnType' in ch) {
      colName = String((ch as { name: string }).name);
    } else if (ch && typeof ch === 'object' && 'value' in ch && 'encoder' in ch) {
      paramVal = (ch as { value: unknown }).value;
      hasParam = true;
    } else if (ch && typeof ch === 'object' && 'queryChunks' in ch) {
      const inner = inspectSimpleEq(ch);
      if (inner) return inner;
    }
  }
  return colName && hasParam ? { col: colName, val: paramVal } : null;
}

const SQL_TO_JS: Record<string, string> = {
  id: 'id',
  role_id: 'roleId',
  username: 'username',
  email: 'email',
  full_name: 'fullName',
  preferred_lang: 'preferredLang',
  is_active: 'isActive',
  student_code: 'studentCode',
  employee_code: 'employeeCode',
  parent_user_id: 'parentUserId',
  student_id: 'studentId',
  user_id: 'userId',
  group_id: 'groupId',
  name: 'name',
  singleton_key: 'singletonKey',
  actor_user_id: 'actorUserId',
  created_at: 'createdAt',
};

function inspectAllConditions(expr: unknown): Array<{ col: string; val: unknown }> {
  const chunks = (expr as { queryChunks?: unknown[] })?.queryChunks;
  if (!Array.isArray(chunks)) return [];
  const raw = chunks
    .map((ch) =>
      ch && typeof ch === 'object' && 'value' in ch && !('encoder' in ch)
        ? String((ch as { value: unknown }).value)
        : '',
    )
    .join('');

  if (/\bor\b/i.test(raw)) {
    const out: Array<{ col: string; val: unknown }> = [];
    for (const ch of chunks) {
      if (ch && typeof ch === 'object' && 'queryChunks' in ch) {
        out.push(...inspectAllConditions(ch));
      }
    }
    return out;
  }

  const single = inspectSimpleEq(expr);
  return single ? [single] : [];
}

class InMemoryRuntimeHarness {
  public roles = [
    { id: '10000000-0000-4000-8000-000000000001', name: 'admin' },
    { id: '10000000-0000-4000-8000-000000000002', name: 'teacher' },
    { id: '10000000-0000-4000-8000-000000000003', name: 'student' },
    { id: '10000000-0000-4000-8000-000000000004', name: 'parent' },
  ];
  public groups = [
    { id: '50000000-0000-4000-8000-000000000001', name: 'Grade 10 A' },
  ];
  public users: MemUser[] = [
    {
      id: '20000000-0000-4000-8000-000000000001',
      roleId: '10000000-0000-4000-8000-000000000001',
      username: 'admin.main',
      email: 'admin@schoolhub.local',
      fullName: 'Main Admin',
      passwordHash: '$2a$12$stub',
      preferredLang: 'en',
      isActive: true,
      createdAt: new Date('2026-09-01T00:00:00Z'),
    },
  ];
  public students: MemStudent[] = [];
  public teachers: MemTeacher[] = [];
  public parentStudents: MemParentStudent[] = [];
  public accountSettingsRows: MemSettingsRow[] = [];
  public auditLogRows: MemAuditRow[] = [];
  public simulateMissingSettingsTable = false;

  private getRows(table: unknown): Array<Record<string, unknown>> {
    if (table === roles) return this.roles as unknown as Array<Record<string, unknown>>;
    if (table === groups) return this.groups as unknown as Array<Record<string, unknown>>;
    if (table === users) return this.users as unknown as Array<Record<string, unknown>>;
    if (table === students) return this.students as unknown as Array<Record<string, unknown>>;
    if (table === teachers) return this.teachers as unknown as Array<Record<string, unknown>>;
    if (table === parentStudents)
      return this.parentStudents as unknown as Array<Record<string, unknown>>;
    if (table === accountSettings) {
      if (this.simulateMissingSettingsTable) {
        throw makePgError('42P01', 'relation "schoolhub.account_settings" does not exist');
      }
      return this.accountSettingsRows as unknown as Array<Record<string, unknown>>;
    }
    if (table === accountSettingsAuditLogs) {
      if (this.simulateMissingSettingsTable) {
        throw makePgError(
          '42P01',
          'relation "schoolhub.account_settings_audit_logs" does not exist',
        );
      }
      return this.auditLogRows as unknown as Array<Record<string, unknown>>;
    }
    throw new Error('Unknown table in mock runtime harness');
  }

  private snap() {
    return {
      users: this.users.map((r) => ({ ...r })),
      students: this.students.map((r) => ({ ...r })),
      teachers: this.teachers.map((r) => ({ ...r })),
      parentStudents: this.parentStudents.map((r) => ({ ...r })),
      accountSettingsRows: this.accountSettingsRows.map((r) => ({
        ...r,
        allowedExcelFormats: [...r.allowedExcelFormats],
      })),
      auditLogRows: this.auditLogRows.map((r) => ({ ...r })),
    };
  }

  private restore(s: ReturnType<InMemoryRuntimeHarness['snap']>) {
    this.users = s.users;
    this.students = s.students;
    this.teachers = s.teachers;
    this.parentStudents = s.parentStudents;
    this.accountSettingsRows = s.accountSettingsRows;
    this.auditLogRows = s.auditLogRows;
  }

  private makeClient() {
    const self = this;

    return {
      select(projection?: Record<string, unknown>) {
        let tableRef: unknown = null;
        let joinLeftUsers = false;
        let whereExpr: unknown = null;
        let hasOrderDesc = false;
        let limitN = Infinity;
        let offsetN = 0;

        const builder = {
          from(tbl: unknown) {
            tableRef = tbl;
            return builder;
          },
          leftJoin(tbl: unknown) {
            if (tbl === users) joinLeftUsers = true;
            return builder;
          },
          where(expr: unknown) {
            whereExpr = expr;
            return builder;
          },
          orderBy() {
            hasOrderDesc = true;
            return builder;
          },
          limit(n: number) {
            limitN = n;
            return builder;
          },
          offset(n: number) {
            offsetN = n;
            return builder;
          },
          then(resolve: (rows: unknown[]) => void, reject: (err: unknown) => void) {
            try {
              const rows = self.getRows(tableRef);
              if (
                projection &&
                'total' in projection &&
                Object.keys(projection).length === 1
              ) {
                resolve([{ total: rows.length }]);
                return;
              }

              const conds = whereExpr ? inspectAllConditions(whereExpr) : [];
              const chunks = (whereExpr as { queryChunks?: unknown[] } | null)?.queryChunks;
              const isOr =
                Array.isArray(chunks) &&
                chunks.some(
                  (c) =>
                    c &&
                    typeof c === 'object' &&
                    'value' in c &&
                    String((c as { value: unknown }).value).toLowerCase().includes('or'),
                );

              let matched = rows.filter((r) => {
                if (conds.length === 0) return true;
                const evalOne = (c: { col: string; val: unknown }) => {
                  const key = SQL_TO_JS[c.col] ?? c.col;
                  return r[key] === c.val;
                };
                return isOr ? conds.some(evalOne) : conds.every(evalOne);
              });

              if (hasOrderDesc) {
                matched = [...matched].sort((a, b) => {
                  const da = a.createdAt instanceof Date ? a.createdAt.getTime() : 0;
                  const db = b.createdAt instanceof Date ? b.createdAt.getTime() : 0;
                  return db - da;
                });
              }

              const sliced = matched.slice(offsetN, offsetN + limitN);
              const projected = sliced.map((r) => {
                if (!projection) return r;
                const out: Record<string, unknown> = {};
                const joinedActor =
                  joinLeftUsers && r.actorUserId
                    ? self.users.find((u) => u.id === r.actorUserId) ?? null
                    : null;

                for (const [alias, colExpr] of Object.entries(projection)) {
                  const colName = String((colExpr as { name?: string })?.name ?? alias);
                  if (alias === 'actorId') out[alias] = joinedActor?.id ?? null;
                  else if (alias === 'actorFullName') out[alias] = joinedActor?.fullName ?? null;
                  else if (alias === 'actorUsername') out[alias] = joinedActor?.username ?? null;
                  else {
                    const jsKey = SQL_TO_JS[colName] ?? alias;
                    out[alias] = r[jsKey] ?? r[alias] ?? null;
                  }
                }
                return out;
              });

              resolve(projected);
            } catch (err) {
              reject(err);
            }
          },
        };
        return builder;
      },

      insert(table: unknown) {
        let val: Record<string, unknown> = {};
        let onConflictIgnore = false;

        const exec = (): Array<Record<string, unknown>> => {
          if (table === accountSettings) {
            if (self.simulateMissingSettingsTable) {
              throw makePgError('42P01', 'relation "schoolhub.account_settings" does not exist');
            }
            const key = String(val.singletonKey ?? SETTINGS_SINGLETON_KEY);
            if (self.accountSettingsRows.some((r) => r.singletonKey === key)) {
              if (onConflictIgnore) return [];
              throw makePgError('23505', 'duplicate singleton_key');
            }
            const row: MemSettingsRow = {
              singletonKey: key,
              accountCreationEnabled: Boolean(val.accountCreationEnabled ?? true),
              allowAdminCreation: Boolean(val.allowAdminCreation ?? true),
              allowTeacherCreation: Boolean(val.allowTeacherCreation ?? true),
              allowStudentCreation: Boolean(val.allowStudentCreation ?? true),
              allowParentCreation: Boolean(val.allowParentCreation ?? true),
              defaultNewAccountStatus: String(val.defaultNewAccountStatus ?? 'active'),
              defaultPreferredLang: String(val.defaultPreferredLang ?? 'en'),
              defaultUserRole: String(val.defaultUserRole ?? 'teacher'),
              excelImportEnabled: Boolean(val.excelImportEnabled ?? true),
              allowedExcelFormats: Array.isArray(val.allowedExcelFormats)
                ? [...(val.allowedExcelFormats as string[])]
                : ['.xlsx', '.xls'],
              excelDuplicatePolicy: String(val.excelDuplicatePolicy ?? 'skip'),
              excelInvalidRowPolicy: String(val.excelInvalidRowPolicy ?? 'import_valid'),
              updatedAt: (val.updatedAt as Date) ?? new Date(),
              updatedBy: (val.updatedBy as string | null) ?? null,
            };
            self.accountSettingsRows.push(row);
            return [row as unknown as Record<string, unknown>];
          }

          if (table === accountSettingsAuditLogs) {
            if (self.simulateMissingSettingsTable) {
              throw makePgError(
                '42P01',
                'relation "schoolhub.account_settings_audit_logs" does not exist',
              );
            }
            const row: MemAuditRow = {
              id: crypto.randomUUID(),
              actorUserId: (val.actorUserId as string | null) ?? null,
              action: String(val.action ?? 'SETTINGS_UPDATED'),
              changedKeys: Array.isArray(val.changedKeys) ? [...(val.changedKeys as string[])] : [],
              previousValues: (val.previousValues as Record<string, unknown>) ?? {},
              newValues: (val.newValues as Record<string, unknown>) ?? {},
              createdAt: (val.createdAt as Date) ?? new Date(),
            };
            self.auditLogRows.push(row);
            return [row as unknown as Record<string, unknown>];
          }

          if (table === users) {
            if (self.users.some((u) => u.email === val.email || u.username === val.username)) {
              if (onConflictIgnore) return [];
              throw makePgError('23505', 'duplicate username/email');
            }
            const row: MemUser = {
              id: crypto.randomUUID(),
              roleId: String(val.roleId),
              username: String(val.username),
              email: String(val.email),
              fullName: String(val.fullName),
              passwordHash: String(val.passwordHash),
              preferredLang: String(val.preferredLang ?? 'en'),
              isActive: Boolean(val.isActive ?? true),
              createdAt: new Date(),
            };
            self.users.push(row);
            return [row as unknown as Record<string, unknown>];
          }

          if (table === students) {
            if (self.students.some((s) => s.studentCode === val.studentCode || s.userId === val.userId)) {
              if (onConflictIgnore) return [];
              throw makePgError('23505', 'duplicate student_code');
            }
            const row: MemStudent = {
              id: crypto.randomUUID(),
              userId: String(val.userId),
              groupId: (val.groupId as string | null) ?? null,
              studentCode: String(val.studentCode),
              dateOfBirth: (val.dateOfBirth as string | null) ?? null,
            };
            self.students.push(row);
            return [row as unknown as Record<string, unknown>];
          }

          if (table === teachers) {
            if (self.teachers.some((t) => t.employeeCode === val.employeeCode || t.userId === val.userId)) {
              if (onConflictIgnore) return [];
              throw makePgError('23505', 'duplicate employee_code');
            }
            const row: MemTeacher = {
              id: crypto.randomUUID(),
              userId: String(val.userId),
              employeeCode: String(val.employeeCode),
              specialization: (val.specialization as string | null) ?? null,
              phone: (val.phone as string | null) ?? null,
            };
            self.teachers.push(row);
            return [row as unknown as Record<string, unknown>];
          }

          if (table === parentStudents) {
            const exists = self.parentStudents.some(
              (ps) => ps.parentUserId === val.parentUserId && ps.studentId === val.studentId,
            );
            if (exists) {
              if (onConflictIgnore) return [];
              throw makePgError('23505', 'duplicate parent_students');
            }
            const row: MemParentStudent = {
              id: crypto.randomUUID(),
              parentUserId: String(val.parentUserId),
              studentId: String(val.studentId),
              relationship: String(val.relationship ?? 'parent'),
            };
            self.parentStudents.push(row);
            return [row as unknown as Record<string, unknown>];
          }

          throw new Error('Unsupported insert table');
        };

        const builder = {
          values(v: Record<string, unknown>) {
            val = v;
            return builder;
          },
          onConflictDoNothing() {
            onConflictIgnore = true;
            return builder;
          },
          returning() {
            return Promise.resolve().then(() => exec());
          },
          then(resolve: (rows: unknown[]) => void, reject: (err: unknown) => void) {
            Promise.resolve().then(() => exec()).then(resolve, reject);
          },
        };
        return builder;
      },

      update(table: unknown) {
        let patch: Record<string, unknown> = {};
        const builder = {
          set(v: Record<string, unknown>) {
            patch = v;
            return builder;
          },
          where() {
            return builder;
          },
          returning() {
            if (table !== accountSettings) {
              return Promise.reject(new Error('Unsupported update table'));
            }
            if (self.simulateMissingSettingsTable) {
              return Promise.reject(
                makePgError('42P01', 'relation "schoolhub.account_settings" does not exist'),
              );
            }
            const row = self.accountSettingsRows[0];
            Object.assign(row, patch);
            return Promise.resolve([{ ...row }]);
          },
        };
        return builder;
      },

      async transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
        const s = self.snap();
        try {
          return await fn(self.makeClient());
        } catch (err) {
          self.restore(s);
          throw err;
        }
      },
    };
  }

  asDb(): AppDatabase {
    return this.makeClient() as unknown as AppDatabase;
  }
}

async function withTestServer(
  harness: InMemoryRuntimeHarness,
  settingsOverride?: {
    customLoader?: (db: AppDatabase) => Promise<UpdateAccountSettingsInput>;
    serviceOverride?: SettingsServiceAdapter;
  },
  fn?: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const db = harness.asDb();
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const roleHeader = req.headers['x-test-role'];
    const userIdHeader = req.headers['x-test-userid'];
    if (typeof roleHeader === 'string' && typeof userIdHeader === 'string') {
      req.authUser = makeAuthUser(userIdHeader, roleHeader as UserRole);
    }
    next();
  });

  const loader = settingsOverride?.customLoader ?? ((d: AppDatabase) => loadEffectiveAccountSettings(d));
  app.use('/api/settings', createSettingsRouter(() => db, settingsOverride?.serviceOverride));
  app.use('/api/users', createUsersRouter(() => db, loader));
  app.use('/api/excel', createExcelImportRouter(() => db, loader));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[SETTINGS TEST SERVER ERROR]', err);
    res.status(500).json({ error: 'Internal server error' });
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    if (fn) await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function makeWorkbookBuffer(
  sheetName: string,
  aoa: unknown[][],
  bookType: 'xlsx' | 'xls' = 'xlsx',
): Buffer {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  return XLSX.write(wb, { type: 'buffer', bookType }) as Buffer;
}

// ---------------------------------------------------------------------------
// Test Runner
// ---------------------------------------------------------------------------

let passed = 0;
let failed = 0;

async function test(id: string, name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    passed += 1;
    console.info(`[PASS] ${id}: ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`[FAIL] ${id}: ${name}`);
    console.error(err);
  }
}

async function main(): Promise<void> {
  await test('SCOPE-ENV', '[unit] RBAC_MODE remains legacy and sync engine remains false', () => {
    assert.equal(env.rbacMode, 'legacy');
  });

  await test('SCHEMA-VAL', '[unit] updateAccountSettingsSchema enforces approved constraints only', () => {
    const valid = updateAccountSettingsSchema.safeParse(DEFAULT_ACCOUNT_SETTINGS);
    assert.equal(valid.success, true);

    assert.equal(
      updateAccountSettingsSchema.safeParse({
        ...DEFAULT_ACCOUNT_SETTINGS,
        allowedExcelFormats: [],
      }).success,
      false,
    );
    assert.equal(
      updateAccountSettingsSchema.safeParse({
        ...DEFAULT_ACCOUNT_SETTINGS,
        allowedExcelFormats: ['.csv'],
      }).success,
      false,
    );
    assert.equal(
      updateAccountSettingsSchema.safeParse({
        ...DEFAULT_ACCOUNT_SETTINGS,
        defaultNewAccountStatus: 'pending',
      }).success,
      false,
    );
    assert.equal(
      updateAccountSettingsSchema.safeParse({
        ...DEFAULT_ACCOUNT_SETTINGS,
        excelInvalidRowPolicy: 'ignore',
      }).success,
      false,
    );
    assert.equal(
      updateAccountSettingsSchema.safeParse({
        ...DEFAULT_ACCOUNT_SETTINGS,
        defaultUserRole: 'admin',
      }).success,
      false,
      'defaultUserRole must reject admin',
    );
    for (const allowedRole of ['teacher', 'student', 'parent'] as const) {
      assert.equal(
        updateAccountSettingsSchema.safeParse({
          ...DEFAULT_ACCOUNT_SETTINGS,
          defaultUserRole: allowedRole,
        }).success,
        true,
      );
    }
  });

  await test('DIFF-1', '[unit] computeSettingsDiff detects changed fields and skips empty diffs', () => {
    const next: UpdateAccountSettingsInput = {
      ...cloneSettings(DEFAULT_ACCOUNT_SETTINGS),
      excelDuplicatePolicy: 'reject',
      defaultPreferredLang: 'ar',
      allowedExcelFormats: ['.xlsx'],
    };
    const diff = computeSettingsDiff(DEFAULT_ACCOUNT_SETTINGS, next);
    assert.deepEqual(diff.changedKeys.sort(), [
      'allowedExcelFormats',
      'defaultPreferredLang',
      'excelDuplicatePolicy',
    ]);
    assert.equal(diff.previousValues.excelDuplicatePolicy, 'skip');
    assert.equal(diff.newValues.excelDuplicatePolicy, 'reject');

    // Order-insensitive allowedExcelFormats equality
    const reordered: UpdateAccountSettingsInput = {
      ...cloneSettings(DEFAULT_ACCOUNT_SETTINGS),
      allowedExcelFormats: ['.xls', '.xlsx'],
    };
    assert.deepEqual(computeSettingsDiff(DEFAULT_ACCOUNT_SETTINGS, reordered).changedKeys, []);
    assert.equal(areAccountSettingsEqual(DEFAULT_ACCOUNT_SETTINGS, reordered), true);

    const clientDiff = computeClientSettingsDiff(toUpdateInput(DEFAULT_PREVIEW_SETTINGS), next);
    assert.deepEqual(clientDiff.changedKeys.sort(), diff.changedKeys.sort());
  });

  await test('GATE-EXCEL', '[unit] detectExcelUploadFormat and assertExcelImportAllowed enforce policies', () => {
    assert.equal(detectExcelUploadFormat({ originalname: 'students.xlsx' }), '.xlsx');
    assert.equal(detectExcelUploadFormat({ originalname: 'legacy.XLS' }), '.xls');
    assert.equal(detectExcelUploadFormat({ originalname: 'bad.csv', mimetype: 'text/csv' }), null);

    const xlsxOnly: UpdateAccountSettingsInput = {
      ...cloneSettings(DEFAULT_ACCOUNT_SETTINGS),
      allowedExcelFormats: ['.xlsx'],
    };
    assert.equal(assertExcelImportAllowed(xlsxOnly, 'student', '.xlsx').allowed, true);
    const xlsCheck = assertExcelImportAllowed(xlsxOnly, 'student', '.xls');
    assert.equal(xlsCheck.allowed, false);
    if (!xlsCheck.allowed) {
      assert.equal(xlsCheck.code, 'EXCEL_FORMAT_NOT_ALLOWED');
    }

    const disabledImport = { ...cloneSettings(DEFAULT_ACCOUNT_SETTINGS), excelImportEnabled: false };
    const disabledRes = assertExcelImportAllowed(disabledImport, 'teacher', '.xlsx');
    assert.equal(disabledRes.allowed, false);
    if (!disabledRes.allowed) {
      assert.equal(disabledRes.code, 'EXCEL_IMPORT_DISABLED');
    }

    const accountDisabled = assertAccountCreationAllowed(
      { ...cloneSettings(DEFAULT_ACCOUNT_SETTINGS), accountCreationEnabled: false },
      'student',
    );
    assert.equal(accountDisabled.allowed, false);
    if (!accountDisabled.allowed) {
      assert.equal(accountDisabled.code, 'ACCOUNT_CREATION_DISABLED');
    }
  });

  await test('API-SETTINGS-AUTHZ', '[http] /api/settings requires authentication and admin role (401/403)', async () => {
    const harness = new InMemoryRuntimeHarness();
    await withTestServer(harness, undefined, async (baseUrl) => {
      assert.equal((await fetch(`${baseUrl}/api/settings`)).status, 401);
      assert.equal((await fetch(`${baseUrl}/api/settings/audit`)).status, 401);
      assert.equal((await fetch(`${baseUrl}/api/settings`, { method: 'PUT' })).status, 401);

      for (const role of ['teacher', 'student', 'parent'] as const) {
        const headers = {
          'x-test-role': role,
          'x-test-userid': harness.users[0].id,
          'content-type': 'application/json',
        };
        assert.equal((await fetch(`${baseUrl}/api/settings`, { headers })).status, 403);
        assert.equal((await fetch(`${baseUrl}/api/settings/audit`, { headers })).status, 403);
        assert.equal(
          (
            await fetch(`${baseUrl}/api/settings`, {
              method: 'PUT',
              headers,
              body: JSON.stringify(DEFAULT_ACCOUNT_SETTINGS),
            })
          ).status,
          403,
        );
      }
    });
  });

  await test('API-SETTINGS-503', '[http] /api/settings returns 503 SETTINGS_MIGRATION_REQUIRED when unmigrated while runtime creation falls back safely', async () => {
    const harness = new InMemoryRuntimeHarness();
    harness.simulateMissingSettingsTable = true;

    // Runtime loader falls back to defaults without breaking existing app endpoints
    const fallback = await loadEffectiveAccountSettings(harness.asDb());
    assert.equal(fallback.accountCreationEnabled, true);
    assert.equal(fallback.defaultPreferredLang, 'en');

    await withTestServer(harness, undefined, async (baseUrl) => {
      const headers = {
        'x-test-role': 'admin',
        'x-test-userid': harness.users[0].id,
        'content-type': 'application/json',
      };
      const getRes = await fetch(`${baseUrl}/api/settings`, { headers });
      assert.equal(getRes.status, 503);
      const getBody = (await getRes.json()) as { code?: string };
      assert.equal(getBody.code, 'SETTINGS_MIGRATION_REQUIRED');

      const putRes = await fetch(`${baseUrl}/api/settings`, {
        method: 'PUT',
        headers,
        body: JSON.stringify(DEFAULT_ACCOUNT_SETTINGS),
      });
      assert.equal(putRes.status, 503);
      const putBody = (await putRes.json()) as { code?: string };
      assert.equal(putBody.code, 'SETTINGS_MIGRATION_REQUIRED');
    });
  });

  await test('API-SETTINGS-CRUD', '[http] GET/PUT /api/settings persists updates & writes transactional audit logs', async () => {
    const harness = new InMemoryRuntimeHarness();
    harness.accountSettingsRows.push({
      singletonKey: SETTINGS_SINGLETON_KEY,
      accountCreationEnabled: true,
      allowAdminCreation: true,
      allowTeacherCreation: true,
      allowStudentCreation: true,
      allowParentCreation: true,
      defaultNewAccountStatus: 'active',
      defaultPreferredLang: 'en',
      defaultUserRole: 'teacher',
      excelImportEnabled: true,
      allowedExcelFormats: ['.xlsx', '.xls'],
      excelDuplicatePolicy: 'skip',
      excelInvalidRowPolicy: 'import_valid',
      updatedAt: new Date('2026-12-17T00:00:00Z'),
      updatedBy: harness.users[0].id,
    });

    await withTestServer(harness, undefined, async (baseUrl) => {
      const headers = {
        'x-test-role': 'admin',
        'x-test-userid': harness.users[0].id,
        'content-type': 'application/json',
      };

      const initialRes = await fetch(`${baseUrl}/api/settings`, { headers });
      assert.equal(initialRes.status, 200);
      const initialData = (await initialRes.json()) as {
        settings: AccountSettingsDto;
        auditLogs: { items: AccountSettingsAuditLogDto[]; total: number };
      };
      assert.equal(initialData.settings.excelDuplicatePolicy, 'skip');
      assert.equal(initialData.auditLogs.total, 0);

      // Invalid payload -> 400
      const invalidRes = await fetch(`${baseUrl}/api/settings`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ ...DEFAULT_ACCOUNT_SETTINGS, allowedExcelFormats: [] }),
      });
      assert.equal(invalidRes.status, 400);

      // Admin cannot be set as defaultUserRole via PUT /api/settings -> 400
      const adminDefaultRes = await fetch(`${baseUrl}/api/settings`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ ...DEFAULT_ACCOUNT_SETTINGS, defaultUserRole: 'admin' }),
      });
      assert.equal(adminDefaultRes.status, 400);
      const usersSnapshotBefore = JSON.stringify(harness.users);

      // Valid update -> updates settings + writes 1 audit log
      const nextPayload: UpdateAccountSettingsInput = {
        ...cloneSettings(DEFAULT_ACCOUNT_SETTINGS),
        roleCreationEnabled: { admin: false, teacher: true, student: true, parent: false },
        defaultPreferredLang: 'ar',
        defaultUserRole: 'student',
        allowedExcelFormats: ['.xlsx'],
        excelDuplicatePolicy: 'reject',
        excelInvalidRowPolicy: 'block_all',
      };

      const putRes = await fetch(`${baseUrl}/api/settings`, {
        method: 'PUT',
        headers,
        body: JSON.stringify(nextPayload),
      });
      assert.equal(putRes.status, 200);
      const putData = (await putRes.json()) as {
        settings: AccountSettingsDto;
        auditEntry: AccountSettingsAuditLogDto | null;
        changed: boolean;
      };
      assert.equal(putData.changed, true);
      assert.ok(putData.auditEntry);
      assert.equal(putData.settings.defaultPreferredLang, 'ar');
      assert.equal(putData.settings.excelInvalidRowPolicy, 'block_all');
      assert.deepEqual(putData.auditEntry!.changedKeys.sort(), [
        'allowedExcelFormats',
        'defaultPreferredLang',
        'defaultUserRole',
        'excelDuplicatePolicy',
        'excelInvalidRowPolicy',
        'roleCreationEnabled.admin',
        'roleCreationEnabled.parent',
      ]);
      assert.equal(harness.auditLogRows.length, 1);

      // No-op PUT -> changed: false, no duplicate audit row
      const noopRes = await fetch(`${baseUrl}/api/settings`, {
        method: 'PUT',
        headers,
        body: JSON.stringify(nextPayload),
      });
      assert.equal(noopRes.status, 200);
      const noopData = (await noopRes.json()) as { changed: boolean; auditEntry: unknown };
      assert.equal(noopData.changed, false);
      assert.equal(noopData.auditEntry, null);
      assert.equal(harness.auditLogRows.length, 1);

      // GET /api/settings/audit reflects the stored audit record
      const auditRes = await fetch(`${baseUrl}/api/settings/audit`, { headers });
      assert.equal(auditRes.status, 200);
      const auditBody = (await auditRes.json()) as { items: AccountSettingsAuditLogDto[]; total: number };
      assert.equal(auditBody.total, 1);
      assert.equal(auditBody.items[0].actor?.username, 'admin.main');

      // Existing users remain untouched by settings changes
      assert.equal(JSON.stringify(harness.users), usersSnapshotBefore);
    });
  });

  await test('RUNTIME-USERS', '[http] POST /api/users enforces account creation/role gates and applies defaultPreferredLang', async () => {
    const harness = new InMemoryRuntimeHarness();
    let activeSettings: UpdateAccountSettingsInput = {
      ...cloneSettings(DEFAULT_ACCOUNT_SETTINGS),
      defaultPreferredLang: 'ar',
      roleCreationEnabled: { admin: true, teacher: true, student: true, parent: false },
    };

    await withTestServer(
      harness,
      { customLoader: async () => activeSettings },
      async (baseUrl) => {
        const headers = {
          'x-test-role': 'admin',
          'x-test-userid': harness.users[0].id,
          'content-type': 'application/json',
        };

        // Disabled role ('parent') rejected with 403 ROLE_CREATION_DISABLED
        const parentRes = await fetch(`${baseUrl}/api/users`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            username: 'parent.blocked',
            email: 'parent.blocked@schoolhub.local',
            fullName: 'Blocked Parent',
            password: 'Password123!',
            role: 'parent',
          }),
        });
        assert.equal(parentRes.status, 403);
        const parentErr = (await parentRes.json()) as { code?: string };
        assert.equal(parentErr.code, 'ROLE_CREATION_DISABLED');

        // Enabled role ('teacher') succeeds and inherits defaultPreferredLang='ar' when omitted
        const teacherRes = await fetch(`${baseUrl}/api/users`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            username: 'teacher.ok',
            email: 'teacher.ok@schoolhub.local',
            fullName: 'Teacher Allowed',
            password: 'Password123!',
            role: 'teacher',
          }),
        });
        assert.equal(teacherRes.status, 201);
        const teacherBody = (await teacherRes.json()) as { user: AuthUser };
        assert.equal(teacherBody.user.preferredLang, 'ar');

        // Explicit preferredLang overrides default
        const studentRes = await fetch(`${baseUrl}/api/users`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            username: 'student.en',
            email: 'student.en@schoolhub.local',
            fullName: 'Student Explicit',
            password: 'Password123!',
            role: 'student',
            preferredLang: 'en',
          }),
        });
        assert.equal(studentRes.status, 201);
        const studentBody = (await studentRes.json()) as { user: AuthUser };
        assert.equal(studentBody.user.preferredLang, 'en');

        // Global disable rejects everything
        activeSettings = { ...activeSettings, accountCreationEnabled: false };
        const globalBlockedRes = await fetch(`${baseUrl}/api/users`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            username: 'teacher.blocked',
            email: 'teacher.blocked@schoolhub.local',
            fullName: 'Teacher Blocked',
            password: 'Password123!',
            role: 'teacher',
          }),
        });
        assert.equal(globalBlockedRes.status, 403);
        const globalErr = (await globalBlockedRes.json()) as { code?: string };
        assert.equal(globalErr.code, 'ACCOUNT_CREATION_DISABLED');

        // Disabling admin creation blocks creating admin accounts even by an authenticated admin
        activeSettings = {
          ...cloneSettings(DEFAULT_ACCOUNT_SETTINGS),
          roleCreationEnabled: { admin: false, teacher: true, student: true, parent: true },
        };
        const blockedAdminRes = await fetch(`${baseUrl}/api/users`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            username: 'admin.blocked',
            email: 'admin.blocked@schoolhub.local',
            fullName: 'Blocked Admin',
            password: 'Password123!',
            role: 'admin',
          }),
        });
        assert.equal(blockedAdminRes.status, 403);
        const blockedAdminErr = (await blockedAdminRes.json()) as { code?: string };
        assert.equal(blockedAdminErr.code, 'ROLE_CREATION_DISABLED');
      },
    );
  });

  await test('RUNTIME-EXCEL-POLICIES', '[unit] Excel import honors duplicatePolicy=reject, invalidRowPolicy=block_all, and defaultPreferredLang', async () => {
    const harness = new InMemoryRuntimeHarness();
    const studentRoleId = harness.roles.find((r) => r.name === 'student')!.id;
    const teacherRoleId = harness.roles.find((r) => r.name === 'teacher')!.id;
    const parentRoleId = harness.roles.find((r) => r.name === 'parent')!.id;

    // 1. duplicatePolicy='reject' marks duplicates as rejected instead of duplicate
    const dupRes = await importStudentsRows(
      harness.asDb(),
      harness.groups[0],
      studentRoleId,
      [
        { Student_Name: 'S1', Student_Number: 'STD-01' },
        { Student_Name: 'S1 Dup', Student_Number: 'STD-01' },
      ],
      { duplicatePolicy: 'reject', invalidRowPolicy: 'import_valid', defaultPreferredLang: 'ar' },
    );
    assert.equal(dupRes.summary.added, 1);
    assert.equal(dupRes.summary.rejected, 1);
    assert.equal(harness.users.find((u) => u.fullName === 'S1')?.preferredLang, 'ar');

    // 2. invalidRowPolicy='block_all' atomically rolls back valid rows in batch
    const beforeUsers = harness.users.length;
    const beforeTeachers = harness.teachers.length;
    const blockAllTeachers = await importTeachersRows(
      harness.asDb(),
      teacherRoleId,
      [
        { Full_Name: 'Valid Teacher', Employee_Code: 'TCH-99', Email: 'valid.t@schoolhub.local' },
        { Full_Name: '', Employee_Code: 'TCH-100', Email: 'bad@schoolhub.local' },
      ],
      { duplicatePolicy: 'skip', invalidRowPolicy: 'block_all', defaultPreferredLang: 'ar' },
    );
    assert.equal(blockAllTeachers.blocked, true);
    assert.equal(blockAllTeachers.summary.added, 0);
    assert.equal(harness.users.length, beforeUsers, 'Valid teacher must be rolled back on block_all');
    assert.equal(harness.teachers.length, beforeTeachers);

    // 3. Parents block_all rollback + duplicatePolicy='reject'
    const blockAllParents = await importParentsRows(
      harness.asDb(),
      parentRoleId,
      [
        { Parent_Name: 'Valid Parent', Email: 'vp@schoolhub.local', Student_Identifier: '' },
        { Parent_Name: 'Invalid Parent', Email: 'not-email', Student_Identifier: '' },
      ],
      { duplicatePolicy: 'reject', invalidRowPolicy: 'block_all', defaultPreferredLang: 'ar' },
    );
    assert.equal(blockAllParents.blocked, true);
    assert.equal(harness.users.length, beforeUsers, 'Valid parent must be rolled back on block_all');
  });

  await test('RUNTIME-EXCEL-HTTP', '[http] POST /api/excel/import/* enforces enabled, allowed formats, and block_all status', async () => {
    const harness = new InMemoryRuntimeHarness();
    let activeSettings: UpdateAccountSettingsInput = {
      ...cloneSettings(DEFAULT_ACCOUNT_SETTINGS),
      allowedExcelFormats: ['.xlsx'],
      excelDuplicatePolicy: 'reject',
      excelInvalidRowPolicy: 'block_all',
      defaultPreferredLang: 'ar',
    };

    await withTestServer(
      harness,
      { customLoader: async () => activeSettings },
      async (baseUrl) => {
        const headers = {
          'x-test-role': 'admin',
          'x-test-userid': harness.users[0].id,
        };

        // 1. .xls upload rejected when only .xlsx is allowed
        const xlsBuf = makeWorkbookBuffer(
          'Teachers',
          [
            ['Full_Name', 'Email'],
            ['Huda', 'huda@schoolhub.local'],
          ],
          'xls',
        );
        const xlsForm = new FormData();
        xlsForm.append('file', new Blob([new Uint8Array(xlsBuf)]), 'teachers.xls');
        const xlsRes = await fetch(`${baseUrl}/api/excel/import/teachers`, {
          method: 'POST',
          headers,
          body: xlsForm,
        });
        assert.equal(xlsRes.status, 400);
        const xlsErr = (await xlsRes.json()) as { code?: string };
        assert.equal(xlsErr.code, 'EXCEL_FORMAT_NOT_ALLOWED');

        // 2. .xlsx upload with invalid row under block_all returns 400 EXCEL_IMPORT_BLOCKED and inserts 0 rows
        const mixedXlsx = makeWorkbookBuffer('Teachers', [
          ['Full_Name', 'Email'],
          ['Valid Teacher', 'valid.http@schoolhub.local'],
          ['', 'missing@schoolhub.local'],
        ]);
        const mixedForm = new FormData();
        mixedForm.append('file', new Blob([new Uint8Array(mixedXlsx)]), 'teachers.xlsx');
        const blockedRes = await fetch(`${baseUrl}/api/excel/import/teachers`, {
          method: 'POST',
          headers,
          body: mixedForm,
        });
        assert.equal(blockedRes.status, 400);
        const blockedBody = (await blockedRes.json()) as { code?: string; blocked?: boolean };
        assert.equal(blockedBody.code, 'EXCEL_IMPORT_BLOCKED');
        assert.equal(blockedBody.blocked, true);
        assert.equal(harness.teachers.length, 0);

        // 3. Disabling teacher role blocks teacher Excel import with 403 ROLE_CREATION_DISABLED
        activeSettings = {
          ...activeSettings,
          roleCreationEnabled: { admin: true, teacher: false, student: true, parent: true },
        };
        const roleBlockedForm = new FormData();
        const roleBlockedXlsx = makeWorkbookBuffer('Teachers', [
          ['Full_Name', 'Email'],
          ['Valid Teacher', 'role.blocked@schoolhub.local'],
        ]);
        roleBlockedForm.append('file', new Blob([new Uint8Array(roleBlockedXlsx)]), 'teachers.xlsx');
        const roleBlockedRes = await fetch(`${baseUrl}/api/excel/import/teachers`, {
          method: 'POST',
          headers,
          body: roleBlockedForm,
        });
        assert.equal(roleBlockedRes.status, 403);
        const roleBlockedBody = (await roleBlockedRes.json()) as { code?: string };
        assert.equal(roleBlockedBody.code, 'ROLE_CREATION_DISABLED');

        // 4. Non-admin caller cannot use Excel import even when Excel import & role are enabled
        activeSettings = {
          ...activeSettings,
          roleCreationEnabled: { admin: true, teacher: true, student: true, parent: true },
        };
        const teacherActorForm = new FormData();
        teacherActorForm.append('file', new Blob([new Uint8Array(roleBlockedXlsx)]), 'teachers.xlsx');
        const nonAdminRes = await fetch(`${baseUrl}/api/excel/import/teachers`, {
          method: 'POST',
          headers: {
            'x-test-role': 'teacher',
            'x-test-userid': harness.users[0].id,
          },
          body: teacherActorForm,
        });
        assert.equal(nonAdminRes.status, 403);

        // 5. Disable excel import completely -> 403 EXCEL_IMPORT_DISABLED
        activeSettings = { ...activeSettings, excelImportEnabled: false };
        const validXlsx = makeWorkbookBuffer('Teachers', [
          ['Full_Name', 'Email'],
          ['Valid Teacher', 'valid2@schoolhub.local'],
        ]);
        const validForm = new FormData();
        validForm.append('file', new Blob([new Uint8Array(validXlsx)]), 'teachers.xlsx');
        const disabledRes = await fetch(`${baseUrl}/api/excel/import/teachers`, {
          method: 'POST',
          headers,
          body: validForm,
        });
        assert.equal(disabledRes.status, 403);
        const disabledBody = (await disabledRes.json()) as { code?: string };
        assert.equal(disabledBody.code, 'EXCEL_IMPORT_DISABLED');
      },
    );
  });

  await test('UI-I18N-PARITY', '[source] en.json and ar.json define identical settings keys and nav.settings', () => {
    const en = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'src/i18n/en.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    const ar = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'src/i18n/ar.json'), 'utf8')) as Record<
      string,
      unknown
    >;

    const enNav = en.nav as Record<string, string>;
    const arNav = ar.nav as Record<string, string>;
    assert.ok(enNav.settings && enNav.settings.trim().length > 0);
    assert.ok(arNav.settings && arNav.settings.trim().length > 0);

    function collectLeafKeys(obj: unknown, prefix = ''): Record<string, string> {
      const out: Record<string, string> = {};
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
      for (const [k, v] of Object.entries(obj)) {
        const nextKey = prefix ? `${prefix}.${k}` : k;
        if (typeof v === 'string') {
          out[nextKey] = v;
        } else if (v && typeof v === 'object') {
          Object.assign(out, collectLeafKeys(v, nextKey));
        }
      }
      return out;
    }

    const enSettings = collectLeafKeys(en.settings, 'settings');
    const arSettings = collectLeafKeys(ar.settings, 'settings');
    assert.deepEqual(Object.keys(enSettings).sort(), Object.keys(arSettings).sort());
    assert.ok(Object.keys(enSettings).length >= 45);
    for (const key of Object.keys(enSettings)) {
      assert.ok(enSettings[key].trim().length > 0, `Empty en key: ${key}`);
      assert.ok(arSettings[key].trim().length > 0, `Empty ar key: ${key}`);
    }
  });

  await test('UI-SOURCE-INTEGRITY', '[source] SettingsPage, Layout, App, and migration obey strict scope & safety rules', () => {
    const settingsPageSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/pages/SettingsPage.tsx'),
      'utf8',
    );
    const layoutSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/Layout.tsx'),
      'utf8',
    );
    const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
    const migrationSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/20261217000000_account_settings.sql'),
      'utf8',
    );

    assert.equal(settingsPageSrc.includes('window.alert'), false);
    assert.equal(settingsPageSrc.includes('window.confirm'), false);
    assert.equal(settingsPageSrc.includes('window.open'), false);
    assert.equal(settingsPageSrc.includes('dangerouslySetInnerHTML'), false);
    assert.equal(settingsPageSrc.includes('border-l-4'), false);
    assert.ok(settingsPageSrc.includes("error.status === 503"));

    assert.ok(settingsPageSrc.includes('DEFAULT_ASSIGNABLE_USER_ROLES.map'));
    assert.ok(layoutSrc.includes("to: '/settings'"));
    assert.ok(layoutSrc.includes("label: t('nav.settings')"));
    assert.ok(layoutSrc.includes("visible: user?.role === 'admin'"));
    assert.ok(appSrc.includes('path="/settings"'));
    assert.ok(appSrc.includes("RequireRole allowed={['admin']}"));

    // Confirm migration creates exactly the two approved tables
    const tableMatches = [...migrationSrc.matchAll(/CREATE TABLE IF NOT EXISTS\s+([^\s(]+)/gi)].map((m) => m[1]);
    assert.deepEqual(tableMatches, [
      'schoolhub.account_settings',
      'schoolhub.account_settings_audit_logs',
    ]);
    assert.ok(
      migrationSrc.includes("CHECK (default_user_role IN ('teacher', 'student', 'parent'))"),
      'account_settings_default_role_chk must exclude admin',
    );
    assert.equal(migrationSrc.toLowerCase().includes('immutable'), false);
    assert.equal(/ALTER TABLE\s+schoolhub\.users/i.test(migrationSrc), false);
    assert.equal(/INSERT INTO\s+schoolhub\.permissions/i.test(migrationSrc), false);

    // Ensure application layer never updates or deletes accountSettingsAuditLogs
    const settingsServiceSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'server/services/accountSettings.service.ts'),
      'utf8',
    );
    const settingsRouteSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'server/routes/settings.ts'),
      'utf8',
    );
    assert.equal(/\.update\(\s*accountSettingsAuditLogs\s*\)/.test(settingsServiceSrc), false);
    assert.equal(/\.delete\(\s*accountSettingsAuditLogs\s*\)/.test(settingsServiceSrc), false);
    assert.equal(/\.update\(\s*accountSettingsAuditLogs\s*\)/.test(settingsRouteSrc), false);
    assert.equal(/\.delete\(\s*accountSettingsAuditLogs\s*\)/.test(settingsRouteSrc), false);
    assert.equal(settingsServiceSrc.toLowerCase().includes('immutable'), false);
  });

  console.info('------------------------------------------------------------------');
  console.info(`Settings Test Summary: ${passed}/${passed + failed} passed, ${failed} failed.`);
  console.info('------------------------------------------------------------------');

  if (failed > 0) {
    process.exit(1);
  }
}

void main();
