import fs from 'node:fs/promises';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { env } from './env.ts';
import * as schema from './schema.ts';

export type AppDatabase = PostgresJsDatabase<typeof schema>;

export class DatabaseNotConfiguredError extends Error {
  constructor() {
    super('DATABASE_URL is not configured on the server.');
    this.name = 'DatabaseNotConfiguredError';
  }
}

declare global {
  // eslint-disable-next-line no-var
  var __schoolhubSql: postgres.Sql | undefined;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function createPgClient(databaseUrl: string): postgres.Sql {
  const baseOptions = {
    ssl: 'require' as const,
    prepare: false,
    connect_timeout: 15,
    idle_timeout: 20,
    max: 20,
  };

  const schemeIdx = databaseUrl.indexOf('://');
  if (schemeIdx !== -1) {
    const rest = databaseUrl.slice(schemeIdx + 3);
    const match = rest.match(
      /^([^:@/]+):(.*)@([a-zA-Z0-9.-]+)(?::(\d+))?\/([^?]+)(?:\?.*)?$/,
    );
    if (match) {
      const [, rawUser, rawPassword, host, rawPort, rawDatabase] = match;
      return postgres({
        ...baseOptions,
        host,
        port: rawPort ? Number(rawPort) : 5432,
        database: safeDecode(rawDatabase),
        username: safeDecode(rawUser),
        password: safeDecode(rawPassword),
      });
    }
  }

  return postgres(databaseUrl, baseOptions);
}

// In development, allow detaching DB connection for UI preview mode via DB_DISCONNECTED=true or toggle API.
// In production, database connectivity is always required.
let dbDetached = !env.isProduction && process.env.DB_DISCONNECTED === 'true';
let lastStartupDbReason: string | null = null;
let client: postgres.Sql | null = null;
let dbInstance: AppDatabase | null = null;

function ensureClientInitialized(): void {
  if (dbDetached || !env.databaseUrl) {
    return;
  }
  if (!client) {
    client = globalThis.__schoolhubSql ?? createPgClient(env.databaseUrl);
    if (!env.isProduction) {
      globalThis.__schoolhubSql = client;
    }
    dbInstance = drizzle(client, { schema });
  }
}

ensureClientInitialized();

export function getRawSqlClient(): postgres.Sql | null {
  ensureClientInitialized();
  return client;
}

export function isDbDetached(): boolean {
  return dbDetached;
}

export function getLastStartupDbReason(): string | null {
  return lastStartupDbReason;
}

export function setLastStartupDbReason(reason: string | null): void {
  lastStartupDbReason = reason;
}

export function getSafeDatabaseUrlHint(): string | null {
  const raw = env.databaseUrl;
  if (!raw) {
    return null;
  }
  const schemeIdx = raw.indexOf('://');
  if (schemeIdx === -1) {
    return 'DATABASE_URL is missing protocol (postgresql://).';
  }
  const rest = raw.slice(schemeIdx + 3);
  const match = rest.match(/^([^:@/]+):(.*)@([a-zA-Z0-9.-]+)(?::(\d+))?\/([^?]+)(?:\?.*)?$/);
  if (!match) {
    return 'DATABASE_URL format looks unusual; expected postgresql://user:password@host:port/database.';
  }
  const [, rawUser, rawPassword, host, port] = match;
  const hints: string[] = [];
  if (rawPassword.startsWith('[') && rawPassword.endsWith(']')) {
    hints.push('Password appears wrapped in [brackets]—remove the square brackets.');
  }
  if (/\s/.test(rawPassword)) {
    hints.push('Password contains whitespace.');
  }
  if (host.includes('pooler.supabase.com') && rawUser === 'postgres') {
    hints.push('Supabase pooler requires username "postgres.<project-ref>", not "postgres".');
  }
  if (host.startsWith('db.') && host.endsWith('.supabase.co')) {
    hints.push('Using direct host (db.*.supabase.co) with user "postgres"; verify your DB password in Supabase Project Settings -> Database, or switch to the Session pooler URI.');
  }
  if (port && port !== '5432' && port !== '6543') {
    hints.push(`Unexpected port ${port} (Supabase Session pooler uses 5432).`);
  }
  return hints.length > 0 ? hints.join(' ') : null;
}

export async function setDbDetached(detached: boolean): Promise<void> {
  if (env.isProduction) {
    return;
  }
  dbDetached = detached;
  if (detached) {
    if (client) {
      await client.end({ timeout: 2 }).catch(() => undefined);
    }
    client = null;
    dbInstance = null;
    globalThis.__schoolhubSql = undefined;
  } else {
    lastStartupDbReason = null;
    ensureClientInitialized();
  }
}

export function isDatabaseConfigured(): boolean {
  if (dbDetached) {
    return false;
  }
  ensureClientInitialized();
  return dbInstance !== null;
}

export function getDb(): AppDatabase {
  if (dbDetached || !env.databaseUrl) {
    throw new DatabaseNotConfiguredError();
  }
  ensureClientInitialized();
  if (!dbInstance) {
    throw new DatabaseNotConfiguredError();
  }
  return dbInstance;
}

export function formatDbError(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error);
  }
  const cause = (error as Error & { cause?: unknown }).cause;
  if (cause instanceof Error) {
    const pgErr = cause as Error & { code?: string; detail?: string };
    const codePart = pgErr.code ? ` [${pgErr.code}]` : '';
    const detailPart = pgErr.detail ? ` (${pgErr.detail})` : '';
    return `${cause.message}${codePart}${detailPart}`;
  }
  return error.message;
}

export function isDbConnectivityError(error: unknown): boolean {
  if (error instanceof DatabaseNotConfiguredError) {
    return true;
  }
  const errObj =
    typeof error === 'object' && error !== null
      ? (error as { code?: unknown; cause?: unknown })
      : null;
  const causeObj =
    errObj && typeof errObj.cause === 'object' && errObj.cause !== null
      ? (errObj.cause as { code?: unknown })
      : null;
  const code = String(causeObj?.code ?? errObj?.code ?? '');
  return [
    '28P01',
    '28000',
    '3D000',
    'ENOTFOUND',
    'EAI_AGAIN',
    'ECONNREFUSED',
    'ETIMEDOUT',
    'CONNECT_TIMEOUT',
    'XX000',
  ].includes(code);
}

export async function ensureSchemaApplied(): Promise<void> {
  if (dbDetached || !client) {
    return;
  }

  const checkRows = await client<
    Array<{ roles_tbl: string | null; users_tbl: string | null; jobs_tbl: string | null }>
  >`
    SELECT
      to_regclass('schoolhub.roles')::text AS roles_tbl,
      to_regclass('schoolhub.users')::text AS users_tbl,
      to_regclass('schoolhub.background_jobs')::text AS jobs_tbl
  `;

  const row = checkRows[0];
  if (row?.roles_tbl && row?.users_tbl && row?.jobs_tbl) {
    return;
  }

  const schemaPath = path.resolve(process.cwd(), 'supabase', 'schema.sql');
  const schemaSql = await fs.readFile(schemaPath, 'utf8');
  await client.unsafe(schemaSql);
  console.info('[SchoolHub] Applied supabase/schema.sql to PostgreSQL database.');
}

export async function ensureBaseRoles(): Promise<void> {
  if (dbDetached || !dbInstance) {
    return;
  }

  const defaultRoles = [
    { name: 'admin', description: 'School administrator with full system access' },
    { name: 'teacher', description: 'Instructor managing lessons, attendance, and messages' },
    { name: 'student', description: 'Student viewing group timetable, homework, and messages' },
    { name: 'parent', description: 'Parent with read-only access to linked children' },
  ];

  await dbInstance
    .insert(schema.roles)
    .values(defaultRoles)
    .onConflictDoNothing({ target: schema.roles.name });
}

export const BOOTSTRAP_ADMIN_LOCK_ID = 724910384;

export async function ensureInitialAdminFromEnv(): Promise<void> {
  if (dbDetached || !dbInstance || !env.adminPassword) {
    return;
  }

  await ensureBaseRoles();

  const passwordHash = await bcrypt.hash(env.adminPassword, 12);

  const created = await dbInstance.transaction(async (tx) => {
    // Share the exact same transaction-scoped advisory lock as POST /api/auth/bootstrap-admin
    // so concurrent startup/reconnect and HTTP bootstrap cannot both create an initial admin.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${BOOTSTRAP_ADMIN_LOCK_ID})`);

    const existingAdmins = await tx
      .select({ id: schema.users.id })
      .from(schema.users)
      .innerJoin(schema.roles, eq(schema.users.roleId, schema.roles.id))
      .where(and(eq(schema.roles.name, 'admin'), sql`true`))
      .limit(1);

    if (existingAdmins.length > 0) {
      return false;
    }

    const [adminRole] = await tx
      .select({ id: schema.roles.id })
      .from(schema.roles)
      .where(eq(schema.roles.name, 'admin'))
      .limit(1);

    if (!adminRole) {
      return false;
    }

    const inserted = await tx
      .insert(schema.users)
      .values({
        roleId: adminRole.id,
        username: env.adminUsername,
        email: env.adminEmail,
        passwordHash,
        fullName: 'System Administrator',
        preferredLang: 'en',
        isActive: true,
      })
      .onConflictDoNothing()
      .returning({ id: schema.users.id });

    return inserted.length > 0;
  });

  if (created) {
    console.info(`[SchoolHub] Initial administrator created for ${env.adminEmail}`);
  }
}
