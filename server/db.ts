import fs from 'node:fs/promises';
import path from 'node:path';
import bcrypt from 'bcrypt';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { env } from './env.ts';
import { usersWithoutForcePasswordChange } from './lib/userSchemaCompat.ts';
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
  // Supabase Supavisor / Pooler sizing:
  // prepare: false & max_pipeline: 1 prevent protocol desync / hung ClientRead states in transaction pooling mode (port 6543)
  // fetch_types: false avoids extra type-discovery round-trips on pooler connections (schema uses built-in PG types only)
  // keep_alive: 30 detects dropped/half-open proxy sockets promptly; idle_timeout: 20 & max_lifetime: 1800 recycle stale slots
  const baseOptions = {
    ssl: 'require' as const,
    prepare: false,
    max_pipeline: 1,
    fetch_types: false,
    connect_timeout: 15,
    idle_timeout: 20,
    max_lifetime: 60 * 30,
    keep_alive: 30,
    max: 10,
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

export type SchemaMigrationCallSource = 'startup' | 'reconnect' | 'manual';

export interface SchemaMigrationPolicyInput {
  nodeEnv: string;
  hasDatabaseUrl: boolean;
  dbDetached: boolean;
  allowDevSchemaMigration: string | undefined;
  source: SchemaMigrationCallSource;
}

export type SchemaMigrationDenyReason =
  | 'STARTUP_AUTO_MIGRATION_DISABLED'
  | 'RECONNECT_AUTO_MIGRATION_DISABLED'
  | 'PRODUCTION_MIGRATION_FORBIDDEN'
  | 'NON_DEVELOPMENT_ENVIRONMENT'
  | 'EXPLICIT_MIGRATION_FLAG_REQUIRED'
  | 'DATABASE_NOT_CONFIGURED';

export type SchemaMigrationPolicyResult =
  | {
      allowed: true;
      reason: 'ALLOWED';
      message: string;
    }
  | {
      allowed: false;
      reason: SchemaMigrationDenyReason;
      message: string;
    };

export class SchemaMigrationPolicyError extends Error {
  readonly reason: SchemaMigrationDenyReason;

  constructor(reason: SchemaMigrationDenyReason, message: string) {
    super(message);
    this.name = 'SchemaMigrationPolicyError';
    this.reason = reason;
  }
}

export function evaluateSchemaMigrationPolicy(
  input: SchemaMigrationPolicyInput,
): SchemaMigrationPolicyResult {
  if (input.source === 'startup') {
    return {
      allowed: false,
      reason: 'STARTUP_AUTO_MIGRATION_DISABLED',
      message: 'Automatic schema migration during server startup is disabled.',
    };
  }

  if (input.source === 'reconnect') {
    return {
      allowed: false,
      reason: 'RECONNECT_AUTO_MIGRATION_DISABLED',
      message: 'Automatic schema migration during database reconnect is disabled.',
    };
  }

  if (input.nodeEnv === 'production') {
    return {
      allowed: false,
      reason: 'PRODUCTION_MIGRATION_FORBIDDEN',
      message: 'Schema migration execution from application code is forbidden in production.',
    };
  }

  if (input.nodeEnv !== 'development') {
    return {
      allowed: false,
      reason: 'NON_DEVELOPMENT_ENVIRONMENT',
      message: `Schema migration execution is forbidden when NODE_ENV="${input.nodeEnv}".`,
    };
  }

  if (String(input.allowDevSchemaMigration ?? '').trim().toLowerCase() !== 'true') {
    return {
      allowed: false,
      reason: 'EXPLICIT_MIGRATION_FLAG_REQUIRED',
      message:
        'Manual development schema migration requires ALLOW_DEV_SCHEMA_MIGRATION=true.',
    };
  }

  if (!input.hasDatabaseUrl || input.dbDetached) {
    return {
      allowed: false,
      reason: 'DATABASE_NOT_CONFIGURED',
      message: 'DATABASE_URL is not configured or database connection is detached.',
    };
  }

  return {
    allowed: true,
    reason: 'ALLOWED',
    message: 'Manual development schema migration explicitly authorized.',
  };
}

export type SchemaMigrationSqlClient = {
  <T extends object[] = Record<string, unknown>[]>(
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<T>;
  unsafe(query: string): Promise<unknown>;
};

export interface EnsureSchemaAppliedOptions {
  source?: SchemaMigrationCallSource;
  nodeEnv?: string;
  hasDatabaseUrl?: boolean;
  dbDetached?: boolean;
  allowDevSchemaMigration?: string | undefined;
  sqlClient?: SchemaMigrationSqlClient | null;
  readSqlFile?: (filePath: string) => Promise<string>;
}

export async function ensureSchemaApplied(
  options?: EnsureSchemaAppliedOptions,
): Promise<void> {
  const source = options?.source ?? 'manual';
  const nodeEnv = options?.nodeEnv ?? env.nodeEnv;
  const hasDatabaseUrl = options?.hasDatabaseUrl ?? Boolean(env.databaseUrl);
  const effectiveDetached = options?.dbDetached ?? dbDetached;
  const allowDevSchemaMigration =
    options && 'allowDevSchemaMigration' in options
      ? options.allowDevSchemaMigration
      : process.env.ALLOW_DEV_SCHEMA_MIGRATION;

  const policy = evaluateSchemaMigrationPolicy({
    nodeEnv,
    hasDatabaseUrl,
    dbDetached: effectiveDetached,
    allowDevSchemaMigration,
    source,
  });

  if (!policy.allowed) {
    throw new SchemaMigrationPolicyError(policy.reason, policy.message);
  }

  const sqlClient =
    options && 'sqlClient' in options
      ? options.sqlClient
      : (client as unknown as SchemaMigrationSqlClient | null);

  if (!sqlClient) {
    throw new SchemaMigrationPolicyError(
      'DATABASE_NOT_CONFIGURED',
      'Database SQL client is not initialized.',
    );
  }

  const readSqlFile =
    options?.readSqlFile ?? ((filePath: string) => fs.readFile(filePath, 'utf8'));

  const checkRows = await sqlClient<
    Array<{
      roles_tbl: string | null;
      users_tbl: string | null;
      jobs_tbl: string | null;
      edupage_sub_tbl: string | null;
      edupage_grades_tbl: string | null;
      edupage_invoices_tbl: string | null;
      edupage_canteen_tbl: string | null;
      edupage_pickups_tbl: string | null;
    }>
  >`
    SELECT
      to_regclass('schoolhub.roles')::text AS roles_tbl,
      to_regclass('schoolhub.users')::text AS users_tbl,
      to_regclass('schoolhub.background_jobs')::text AS jobs_tbl,
      to_regclass('schoolhub.teacher_substitutions')::text AS edupage_sub_tbl,
      to_regclass('schoolhub.student_grades')::text AS edupage_grades_tbl,
      to_regclass('schoolhub.school_invoices')::text AS edupage_invoices_tbl,
      to_regclass('schoolhub.canteen_items')::text AS edupage_canteen_tbl,
      to_regclass('schoolhub.student_pickups')::text AS edupage_pickups_tbl
  `;

  const row = checkRows[0];
  if (!row?.roles_tbl || !row?.users_tbl || !row?.jobs_tbl) {
    const schemaPath = path.resolve(process.cwd(), 'supabase', 'schema.sql');
    const schemaSql = await readSqlFile(schemaPath);
    await sqlClient.unsafe(schemaSql);
    console.info('[SchoolHub] Applied supabase/schema.sql to PostgreSQL database.');
    return;
  }

  if (
    !row.edupage_sub_tbl ||
    !row.edupage_grades_tbl ||
    !row.edupage_invoices_tbl ||
    !row.edupage_canteen_tbl ||
    !row.edupage_pickups_tbl
  ) {
    const migrationPath = path.resolve(
      process.cwd(),
      'supabase',
      'migrations',
      '20261218000000_edupage_modules.sql',
    );
    const migrationSql = await readSqlFile(migrationPath);
    await sqlClient.unsafe(migrationSql);
    console.info('[SchoolHub] Applied EduPage modules migration to PostgreSQL database.');
  }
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
  if (dbDetached || !dbInstance) {
    return;
  }

  await ensureBaseRoles();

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

    if (!env.adminPassword) {
      if (env.isProduction) {
        console.error(
          '[SchoolHub] ERROR: ADMIN_PASSWORD is required in production to create the initial administrator account (no admin exists in database).',
        );
        process.exit(1);
      }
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

    const passwordHash = await bcrypt.hash(env.adminPassword, 12);

    const inserted = await tx
      .insert(usersWithoutForcePasswordChange)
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
      .returning({ id: usersWithoutForcePasswordChange.id });

    return inserted.length > 0;
  });

  if (created) {
    console.info(`[SchoolHub] Initial administrator created for ${env.adminEmail}`);
  }
}
