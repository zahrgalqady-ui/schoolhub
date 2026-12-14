/**
 * SchoolHub R1 — Excel Import Repair Isolated Test Suite
 *
 * Tests the REAL production functions from `server/routes/excelImport.ts` and
 * `server/lib/excelTemplates.ts` against an isolated in-memory transactional
 * PostgreSQL harness that enforces:
 *   - Strict UUID syntax checks (throws PG 22P02 if a non-UUID hits a UUID column)
 *   - UNIQUE constraints (students.student_code, users.email, users.username,
 *     teachers.employee_code, parent_students(parent_user_id, student_id))
 *   - True atomic transaction rollback (full snapshot restore on error/commit fail)
 *
 * NO connection is made to Supabase or any production database.
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import * as XLSX from 'xlsx';
import type { AppDatabase } from '../server/db.ts';
import {
  MAX_EXCEL_IMPORT_ROWS,
  PARENTS_TEMPLATE_DEF,
  STUDENTS_TEMPLATE_DEF,
  TEACHERS_TEMPLATE_DEF,
  generateExcelTemplateBuffer,
  parseExcelWorkbookBuffer,
} from '../server/lib/excelTemplates.ts';
import {
  findStudentByIdentifier,
  formatSafeImportError,
  importParentsRows,
  importStudentsRows,
  importTeachersRows,
  isValidUuid,
  parseStudentIdentifiers,
} from '../server/routes/excelImport.ts';
import {
  parentStudents,
  students,
  teachers,
  users,
} from '../server/schema.ts';

// ---------------------------------------------------------------------------
// Minimal Drizzle-compatible In-Memory Transactional Harness
// ---------------------------------------------------------------------------

interface UserRow {
  id: string;
  roleId: string;
  username: string;
  email: string;
  fullName: string;
  passwordHash: string;
  preferredLang: string;
  isActive: boolean;
}

interface StudentRow {
  id: string;
  userId: string;
  groupId: string | null;
  studentCode: string;
  dateOfBirth: string | null;
}

interface TeacherRow {
  id: string;
  userId: string;
  employeeCode: string;
  specialization: string | null;
  phone: string | null;
}

interface ParentStudentRow {
  id: string;
  parentUserId: string;
  studentId: string;
  relationship: string;
}

interface DbSnapshot {
  users: UserRow[];
  students: StudentRow[];
  teachers: TeacherRow[];
  parentStudents: ParentStudentRow[];
}

function makePgError(code: string, message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = code;
  return err;
}

type Cond =
  | { type: 'eq'; table: string; col: string; val: unknown }
  | { type: 'or'; conds: Cond[] }
  | { type: 'and'; conds: Cond[] };

function extractColName(expr: unknown): { table: string; col: string } {
  const c = expr as { name?: string; table?: { [Symbol.toStringTag]?: string }; keyAsName?: boolean };
  const name = c?.name ?? '';
  const map: Record<string, string> = {
    id: 'id',
    role_id: 'roleId',
    username: 'username',
    email: 'email',
    full_name: 'fullName',
    student_code: 'studentCode',
    employee_code: 'employeeCode',
    parent_user_id: 'parentUserId',
    student_id: 'studentId',
  };
  return { table: '', col: map[name] ?? name };
}

function inspectCondition(drizzleExpr: unknown): Cond {
  const chunks = (drizzleExpr as { queryChunks?: unknown[] })?.queryChunks;
  if (!Array.isArray(chunks)) {
    return { type: 'and', conds: [] };
  }

  const rawSqlText = chunks
    .map((ch) => {
      if (ch && typeof ch === 'object' && 'value' in ch && !('encoder' in ch)) {
        const v = (ch as { value: unknown }).value;
        return Array.isArray(v) ? v.join('') : String(v);
      }
      return '';
    })
    .join('');

  if (/\bor\b/i.test(rawSqlText)) {
    const inner: Cond[] = [];
    for (const ch of chunks) {
      if (ch && typeof ch === 'object' && 'queryChunks' in ch) {
        inner.push(inspectCondition(ch));
      }
    }
    return { type: 'or', conds: inner };
  }

  if (/\band\b/i.test(rawSqlText)) {
    const inner: Cond[] = [];
    for (const ch of chunks) {
      if (ch && typeof ch === 'object' && 'queryChunks' in ch) {
        inner.push(inspectCondition(ch));
      }
    }
    return { type: 'and', conds: inner };
  }

  // Flatten single nested SQL chunk (Drizzle wraps `or`/`and` items in parens)
  const nestedSql = chunks.filter((c) => c && typeof c === 'object' && 'queryChunks' in c);
  if (nestedSql.length === 1) {
    return inspectCondition(nestedSql[0]);
  }

  let colObj: unknown = null;
  let paramObj: unknown = null;
  for (const ch of chunks) {
    if (ch && typeof ch === 'object' && 'name' in ch && 'columnType' in ch) {
      colObj = ch;
    } else if (ch && typeof ch === 'object' && 'value' in ch && 'encoder' in ch) {
      paramObj = (ch as { value: unknown }).value;
    }
  }
  const { col } = extractColName(colObj);
  return { type: 'eq', table: '', col, val: paramObj };
}

function evalCond(row: Record<string, unknown>, cond: Cond): boolean {
  if (cond.type === 'or') {
    return cond.conds.some((c) => evalCond(row, c));
  }
  if (cond.type === 'and') {
    return cond.conds.every((c) => evalCond(row, c));
  }
  if (cond.col === 'id' || cond.col === 'studentId' || cond.col === 'parentUserId') {
    if (typeof cond.val === 'string' && !isValidUuid(cond.val)) {
      throw makePgError('22P02', `invalid input syntax for type uuid: "${cond.val}"`);
    }
  }
  return row[cond.col] === cond.val;
}

class InMemoryExcelDbHarness {
  public users: UserRow[] = [];
  public students: StudentRow[] = [];
  public teachers: TeacherRow[] = [];
  public parentStudents: ParentStudentRow[] = [];

  public failOnParentLinkInsert = false;
  public failOnParentUserInsert = false;
  public failOnCommit = false;
  public studentIdQueriesWithNonUuid = 0;

  private snapshot(): DbSnapshot {
    return {
      users: this.users.map((r) => ({ ...r })),
      students: this.students.map((r) => ({ ...r })),
      teachers: this.teachers.map((r) => ({ ...r })),
      parentStudents: this.parentStudents.map((r) => ({ ...r })),
    };
  }

  private restore(snap: DbSnapshot): void {
    this.users = snap.users;
    this.students = snap.students;
    this.teachers = snap.teachers;
    this.parentStudents = snap.parentStudents;
  }

  private getTableRows(table: unknown): Array<Record<string, unknown>> {
    if (table === users) return this.users as unknown as Array<Record<string, unknown>>;
    if (table === students) return this.students as unknown as Array<Record<string, unknown>>;
    if (table === teachers) return this.teachers as unknown as Array<Record<string, unknown>>;
    if (table === parentStudents) return this.parentStudents as unknown as Array<Record<string, unknown>>;
    throw new Error('Unknown table in harness');
  }

  private makeClient() {
    const self = this;

    return {
      select(_fields?: unknown) {
        let tableRef: unknown = null;
        let condExpr: unknown = null;
        let limitNum = Infinity;

        const builder = {
          from(tbl: unknown) {
            tableRef = tbl;
            return builder;
          },
          where(expr: unknown) {
            condExpr = expr;
            return builder;
          },
          limit(n: number) {
            limitNum = n;
            return builder;
          },
          then(resolve: (rows: unknown[]) => void, reject: (err: unknown) => void) {
            try {
              const rows = self.getTableRows(tableRef);
              const cond = condExpr ? inspectCondition(condExpr) : null;

              const matches = cond
                ? rows.filter((row) => {
                    try {
                      return evalCond(row, cond);
                    } catch (err) {
                      if ((err as { code?: string }).code === '22P02') {
                        self.studentIdQueriesWithNonUuid += 1;
                      }
                      throw err;
                    }
                  })
                : rows;

              resolve(matches.slice(0, limitNum));
            } catch (err) {
              reject(err);
            }
          },
        };
        return builder;
      },

      insert(table: unknown) {
        let pendingValues: Record<string, unknown> | null = null;
        let ignoreConflict = false;

        const executeInsert = (): Array<Record<string, unknown>> => {
          const val = { ...(pendingValues ?? {}) };
          if (table === users) {
            if (self.failOnParentUserInsert) {
              throw new Error('Simulated parent user insert failure');
            }
            if (self.users.some((u) => u.email === val.email || u.username === val.username)) {
              if (ignoreConflict) return [];
              throw makePgError('23505', 'duplicate key value violates unique constraint');
            }
            const row: UserRow = {
              id: crypto.randomUUID(),
              roleId: String(val.roleId),
              username: String(val.username),
              email: String(val.email),
              fullName: String(val.fullName),
              passwordHash: String(val.passwordHash),
              preferredLang: String(val.preferredLang ?? 'ar'),
              isActive: Boolean(val.isActive ?? true),
            };
            self.users.push(row);
            return [row as unknown as Record<string, unknown>];
          }

          if (table === students) {
            if (self.students.some((s) => s.studentCode === val.studentCode || s.userId === val.userId)) {
              if (ignoreConflict) return [];
              throw makePgError('23505', 'duplicate student_code');
            }
            const row: StudentRow = {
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
              if (ignoreConflict) return [];
              throw makePgError('23505', 'duplicate employee_code');
            }
            const row: TeacherRow = {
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
            if (self.failOnParentLinkInsert) {
              throw new Error('Simulated parent_students insert failure');
            }
            const parentUserId = String(val.parentUserId);
            const studentId = String(val.studentId);
            if (!isValidUuid(parentUserId) || !isValidUuid(studentId)) {
              throw makePgError('22P02', 'invalid UUID passed to parent_students');
            }
            const exists = self.parentStudents.some(
              (ps) => ps.parentUserId === parentUserId && ps.studentId === studentId,
            );
            if (exists) {
              if (ignoreConflict) return [];
              throw makePgError('23505', 'parent_students_unique_idx');
            }
            const row: ParentStudentRow = {
              id: crypto.randomUUID(),
              parentUserId,
              studentId,
              relationship: String(val.relationship ?? 'parent'),
            };
            self.parentStudents.push(row);
            return [row as unknown as Record<string, unknown>];
          }

          throw new Error('Unknown insert table in harness');
        };

        const builder = {
          values(v: Record<string, unknown>) {
            pendingValues = v;
            return builder;
          },
          onConflictDoNothing() {
            ignoreConflict = true;
            return builder;
          },
          returning() {
            return Promise.resolve().then(() => executeInsert());
          },
          then(resolve: (res: unknown[]) => void, reject: (err: unknown) => void) {
            Promise.resolve()
              .then(() => executeInsert())
              .then(resolve, reject);
          },
        };
        return builder;
      },

      async transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
        const snap = self.snapshot();
        try {
          const result = await fn(self.makeClient());
          if (self.failOnCommit) {
            throw new Error('Simulated commit failure');
          }
          return result;
        } catch (err) {
          self.restore(snap);
          throw err;
        }
      },
    };
  }

  public asDb(): AppDatabase {
    return this.makeClient() as unknown as AppDatabase;
  }
}

// ---------------------------------------------------------------------------
// Test Runner
// ---------------------------------------------------------------------------

async function main() {
  let passed = 0;
  let failed = 0;

  async function test(name: string, fn: () => Promise<void> | void) {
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

  const groupId = crypto.randomUUID();
  const studentRoleId = crypto.randomUUID();
  const teacherRoleId = crypto.randomUUID();
  const parentRoleId = crypto.randomUUID();

  // --- 9.1 UUID & Identifier Tests ---
  await test('UUID-1: Look up student using valid studentCode without throwing 22P02', async () => {
    const harness = new InMemoryExcelDbHarness();
    const stuUserId = crypto.randomUUID();
    const stuId = crypto.randomUUID();
    harness.students.push({
      id: stuId,
      userId: stuUserId,
      groupId,
      studentCode: 'STD-1001',
      dateOfBirth: null,
    });

    const found = await findStudentByIdentifier(harness.asDb(), 'STD-1001');
    assert.ok(found, 'Student should be found by studentCode');
    assert.equal(found.id, stuId);
    assert.equal(found.studentCode, 'STD-1001');
    assert.equal(harness.studentIdQueriesWithNonUuid, 0, 'Non-UUID must never hit students.id');
  });

  await test('UUID-2: Look up student using valid UUID returns matching student', async () => {
    const harness = new InMemoryExcelDbHarness();
    const stuId = crypto.randomUUID();
    harness.students.push({
      id: stuId,
      userId: crypto.randomUUID(),
      groupId,
      studentCode: 'STD-2002',
      dateOfBirth: null,
    });

    const found = await findStudentByIdentifier(harness.asDb(), stuId);
    assert.ok(found);
    assert.equal(found.id, stuId);
  });

  await test('UUID-3: Create parent-student link uses student.id (UUID), never studentCode', async () => {
    const harness = new InMemoryExcelDbHarness();
    const stuId = crypto.randomUUID();
    harness.students.push({
      id: stuId,
      userId: crypto.randomUUID(),
      groupId,
      studentCode: 'STD-3003',
      dateOfBirth: null,
    });

    const result = await importParentsRows(harness.asDb(), parentRoleId, [
      {
        Parent_Name: 'Ali Father',
        Email: 'ali.father@schoolhub.local',
        Student_Identifier: 'STD-3003',
      },
    ]);

    assert.equal(result.summary.createdParents, 1);
    assert.equal(result.summary.createdLinks, 1);
    assert.equal(result.summary.missingStudents, 0);
    assert.equal(harness.parentStudents.length, 1);
    assert.equal(harness.parentStudents[0].studentId, stuId);
    assert.ok(isValidUuid(harness.parentStudents[0].studentId));
  });

  await test('UUID-4: Nonexistent student creates no relationship and emits warning', async () => {
    const harness = new InMemoryExcelDbHarness();
    const result = await importParentsRows(harness.asDb(), parentRoleId, [
      {
        Parent_Name: 'No Child Parent',
        Email: 'nochild@schoolhub.local',
        Student_Identifier: 'STD-DOES-NOT-EXIST',
      },
    ]);

    assert.equal(result.summary.createdParents, 1);
    assert.equal(result.summary.createdLinks, 0);
    assert.equal(result.summary.missingStudents, 1);
    assert.equal(harness.parentStudents.length, 0);
    assert.ok(result.details[0].warnings?.[0]?.includes('STD-DOES-NOT-EXIST'));
  });

  // --- 9.2 Relationship Tests ---
  await test('REL-1: Re-importing same parent-student link creates no duplicate & accurate counters', async () => {
    const harness = new InMemoryExcelDbHarness();
    const stuId = crypto.randomUUID();
    harness.students.push({
      id: stuId,
      userId: crypto.randomUUID(),
      groupId,
      studentCode: 'STD-4001',
      dateOfBirth: null,
    });

    const first = await importParentsRows(harness.asDb(), parentRoleId, [
      { Parent_Name: 'Parent A', Email: 'parent.a@schoolhub.local', Student_Identifier: 'STD-4001' },
    ]);
    assert.equal(first.summary.added, 1);
    assert.equal(first.summary.createdParents, 1);
    assert.equal(first.summary.createdLinks, 1);
    assert.equal(first.details[0].status, 'added');

    const second = await importParentsRows(harness.asDb(), parentRoleId, [
      { Parent_Name: 'Parent A', Email: 'parent.a@schoolhub.local', Student_Identifier: 'STD-4001' },
    ]);
    assert.equal(second.summary.added, 0);
    assert.equal(second.summary.duplicates, 1);
    assert.equal(second.summary.createdParents, 0);
    assert.equal(second.summary.existingParents, 1);
    assert.equal(second.summary.createdLinks, 0);
    assert.equal(second.summary.existingLinks, 1);
    assert.equal(second.details[0].status, 'duplicate');
    assert.equal(harness.parentStudents.length, 1);
  });

  await test('REL-2: One parent linked to multiple students (comma-separated & multi-row)', async () => {
    const harness = new InMemoryExcelDbHarness();
    const s1 = crypto.randomUUID();
    const s2 = crypto.randomUUID();
    const s3 = crypto.randomUUID();
    harness.students.push(
      { id: s1, userId: crypto.randomUUID(), groupId, studentCode: 'STD-M1', dateOfBirth: null },
      { id: s2, userId: crypto.randomUUID(), groupId, studentCode: 'STD-M2', dateOfBirth: null },
      { id: s3, userId: crypto.randomUUID(), groupId, studentCode: 'STD-M3', dateOfBirth: null },
    );

    const res = await importParentsRows(harness.asDb(), parentRoleId, [
      { Parent_Name: 'Multi Parent', Email: 'multi@schoolhub.local', Student_Identifier: 'STD-M1, STD-M2' },
      { Parent_Name: 'Multi Parent', Email: 'multi@schoolhub.local', Student_Identifier: 'STD-M3' },
    ]);

    assert.equal(res.summary.createdParents, 1);
    assert.equal(res.summary.existingParents, 1);
    assert.equal(res.summary.createdLinks, 3);
    assert.equal(harness.parentStudents.length, 3);
  });

  await test('REL-3: One student linked to multiple parents preserves all links', async () => {
    const harness = new InMemoryExcelDbHarness();
    const s1 = crypto.randomUUID();
    harness.students.push({
      id: s1,
      userId: crypto.randomUUID(),
      groupId,
      studentCode: 'STD-SHARED',
      dateOfBirth: null,
    });

    const res = await importParentsRows(harness.asDb(), parentRoleId, [
      { Parent_Name: 'Father', Email: 'father@schoolhub.local', Student_Identifier: 'STD-SHARED' },
      { Parent_Name: 'Mother', Email: 'mother@schoolhub.local', Student_Identifier: 'STD-SHARED' },
    ]);

    assert.equal(res.summary.createdParents, 2);
    assert.equal(res.summary.createdLinks, 2);
    assert.equal(harness.parentStudents.length, 2);
  });

  // --- 9.3 Transaction Rollback Tests (verify actual post-failure DB state) ---
  await test('TX-1: Parent link failure rolls back newly created parent user & counters stay 0', async () => {
    const harness = new InMemoryExcelDbHarness();
    harness.students.push({
      id: crypto.randomUUID(),
      userId: crypto.randomUUID(),
      groupId,
      studentCode: 'STD-TX1',
      dateOfBirth: null,
    });
    harness.failOnParentLinkInsert = true;

    const res = await importParentsRows(harness.asDb(), parentRoleId, [
      { Parent_Name: 'Rollback Parent', Email: 'rb@schoolhub.local', Student_Identifier: 'STD-TX1' },
    ]);

    assert.equal(res.summary.added, 0);
    assert.equal(res.summary.createdParents, 0);
    assert.equal(res.summary.createdLinks, 0);
    assert.equal(res.summary.rejected, 1);
    assert.equal(harness.users.length, 0, 'Parent user must be rolled back on link failure');
    assert.equal(harness.parentStudents.length, 0, 'No orphan link must remain');
    assert.equal(res.details[0].reason, 'Failed to save row due to a database error');
  });

  await test('TX-2: Parent creation failure leaves no partial data & rejected counter = 1', async () => {
    const harness = new InMemoryExcelDbHarness();
    harness.failOnParentUserInsert = true;

    const res = await importParentsRows(harness.asDb(), parentRoleId, [
      { Parent_Name: 'Bad Parent', Email: 'bad@schoolhub.local', Student_Identifier: '' },
    ]);

    assert.equal(res.summary.added, 0);
    assert.equal(res.summary.rejected, 1);
    assert.equal(harness.users.length, 0);
  });

  await test('TX-3: Commit failure rolls back state and does NOT report success counters', async () => {
    const harness = new InMemoryExcelDbHarness();
    harness.students.push({
      id: crypto.randomUUID(),
      userId: crypto.randomUUID(),
      groupId,
      studentCode: 'STD-COMMIT',
      dateOfBirth: null,
    });
    harness.failOnCommit = true;

    const res = await importParentsRows(harness.asDb(), parentRoleId, [
      { Parent_Name: 'Commit Fail', Email: 'cf@schoolhub.local', Student_Identifier: 'STD-COMMIT' },
    ]);

    assert.equal(res.summary.added, 0);
    assert.equal(res.summary.createdParents, 0);
    assert.equal(res.summary.createdLinks, 0);
    assert.equal(res.summary.rejected, 1);
    assert.equal(harness.users.length, 0, 'Rolled-back user must not exist after commit fail');
    assert.equal(harness.parentStudents.length, 0);
  });

  // --- 9.4 Student, Teacher & Validation Tests ---
  await test('VAL-1: Student import detects in-file and DB duplicates without raw error leakage', async () => {
    const harness = new InMemoryExcelDbHarness();
    const res = await importStudentsRows(
      harness.asDb(),
      { id: groupId, name: 'Grade 1-A' },
      studentRoleId,
      [
        { Student_Name: 'Student One', Student_Number: 'STD-100' },
        { Student_Name: 'Student One Dup', Student_Number: 'STD-100' },
        { Student_Name: '', Student_Number: 'STD-101' },
      ],
    );

    assert.equal(res.summary.total, 3);
    assert.equal(res.summary.added, 1);
    assert.equal(res.summary.duplicates, 1);
    assert.equal(res.summary.rejected, 1);
    assert.equal(harness.students.length, 1);
    assert.equal(harness.users.length, 1);
  });

  await test('VAL-2: Teacher import avoids username collisions when email prefixes match', async () => {
    const harness = new InMemoryExcelDbHarness();
    const res = await importTeachersRows(harness.asDb(), teacherRoleId, [
      { Full_Name: 'Teacher A', Employee_Code: 'TCH-01', Email: 'info@school-a.edu' },
      { Full_Name: 'Teacher B', Employee_Code: 'TCH-02', Email: 'info@school-b.edu' },
      { Full_Name: 'Bad Email', Employee_Code: 'TCH-03', Email: 'not-an-email' },
    ]);

    assert.equal(res.summary.added, 2);
    assert.equal(res.summary.rejected, 1);
    assert.equal(harness.users.length, 2);
    assert.notEqual(
      harness.users[0].username,
      harness.users[1].username,
      'Same email prefix must allocate distinct usernames',
    );
  });

  await test('VAL-3: parseStudentIdentifiers splits commas, trims, and deduplicates', () => {
    assert.deepEqual(parseStudentIdentifiers(' STD-1 , STD-2,STD-1 ,, '), ['STD-1', 'STD-2']);
    assert.deepEqual(parseStudentIdentifiers(''), []);
    assert.deepEqual(parseStudentIdentifiers(null), []);
  });

  await test('VAL-4: formatSafeImportError never leaks raw DB error text', () => {
    const msg = formatSafeImportError(new Error('SELECT * FROM secret_table password=abc'));
    assert.equal(msg, 'Failed to save row due to a database error');
    assert.equal(
      formatSafeImportError(makePgError('22P02', 'invalid uuid')),
      'Invalid identifier format',
    );
  });

  // --- 9.5 Template & Parser Regression Tests ---
  await test('REG-1: All 3 XLSX templates generate and parse cleanly', () => {
    for (const def of [STUDENTS_TEMPLATE_DEF, TEACHERS_TEMPLATE_DEF, PARENTS_TEMPLATE_DEF]) {
      const buf = generateExcelTemplateBuffer(def);
      const parsed = parseExcelWorkbookBuffer(buf);
      assert.equal(parsed.length, 1);
      for (const header of def.headers) {
        assert.ok(header in parsed[0], `Missing header ${header} in ${def.filename}`);
      }
    }
  });

  await test('REG-2: parseExcelWorkbookBuffer enforces max row limit', () => {
    const wb = XLSX.utils.book_new();
    const rows: unknown[][] = [['Student_Name', 'Student_Number']];
    for (let i = 0; i < 6; i += 1) {
      rows.push([`S${i}`, `STD-${i}`]);
    }
    const ws = XLSX.utils.aoa_to_sheet(rows);
    XLSX.utils.book_append_sheet(wb, ws, 'Students_Data');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;

    assert.throws(
      () => parseExcelWorkbookBuffer(buf, { maxRows: 5 }),
      /maximum allowed row limit/i,
    );
    assert.ok(MAX_EXCEL_IMPORT_ROWS >= 1000);
  });

  console.log('------------------------------------------------------------------');
  console.log(`R1 Excel Import Test Summary: ${passed}/${passed + failed} passed, ${failed} failed.`);
  console.log('------------------------------------------------------------------');
  if (failed > 0) {
    process.exitCode = 1;
  }
}

void main();
