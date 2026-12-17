import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { getTableName, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import express, { type NextFunction, type Request, type Response } from 'express';
import type { AppDatabase } from '../server/db.ts';
import { createAuthRouter } from '../server/routes/auth.ts';
import { createUsersRouter } from '../server/routes/users.ts';
import type { AuthUser, UserRole } from '../shared/schemas.ts';

type TableRow = Record<string, unknown>;

interface InMemoryStore {
  roles: TableRow[];
  users: TableRow[];
  sessions: TableRow[];
  groups: TableRow[];
  teachers: TableRow[];
  students: TableRow[];
  parent_students: TableRow[];
  permission_audit_logs: TableRow[];
}

const dialect = new PgDialect();

function getColName(col: unknown): { table: string; column: string } {
  const c = col as { name: string; table: Parameters<typeof getTableName>[0] };
  return {
    table: getTableName(c.table),
    column: c.name,
  };
}

function getRowField(
  joinedRow: Record<string, TableRow | null>,
  table: string,
  column: string,
): unknown {
  const tableRow = joinedRow[table];
  if (!tableRow) return null;
  if (column in tableRow) return tableRow[column];
  const camel = column.replace(/_([a-z])/g, (_, ch: string) => ch.toUpperCase());
  if (camel in tableRow) return tableRow[camel];
  return null;
}

function normalizeSqlValue(val: unknown): unknown {
  if (val instanceof Date) return val.toISOString();
  return val;
}

function evalSqlPredicate(
  sqlText: string,
  params: unknown[],
  joinedRow: Record<string, TableRow | null>,
): boolean {
  const expr = sqlText.trim();
  if (!expr) return true;

  interface Token {
    type:
      | 'lparen'
      | 'rparen'
      | 'comma'
      | 'and'
      | 'or'
      | 'eq'
      | 'neq'
      | 'in'
      | 'isNull'
      | 'lower'
      | 'ident'
      | 'param'
      | 'bool';
    value: string;
    paramIndex?: number;
  }

  const tokens: Token[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'lparen', value: '(' });
      i += 1;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen', value: ')' });
      i += 1;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'comma', value: ',' });
      i += 1;
      continue;
    }
    if (ch === '<' && expr[i + 1] === '>') {
      tokens.push({ type: 'neq', value: '<>' });
      i += 2;
      continue;
    }
    if (ch === '!' && expr[i + 1] === '=') {
      tokens.push({ type: 'neq', value: '!=' });
      i += 2;
      continue;
    }
    if (ch === '=') {
      tokens.push({ type: 'eq', value: '=' });
      i += 1;
      continue;
    }
    if (ch === '$') {
      const m = /^\$(\d+)/.exec(expr.slice(i));
      if (m) {
        tokens.push({ type: 'param', value: m[0], paramIndex: Number(m[1]) - 1 });
        i += m[0].length;
        continue;
      }
    }
    if (ch === '"') {
      let ident = '';
      while (
        i < expr.length &&
        (expr[i] === '"' || expr[i] === '.' || /[a-zA-Z0-9_]/.test(expr[i]))
      ) {
        ident += expr[i];
        i += 1;
      }
      tokens.push({ type: 'ident', value: ident.replaceAll('"', '') });
      continue;
    }
    const wordMatch = /^[a-zA-Z_][a-zA-Z0-9_]*/.exec(expr.slice(i));
    if (wordMatch) {
      const word = wordMatch[0].toLowerCase();
      i += wordMatch[0].length;
      if (word === 'and') {
        tokens.push({ type: 'and', value: 'and' });
      } else if (word === 'or') {
        tokens.push({ type: 'or', value: 'or' });
      } else if (word === 'in') {
        tokens.push({ type: 'in', value: 'in' });
      } else if (word === 'lower') {
        tokens.push({ type: 'lower', value: 'lower' });
      } else if (word === 'true' || word === 'false') {
        tokens.push({ type: 'bool', value: word });
      } else if (word === 'is') {
        const rest = expr.slice(i).trimStart().toLowerCase();
        if (rest.startsWith('null')) {
          const nullOffset = expr.slice(i).toLowerCase().indexOf('null') + 4;
          i += nullOffset;
          tokens.push({ type: 'isNull', value: 'is null' });
        }
      }
      continue;
    }
    i += 1;
  }

  let pos = 0;

  const parseOperand = (): unknown => {
    const tok = tokens[pos];
    if (!tok) return undefined;
    if (tok.type === 'lower') {
      pos += 1;
      if (tokens[pos]?.type === 'lparen') pos += 1;
      const inner = parseOperand();
      if (tokens[pos]?.type === 'rparen') pos += 1;
      return typeof inner === 'string' ? inner.toLowerCase() : inner;
    }
    if (tok.type === 'ident') {
      pos += 1;
      const parts = tok.value.split('.');
      const col = parts[parts.length - 1];
      const tbl = parts.length >= 2 ? parts[parts.length - 2] : Object.keys(joinedRow)[0];
      return normalizeSqlValue(getRowField(joinedRow, tbl, col));
    }
    if (tok.type === 'param') {
      pos += 1;
      return normalizeSqlValue(params[tok.paramIndex!]);
    }
    if (tok.type === 'bool') {
      pos += 1;
      return tok.value === 'true';
    }
    return undefined;
  };

  const parsePrimary = (): boolean => {
    const tok = tokens[pos];
    if (!tok) return true;
    if (tok.type === 'lparen') {
      pos += 1;
      const val = parseOr();
      if (tokens[pos]?.type === 'rparen') {
        pos += 1;
      }
      return val;
    }

    const leftVal = parseOperand();
    const op = tokens[pos];
    if (!op) {
      return Boolean(leftVal);
    }

    if (op.type === 'isNull') {
      pos += 1;
      return leftVal === null || leftVal === undefined;
    }

    if (op.type === 'eq') {
      pos += 1;
      const rightVal = parseOperand();
      return leftVal === rightVal;
    }

    if (op.type === 'neq') {
      pos += 1;
      const rightVal = parseOperand();
      return leftVal !== rightVal;
    }

    if (op.type === 'in') {
      pos += 1;
      if (tokens[pos]?.type === 'lparen') pos += 1;
      const listVals: unknown[] = [];
      while (tokens[pos] && tokens[pos].type !== 'rparen') {
        if (tokens[pos].type === 'comma') {
          pos += 1;
          continue;
        }
        listVals.push(parseOperand());
      }
      if (tokens[pos]?.type === 'rparen') pos += 1;
      return listVals.includes(leftVal);
    }

    return Boolean(leftVal);
  };

  const parseAnd = (): boolean => {
    let val = parsePrimary();
    while (tokens[pos]?.type === 'and') {
      pos += 1;
      const rhs = parsePrimary();
      val = val && rhs;
    }
    return val;
  };

  const parseOr = (): boolean => {
    let val = parseAnd();
    while (tokens[pos]?.type === 'or') {
      pos += 1;
      const rhs = parseAnd();
      val = val || rhs;
    }
    return val;
  };

  return parseOr();
}

function projectSelection(
  fields: Record<string, unknown> | undefined,
  joinedRow: Record<string, TableRow | null>,
  baseTable: string,
): TableRow {
  if (!fields) {
    return { ...(joinedRow[baseTable] ?? {}) };
  }
  const out: TableRow = {};
  for (const [alias, expr] of Object.entries(fields)) {
    if (expr && typeof expr === 'object' && 'name' in expr && 'table' in expr) {
      const { table, column } = getColName(expr);
      out[alias] = getRowField(joinedRow, table, column);
    } else if (expr && typeof expr === 'object' && 'queryChunks' in expr) {
      const q = dialect.sqlToQuery(expr as SQL);
      if (q.sql.toLowerCase().includes('count(')) {
        out[alias] = 1;
      } else {
        out[alias] = null;
      }
    } else {
      out[alias] = null;
    }
  }
  return out;
}

function isCountQuery(fields: Record<string, unknown> | undefined): boolean {
  if (!fields) return false;
  return Object.values(fields).some((expr) => {
    if (!expr || typeof expr !== 'object' || !('queryChunks' in expr)) return false;
    const q = dialect.sqlToQuery(expr as SQL);
    return q.sql.toLowerCase().includes('count(');
  });
}

function createMockDb(store: InMemoryStore): AppDatabase {
  const makeSelectChain = (fields?: Record<string, unknown>) => {
    let baseTable = '';
    const joins: Array<{ table: string; on: SQL; left: boolean }> = [];
    let whereSql: SQL | undefined;
    let limitNum: number | undefined;
    let offsetNum = 0;

    const executeSelect = async () => {
      const baseRows = (store[baseTable as keyof InMemoryStore] ?? []) as TableRow[];
      let joinedRows: Array<Record<string, TableRow | null>> = baseRows.map((r) => ({
        [baseTable]: r,
      }));

      for (const join of joins) {
        const compiledOn = dialect.sqlToQuery(join.on);
        const joinRows = (store[join.table as keyof InMemoryStore] ?? []) as TableRow[];
        const nextJoined: Array<Record<string, TableRow | null>> = [];

        for (const jr of joinedRows) {
          let matched = false;
          for (const candidate of joinRows) {
            const combined = { ...jr, [join.table]: candidate };
            if (evalSqlPredicate(compiledOn.sql, compiledOn.params, combined)) {
              nextJoined.push(combined);
              matched = true;
            }
          }
          if (!matched && join.left) {
            nextJoined.push({ ...jr, [join.table]: null });
          }
        }
        joinedRows = nextJoined;
      }

      if (whereSql) {
        const compiledWhere = dialect.sqlToQuery(whereSql);
        joinedRows = joinedRows.filter((jr) =>
          evalSqlPredicate(compiledWhere.sql, compiledWhere.params, jr),
        );
      }

      if (isCountQuery(fields)) {
        const alias = Object.keys(fields!)[0] ?? 'total';
        return [{ [alias]: joinedRows.length }];
      }

      const sliced = joinedRows.slice(
        offsetNum,
        limitNum !== undefined ? offsetNum + limitNum : undefined,
      );

      return sliced.map((jr) => projectSelection(fields, jr, baseTable));
    };

    const chain = {
      from(tbl: Parameters<typeof getTableName>[0]) {
        baseTable = getTableName(tbl);
        return chain;
      },
      innerJoin(tbl: Parameters<typeof getTableName>[0], on: SQL) {
        joins.push({ table: getTableName(tbl), on, left: false });
        return chain;
      },
      leftJoin(tbl: Parameters<typeof getTableName>[0], on: SQL) {
        joins.push({ table: getTableName(tbl), on, left: true });
        return chain;
      },
      where(cond: SQL | undefined) {
        whereSql = cond;
        return chain;
      },
      orderBy() {
        return chain;
      },
      limit(n: number) {
        limitNum = n;
        return chain;
      },
      offset(n: number) {
        offsetNum = n;
        return chain;
      },
      then<TResult1 = unknown, TResult2 = never>(
        onfulfilled?: ((value: unknown[]) => TResult1 | PromiseLike<TResult1>) | null,
        onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
      ) {
        return executeSelect().then(onfulfilled, onrejected);
      },
    };
    return chain;
  };

  let nextIdSeq = 1;
  const makeUuid = () => {
    const hex = String(nextIdSeq++).padStart(12, '0');
    return `99000000-0000-4000-8000-${hex}`;
  };

  const makeInsertChain = (tbl: Parameters<typeof getTableName>[0]) => {
    const tableName = getTableName(tbl) as keyof InMemoryStore;
    let payload: TableRow | TableRow[] = [];
    let returningFields: Record<string, unknown> | undefined;

    const executeInsert = async () => {
      const list = Array.isArray(payload) ? payload : [payload];
      const rows = store[tableName] as TableRow[];
      const inserted: TableRow[] = [];

      for (const item of list) {
        const record: TableRow = {
          id: makeUuid(),
          createdAt: new Date(),
          updatedAt: new Date(),
          ...item,
        };
        if (tableName === 'users') {
          const email = String(record.email ?? '').toLowerCase();
          if (rows.some((r) => String(r.email ?? '').toLowerCase() === email)) {
            const err = new Error('duplicate key value violates unique constraint') as Error & {
              code: string;
            };
            err.code = '23505';
            throw err;
          }
        }
        rows.push(record);
        inserted.push(record);
      }

      if (returningFields) {
        return inserted.map((r) => projectSelection(returningFields, { [tableName]: r }, tableName));
      }
      return inserted;
    };

    const chain = {
      values(vals: TableRow | TableRow[]) {
        payload = vals;
        return chain;
      },
      onConflictDoNothing() {
        return chain;
      },
      returning(fields?: Record<string, unknown>) {
        returningFields = fields;
        return chain;
      },
      then<TResult1 = unknown, TResult2 = never>(
        onfulfilled?: ((value: unknown[]) => TResult1 | PromiseLike<TResult1>) | null,
        onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
      ) {
        return executeInsert().then(onfulfilled, onrejected);
      },
    };
    return chain;
  };

  const makeUpdateChain = (tbl: Parameters<typeof getTableName>[0]) => {
    const tableName = getTableName(tbl) as keyof InMemoryStore;
    let patch: TableRow = {};
    let whereSql: SQL | undefined;
    let returningFields: Record<string, unknown> | undefined;

    const executeUpdate = async () => {
      const rows = store[tableName] as TableRow[];
      const compiled = whereSql ? dialect.sqlToQuery(whereSql) : null;
      const updatedRows: TableRow[] = [];

      for (const row of rows) {
        if (!compiled || evalSqlPredicate(compiled.sql, compiled.params, { [tableName]: row })) {
          if (tableName === 'users' && patch.email !== undefined) {
            const nextEmail = String(patch.email).toLowerCase();
            if (
              rows.some(
                (other) => other.id !== row.id && String(other.email ?? '').toLowerCase() === nextEmail,
              )
            ) {
              const err = new Error('duplicate key value violates unique constraint') as Error & {
                code: string;
              };
              err.code = '23505';
              throw err;
            }
          }
          Object.assign(row, patch);
          updatedRows.push(row);
        }
      }

      if (returningFields) {
        return updatedRows.map((r) =>
          projectSelection(returningFields, { [tableName]: r }, tableName),
        );
      }
      return updatedRows;
    };

    const chain = {
      set(vals: TableRow) {
        patch = vals;
        return chain;
      },
      where(cond: SQL) {
        whereSql = cond;
        return chain;
      },
      returning(fields?: Record<string, unknown>) {
        returningFields = fields;
        return chain;
      },
      then<TResult1 = unknown, TResult2 = never>(
        onfulfilled?: ((value: unknown[]) => TResult1 | PromiseLike<TResult1>) | null,
        onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
      ) {
        return executeUpdate().then(onfulfilled, onrejected);
      },
    };
    return chain;
  };

  const makeDeleteChain = (tbl: Parameters<typeof getTableName>[0]) => {
    const tableName = getTableName(tbl) as keyof InMemoryStore;
    let whereSql: SQL | undefined;
    let returningFields: Record<string, unknown> | undefined;

    const executeDelete = async () => {
      const rows = store[tableName] as TableRow[];
      const compiled = whereSql ? dialect.sqlToQuery(whereSql) : null;
      const kept: TableRow[] = [];
      const removed: TableRow[] = [];

      for (const row of rows) {
        if (!compiled || evalSqlPredicate(compiled.sql, compiled.params, { [tableName]: row })) {
          removed.push(row);
        } else {
          kept.push(row);
        }
      }

      store[tableName] = kept as never;
      if (returningFields) {
        return removed.map((r) => projectSelection(returningFields, { [tableName]: r }, tableName));
      }
      return removed;
    };

    const chain = {
      where(cond: SQL) {
        whereSql = cond;
        return chain;
      },
      returning(fields?: Record<string, unknown>) {
        returningFields = fields;
        return chain;
      },
      then<TResult1 = unknown, TResult2 = never>(
        onfulfilled?: ((value: unknown[]) => TResult1 | PromiseLike<TResult1>) | null,
        onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
      ) {
        return executeDelete().then(onfulfilled, onrejected);
      },
    };
    return chain;
  };

  interface MockDbShape {
    select: (fields?: Record<string, unknown>) => ReturnType<typeof makeSelectChain>;
    insert: (tbl: Parameters<typeof getTableName>[0]) => ReturnType<typeof makeInsertChain>;
    update: (tbl: Parameters<typeof getTableName>[0]) => ReturnType<typeof makeUpdateChain>;
    delete: (tbl: Parameters<typeof getTableName>[0]) => ReturnType<typeof makeDeleteChain>;
    transaction: <T>(fn: (tx: MockDbShape) => Promise<T>) => Promise<T>;
  }

  const dbObj: MockDbShape = {
    select: (fields?: Record<string, unknown>) => makeSelectChain(fields),
    insert: (tbl: Parameters<typeof getTableName>[0]) => makeInsertChain(tbl),
    update: (tbl: Parameters<typeof getTableName>[0]) => makeUpdateChain(tbl),
    delete: (tbl: Parameters<typeof getTableName>[0]) => makeDeleteChain(tbl),
    async transaction<T>(fn: (tx: MockDbShape) => Promise<T>): Promise<T> {
      const snapshot = structuredClone(store);
      try {
        return await fn(dbObj);
      } catch (error) {
        store.roles = snapshot.roles;
        store.users = snapshot.users;
        store.sessions = snapshot.sessions;
        store.groups = snapshot.groups;
        store.teachers = snapshot.teachers;
        store.students = snapshot.students;
        store.parent_students = snapshot.parent_students;
        store.permission_audit_logs = snapshot.permission_audit_logs;
        throw error;
      }
    },
  };

  return dbObj as unknown as AppDatabase;
}

const IDS = {
  roleAdmin: '10000000-0000-4000-8000-000000000001',
  roleTeacher: '10000000-0000-4000-8000-000000000002',
  roleStudent: '10000000-0000-4000-8000-000000000003',
  roleParent: '10000000-0000-4000-8000-000000000004',
  adminUser: '20000000-0000-4000-8000-000000000001',
  teacherUser: '20000000-0000-4000-8000-000000000002',
  studentUser: '20000000-0000-4000-8000-000000000003',
  parentUser: '20000000-0000-4000-8000-000000000004',
  teacherRec: '30000000-0000-4000-8000-000000000001',
  studentRec: '40000000-0000-4000-8000-000000000001',
  group1: '50000000-0000-4000-8000-000000000001',
  group2: '50000000-0000-4000-8000-000000000002',
  adminSess1: '60000000-0000-4000-8000-000000000001',
  teacherSess1: '60000000-0000-4000-8000-000000000002',
  teacherSess2: '60000000-0000-4000-8000-000000000003',
  studentSess1: '60000000-0000-4000-8000-000000000004',
  nonexistent: '99999999-0000-4000-8000-999999999999',
};

function createSeedStore(hashes: Record<string, string>): InMemoryStore {
  const now = new Date('2026-10-01T08:00:00.000Z');
  return {
    roles: [
      { id: IDS.roleAdmin, name: 'admin', description: 'Admin' },
      { id: IDS.roleTeacher, name: 'teacher', description: 'Teacher' },
      { id: IDS.roleStudent, name: 'student', description: 'Student' },
      { id: IDS.roleParent, name: 'parent', description: 'Parent' },
    ],
    users: [
      {
        id: IDS.adminUser,
        roleId: IDS.roleAdmin,
        username: 'admin',
        email: 'admin@schoolhub.local',
        passwordHash: hashes.admin,
        fullName: 'Layla Al-Mansoor',
        preferredLang: 'en',
        isActive: true,
        permissionVersion: 1,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: IDS.teacherUser,
        roleId: IDS.roleTeacher,
        username: 't.kareem',
        email: 'kareem@schoolhub.local',
        passwordHash: hashes.teacher,
        fullName: 'Kareem Haddad',
        preferredLang: 'en',
        isActive: true,
        permissionVersion: 1,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: IDS.studentUser,
        roleId: IDS.roleStudent,
        username: 's.nour',
        email: 'nour@schoolhub.local',
        passwordHash: hashes.student,
        fullName: 'Nour Al-Ali',
        preferredLang: 'ar',
        isActive: true,
        permissionVersion: 1,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: IDS.parentUser,
        roleId: IDS.roleParent,
        username: 'p.salma',
        email: 'salma@schoolhub.local',
        passwordHash: hashes.parent,
        fullName: 'Salma Al-Rashed',
        preferredLang: 'ar',
        isActive: true,
        permissionVersion: 1,
        createdAt: now,
        updatedAt: now,
      },
    ],
    sessions: [
      { id: IDS.adminSess1, userId: IDS.adminUser, tokenHash: 'h1', expiresAt: new Date(Date.now() + 86400_000) },
      { id: IDS.teacherSess1, userId: IDS.teacherUser, tokenHash: 'h2', expiresAt: new Date(Date.now() + 86400_000) },
      { id: IDS.teacherSess2, userId: IDS.teacherUser, tokenHash: 'h3', expiresAt: new Date(Date.now() + 86400_000) },
      { id: IDS.studentSess1, userId: IDS.studentUser, tokenHash: 'h4', expiresAt: new Date(Date.now() + 86400_000) },
    ],
    groups: [
      {
        id: IDS.group1,
        name: 'Grade 10 - A',
        gradeLevel: 'Grade 10',
        academicYear: '2026-2027',
        deletedAt: null,
      },
      {
        id: IDS.group2,
        name: 'Grade 10 - B',
        gradeLevel: 'Grade 10',
        academicYear: '2026-2027',
        deletedAt: null,
      },
    ],
    teachers: [
      {
        id: IDS.teacherRec,
        userId: IDS.teacherUser,
        employeeCode: 'TCH-101',
        specialization: 'Mathematics',
        phone: '+971 50 555 0101',
        createdAt: now,
      },
    ],
    students: [
      {
        id: IDS.studentRec,
        userId: IDS.studentUser,
        groupId: IDS.group1,
        studentCode: 'STD-1001',
        dateOfBirth: '2010-04-12',
        createdAt: now,
      },
    ],
    parent_students: [],
    permission_audit_logs: [],
  };
}

async function apiReq(
  baseUrl: string,
  method: string,
  pathStr: string,
  actor?: { id: string; role: UserRole; sessionId?: string },
  body?: unknown,
): Promise<{ status: number; data: Record<string, unknown>; rawText: string }> {
  const headers: Record<string, string> = {};
  if (actor) {
    headers['x-test-user-id'] = actor.id;
    headers['x-test-role'] = actor.role;
    if (actor.sessionId) {
      headers['x-test-session-id'] = actor.sessionId;
    }
  }
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
  }
  const res = await fetch(`${baseUrl}${pathStr}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const rawText = await res.text();
  return {
    status: res.status,
    data: rawText ? (JSON.parse(rawText) as Record<string, unknown>) : {},
    rawText,
  };
}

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
  const hashes = {
    admin: await bcrypt.hash('AdminPass123!', 10),
    teacher: await bcrypt.hash('TeacherPass123!', 10),
    student: await bcrypt.hash('StudentPass123!', 10),
    parent: await bcrypt.hash('ParentPass123!', 10),
  };

  const store = createSeedStore(hashes);
  const db = createMockDb(store);

  const app = express();
  app.use(express.json());
  app.use((req: Request, _res: Response, next: NextFunction) => {
    const uid = req.headers['x-test-user-id'];
    const role = req.headers['x-test-role'];
    const sid = req.headers['x-test-session-id'];
    if (typeof uid === 'string' && typeof role === 'string') {
      const userRow = store.users.find((u) => u.id === uid);
      req.authUser = {
        id: uid,
        username: String(userRow?.username ?? `user_${role}`),
        email: String(userRow?.email ?? `${role}@schoolhub.local`),
        fullName: String(userRow?.fullName ?? `Test ${role}`),
        role: role as UserRole,
        preferredLang: (userRow?.preferredLang === 'ar' ? 'ar' : 'en') as AuthUser['preferredLang'],
        isActive: Boolean(userRow?.isActive ?? true),
        createdAt: new Date().toISOString(),
      };
      if (typeof sid === 'string') {
        req.sessionId = sid;
      }
    }
    next();
  });

  app.use('/api/auth', createAuthRouter(() => db));
  app.use('/api/users', createUsersRouter(() => db));

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const admin = { id: IDS.adminUser, role: 'admin' as const, sessionId: IDS.adminSess1 };
    const teacher = { id: IDS.teacherUser, role: 'teacher' as const, sessionId: IDS.teacherSess1 };
    const student = { id: IDS.studentUser, role: 'student' as const, sessionId: IDS.studentSess1 };
    const parent = { id: IDS.parentUser, role: 'parent' as const };

    await test('ACCT-01', '[http] Unauthenticated requests to account & admin endpoints return 401', async () => {
      assert.equal((await apiReq(baseUrl, 'GET', '/api/auth/account')).status, 401);
      assert.equal((await apiReq(baseUrl, 'PATCH', '/api/auth/email', undefined, { email: 'x@y.com' })).status, 401);
      assert.equal(
        (await apiReq(baseUrl, 'PATCH', '/api/auth/password', undefined, { currentPassword: 'a', newPassword: 'b' })).status,
        401,
      );
      assert.equal((await apiReq(baseUrl, 'PATCH', `/api/users/${IDS.teacherUser}`, undefined, { fullName: 'X' })).status, 401);
      assert.equal((await apiReq(baseUrl, 'PATCH', `/api/users/${IDS.teacherUser}/password`, undefined, { newPassword: 'NewPassword123!' })).status, 401);
    });

    await test('ACCT-02', '[http] Non-admin roles (teacher/student/parent) view own account details cleanly without passwordHash', async () => {
      const tRes = await apiReq(baseUrl, 'GET', '/api/auth/account', teacher);
      assert.equal(tRes.status, 200);
      assert.ok(!tRes.rawText.includes('passwordHash'));
      assert.ok(!tRes.rawText.includes('password_hash'));
      const tAcc = tRes.data.account as Record<string, unknown>;
      assert.equal(tAcc.email, 'kareem@schoolhub.local');
      assert.equal((tAcc.teacherProfile as Record<string, unknown>).employeeCode, 'TCH-101');
      assert.equal((tAcc.teacherProfile as Record<string, unknown>).phone, '+971 50 555 0101');

      const sRes = await apiReq(baseUrl, 'GET', '/api/auth/account', student);
      assert.equal(sRes.status, 200);
      const sAcc = sRes.data.account as Record<string, unknown>;
      assert.equal((sAcc.studentProfile as Record<string, unknown>).studentCode, 'STD-1001');
      assert.equal((sAcc.studentProfile as Record<string, unknown>).groupName, 'Grade 10 - A');

      const pRes = await apiReq(baseUrl, 'GET', '/api/auth/account', parent);
      assert.equal(pRes.status, 200);
      assert.equal((pRes.data.account as Record<string, unknown>).emailVerificationSupported, false);
    });

    await test('ACCT-03', '[http] Regular users receive 403 trying to view, edit, or reset password for another user', async () => {
      for (const actor of [teacher, student, parent]) {
        assert.equal((await apiReq(baseUrl, 'GET', `/api/users/${IDS.studentUser}`, actor)).status, 403);
        assert.equal(
          (await apiReq(baseUrl, 'PATCH', `/api/users/${IDS.studentUser}`, actor, { fullName: 'Hacked Name' })).status,
          403,
        );
        assert.equal(
          (await apiReq(baseUrl, 'PATCH', `/api/users/${IDS.studentUser}/password`, actor, { newPassword: 'NewPassword123!' })).status,
          403,
        );
        assert.equal(
          (await apiReq(baseUrl, 'PATCH', `/api/users/${IDS.studentUser}/status`, actor, { isActive: false })).status,
          403,
        );
      }
    });

    await test('ACCT-04', '[http] Regular user can change own email and rejects invalid or duplicate email', async () => {
      const badFormat = await apiReq(baseUrl, 'PATCH', '/api/auth/email', parent, { email: 'not-an-email' });
      assert.equal(badFormat.status, 400);

      const dupEmail = await apiReq(baseUrl, 'PATCH', '/api/auth/email', parent, {
        email: 'KAREEM@schoolhub.local',
      });
      assert.equal(dupEmail.status, 409);

      const okRes = await apiReq(baseUrl, 'PATCH', '/api/auth/email', parent, {
        email: 'salma.new@schoolhub.local',
      });
      assert.equal(okRes.status, 200);
      assert.equal((okRes.data.user as Record<string, unknown>).email, 'salma.new@schoolhub.local');
      assert.equal(okRes.data.changed, true);

      const otherUser = store.users.find((u) => u.id === IDS.teacherUser)!;
      assert.equal(otherUser.email, 'kareem@schoolhub.local');
    });

    await test('ACCT-05', '[http] Self password change requires correct current password, hashes with bcrypt, revokes other sessions, and never exposes password', async () => {
      const wrongCur = await apiReq(baseUrl, 'PATCH', '/api/auth/password', teacher, {
        currentPassword: 'WrongPassword123!',
        newPassword: 'TeacherNewPass456!',
      });
      assert.equal(wrongCur.status, 400);

      const samePass = await apiReq(baseUrl, 'PATCH', '/api/auth/password', teacher, {
        currentPassword: 'TeacherPass123!',
        newPassword: 'TeacherPass123!',
      });
      assert.equal(samePass.status, 400);

      const shortPass = await apiReq(baseUrl, 'PATCH', '/api/auth/password', teacher, {
        currentPassword: 'TeacherPass123!',
        newPassword: '123',
      });
      assert.equal(shortPass.status, 400);

      const okPass = await apiReq(baseUrl, 'PATCH', '/api/auth/password', teacher, {
        currentPassword: 'TeacherPass123!',
        newPassword: 'TeacherNewPass456!',
      });
      assert.equal(okPass.status, 200);
      assert.ok(!okPass.rawText.includes('TeacherNewPass456!'));

      const tRow = store.users.find((u) => u.id === IDS.teacherUser)!;
      assert.equal(await bcrypt.compare('TeacherNewPass456!', String(tRow.passwordHash)), true);
      assert.equal(await bcrypt.compare('TeacherPass123!', String(tRow.passwordHash)), false);

      const remainingTeacherSessions = store.sessions.filter((s) => s.userId === IDS.teacherUser);
      assert.equal(remainingTeacherSessions.length, 1);
      assert.equal(remainingTeacherSessions[0].id, IDS.teacherSess1);
    });

    await test('ACCT-06', '[http] Admin can edit other users (name, email, role profiles) and updates are audited without sensitive values', async () => {
      const dupRes = await apiReq(baseUrl, 'PATCH', `/api/users/${IDS.teacherUser}`, admin, {
        email: 'admin@schoolhub.local',
      });
      assert.equal(dupRes.status, 409);

      const editTeacher = await apiReq(baseUrl, 'PATCH', `/api/users/${IDS.teacherUser}`, admin, {
        fullName: 'Kareem Haddad Updated',
        email: 'kareem.updated@schoolhub.local',
        phone: '+971 50 999 0000',
        specialization: 'Applied Mathematics',
        employeeCode: 'tch-202',
      });
      assert.equal(editTeacher.status, 200);
      assert.ok(!editTeacher.rawText.includes('passwordHash'));
      const updatedTeacher = editTeacher.data.user as Record<string, unknown>;
      assert.equal(updatedTeacher.fullName, 'Kareem Haddad Updated');
      assert.equal(updatedTeacher.email, 'kareem.updated@schoolhub.local');
      assert.equal((updatedTeacher.teacherProfile as Record<string, unknown>).phone, '+971 50 999 0000');
      assert.equal((updatedTeacher.teacherProfile as Record<string, unknown>).employeeCode, 'TCH-202');

      const editStudent = await apiReq(baseUrl, 'PATCH', `/api/users/${IDS.studentUser}`, admin, {
        fullName: 'Nour Al-Ali Updated',
        studentCode: 'std-2002',
        dateOfBirth: '2010-05-20',
        groupId: IDS.group2,
      });
      assert.equal(editStudent.status, 200);
      const updatedStudent = editStudent.data.user as Record<string, unknown>;
      assert.equal((updatedStudent.studentProfile as Record<string, unknown>).groupId, IDS.group2);
      assert.equal((updatedStudent.studentProfile as Record<string, unknown>).groupName, 'Grade 10 - B');

      assert.equal(store.permission_audit_logs.length, 2);
      const firstAudit = store.permission_audit_logs[0];
      assert.equal(firstAudit.actorId, IDS.adminUser);
      assert.equal(firstAudit.targetUserId, IDS.teacherUser);
      assert.equal(firstAudit.action, 'ADMIN_USER_UPDATED');
      const details = firstAudit.details as { changedFields: string[] };
      assert.ok(details.changedFields.includes('email'));
      assert.ok(details.changedFields.includes('phone'));
      const auditJson = JSON.stringify(store.permission_audit_logs);
      assert.ok(!auditJson.includes('passwordHash'));
      assert.ok(!auditJson.includes('TeacherNewPass456!'));
      assert.ok(!auditJson.includes('+971 50 999 0000'));
    });

    await test('ACCT-07', '[http] Admin can reset another user password (revoking sessions + audited), and must supply currentPassword for own password', async () => {
      const beforeAuditCount = store.permission_audit_logs.length;

      const resetStudent = await apiReq(
        baseUrl,
        'PATCH',
        `/api/users/${IDS.studentUser}/password`,
        admin,
        { newPassword: 'StudentReset999!' },
      );
      assert.equal(resetStudent.status, 200);
      assert.ok(!resetStudent.rawText.includes('StudentReset999!'));

      const sRow = store.users.find((u) => u.id === IDS.studentUser)!;
      assert.equal(await bcrypt.compare('StudentReset999!', String(sRow.passwordHash)), true);
      assert.equal(store.sessions.filter((s) => s.userId === IDS.studentUser).length, 0);

      assert.equal(store.permission_audit_logs.length, beforeAuditCount + 1);
      const resetAudit = store.permission_audit_logs[store.permission_audit_logs.length - 1];
      assert.equal(resetAudit.action, 'ADMIN_PASSWORD_RESET');
      assert.equal(resetAudit.actorId, IDS.adminUser);
      assert.equal(resetAudit.targetUserId, IDS.studentUser);
      assert.ok(!JSON.stringify(resetAudit).includes('StudentReset999!'));

      // Admin managing own account
      const selfEdit = await apiReq(baseUrl, 'PATCH', `/api/users/${IDS.adminUser}`, admin, {
        fullName: 'Layla Al-Mansoor Admin',
        email: 'layla.admin@schoolhub.local',
      });
      assert.equal(selfEdit.status, 200);
      assert.equal((selfEdit.data.user as Record<string, unknown>).email, 'layla.admin@schoolhub.local');

      // Admin self password change via /api/users/:id/password STILL requires currentPassword
      const adminSelfMissingCurrent = await apiReq(
        baseUrl,
        'PATCH',
        `/api/users/${IDS.adminUser}/password`,
        admin,
        { newPassword: 'AdminNewPass999!' },
      );
      assert.equal(adminSelfMissingCurrent.status, 400);

      const adminSelfWrongCurrent = await apiReq(
        baseUrl,
        'PATCH',
        `/api/users/${IDS.adminUser}/password`,
        admin,
        { currentPassword: 'WrongPassword!', newPassword: 'AdminNewPass999!' },
      );
      assert.equal(adminSelfWrongCurrent.status, 400);

      const adminSelfOk = await apiReq(
        baseUrl,
        'PATCH',
        `/api/users/${IDS.adminUser}/password`,
        admin,
        { currentPassword: 'AdminPass123!', newPassword: 'AdminNewPass999!' },
      );
      assert.equal(adminSelfOk.status, 200);
      const aRow = store.users.find((u) => u.id === IDS.adminUser)!;
      assert.equal(await bcrypt.compare('AdminNewPass999!', String(aRow.passwordHash)), true);
    });

    await test('ACCT-08', '[source] UI, routing, bilingual i18n parity, and untouched migration file integrity', () => {
      const appSrc = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
      const layoutSrc = fs.readFileSync(path.resolve('src/components/Layout.tsx'), 'utf8');
      const accountSrc = fs.readFileSync(path.resolve('src/pages/AccountPage.tsx'), 'utf8');
      const usersSrc = fs.readFileSync(path.resolve('src/pages/UsersPage.tsx'), 'utf8');
      const migrationSrc = fs.readFileSync(
        path.resolve('supabase/migrations/20261217000000_account_settings.sql'),
        'utf8',
      );

      assert.ok(appSrc.includes('/account'));
      assert.ok(appSrc.includes('<AccountPage />'));
      assert.ok(layoutSrc.includes("to: '/account'"));
      assert.ok(accountSrc.includes('/api/auth/account'));
      assert.ok(accountSrc.includes('/api/auth/email'));
      assert.ok(accountSrc.includes('/api/auth/password'));
      assert.ok(usersSrc.includes('/api/users/${id}/password'));
      assert.ok(migrationSrc.includes("WHEN jsonb_typeof(allowed_excel_formats) = 'array' THEN"));
      assert.ok(migrationSrc.includes("default_user_role IN ('teacher', 'student', 'parent')"));

      const en = JSON.parse(fs.readFileSync(path.resolve('src/i18n/en.json'), 'utf8')) as Record<string, unknown>;
      const ar = JSON.parse(fs.readFileSync(path.resolve('src/i18n/ar.json'), 'utf8')) as Record<string, unknown>;

      const flattenKeys = (obj: unknown, prefix = ''): string[] => {
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return [prefix];
        return Object.entries(obj as Record<string, unknown>).flatMap(([k, v]) =>
          flattenKeys(v, prefix ? `${prefix}.${k}` : k),
        );
      };

      const enKeys = flattenKeys(en.account, 'account').concat(flattenKeys((en.users as Record<string, unknown>).editModal, 'users.editModal'));
      const arKeys = flattenKeys(ar.account, 'account').concat(flattenKeys((ar.users as Record<string, unknown>).editModal, 'users.editModal'));
      assert.deepEqual(enKeys.sort(), arKeys.sort());
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  console.info(`\nAccount Management Verification: ${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    process.exit(1);
  }
}

void main();
