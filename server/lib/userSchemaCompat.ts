import { sql } from 'drizzle-orm';
import { boolean, integer, text, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import type { AppDatabase } from '../db.ts';
import { roles, schoolhubSchema } from '../schema.ts';
import { getPgErrorCode } from './pgErrors.ts';

/**
 * Insert-compatible projection of schoolhub.users that omits `force_password_change`
 * so Drizzle does not emit `"force_password_change"` in INSERT column lists
 * (which causes PG 42703 if the column is absent; when present, PG DEFAULT false applies).
 */
export const usersWithoutForcePasswordChange = schoolhubSchema.table('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  roleId: uuid('role_id')
    .notNull()
    .references(() => roles.id, { onDelete: 'restrict' }),
  username: varchar('username', { length: 64 }).notNull(),
  email: varchar('email', { length: 255 }).notNull(),
  passwordHash: text('password_hash').notNull(),
  fullName: varchar('full_name', { length: 150 }).notNull(),
  preferredLang: varchar('preferred_lang', { length: 5 }).default('en').notNull(),
  isActive: boolean('is_active').default(true).notNull(),
  permissionVersion: integer('permission_version').default(1).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
});

const MISSING_COLUMN_RETRY_TTL_MS = 30_000;

let cachedHasColumn: boolean | null = null;
let cachedAt = 0;
let inFlightCheck: Promise<boolean> | null = null;
let warnedMissingColumn = false;

function extractErrorMessages(error: unknown): string {
  const parts: string[] = [];
  if (error instanceof Error) {
    parts.push(error.message);
    const cause = (error as Error & { cause?: unknown }).cause;
    if (cause instanceof Error) {
      parts.push(cause.message);
    } else if (typeof cause === 'string') {
      parts.push(cause);
    }
  } else {
    parts.push(String(error));
  }
  return parts.join(' ').toLowerCase();
}

export function isMissingForcePasswordChangeColumnError(error: unknown): boolean {
  if (getPgErrorCode(error) !== '42703') {
    return false;
  }
  return extractErrorMessages(error).includes('force_password_change');
}

function logMissingColumnWarningOnce(): void {
  if (warnedMissingColumn) {
    return;
  }
  warnedMissingColumn = true;
  console.warn(
    '[SchoolHub] Column schoolhub.users.force_password_change does not exist in the connected database. Continuing with forcePasswordChange=false until migration 20261219000000_force_password_change.sql is applied to this DATABASE_URL.',
  );
}

export function markForcePasswordChangeColumnMissing(): void {
  cachedHasColumn = false;
  cachedAt = Date.now();
  logMissingColumnWarningOnce();
}

export async function hasForcePasswordChangeColumn(db: AppDatabase): Promise<boolean> {
  if (cachedHasColumn === true) {
    return true;
  }

  if (cachedHasColumn === false && Date.now() - cachedAt < MISSING_COLUMN_RETRY_TTL_MS) {
    return false;
  }

  if (inFlightCheck) {
    return inFlightCheck;
  }

  inFlightCheck = (async () => {
    try {
      const result = await db.execute(sql`
        SELECT EXISTS (
          SELECT 1
          FROM information_schema.columns
          WHERE table_schema = 'schoolhub'
            AND table_name = 'users'
            AND column_name = 'force_password_change'
        ) AS exists
      `);
      const rows = Array.isArray(result)
        ? result
        : ((result as { rows?: Array<Record<string, unknown>> }).rows ?? []);
      const firstRow = rows[0] as { exists?: unknown } | undefined;
      const exists =
        firstRow?.exists === true ||
        firstRow?.exists === 't' ||
        firstRow?.exists === 'true';

      cachedHasColumn = exists;
      cachedAt = Date.now();
      if (!exists) {
        logMissingColumnWarningOnce();
      }
      return exists;
    } catch (error) {
      if (getPgErrorCode(error) === '42703' || getPgErrorCode(error) === '42P01') {
        markForcePasswordChangeColumnMissing();
        return false;
      }
      return false;
    } finally {
      inFlightCheck = null;
    }
  })();

  return inFlightCheck;
}

export async function runWithForcePasswordChangeFallback<T>(
  db: AppDatabase,
  operation: (includeForcePasswordChange: boolean) => Promise<T>,
): Promise<T> {
  const hasColumn = await hasForcePasswordChangeColumn(db);
  try {
    return await operation(hasColumn);
  } catch (error) {
    if (hasColumn && isMissingForcePasswordChangeColumnError(error)) {
      markForcePasswordChangeColumnMissing();
      return operation(false);
    }
    throw error;
  }
}
