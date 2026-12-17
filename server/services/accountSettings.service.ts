import path from 'node:path';
import { desc, eq, sql } from 'drizzle-orm';
import {
  DEFAULT_ASSIGNABLE_USER_ROLES,
  EXCEL_DUPLICATE_POLICIES,
  EXCEL_FILE_FORMATS,
  EXCEL_INVALID_ROW_POLICIES,
  updateAccountSettingsSchema,
  type AccountSettingsAuditLogDto,
  type AccountSettingsDto,
  type DefaultAssignableUserRole,
  type ExcelDuplicatePolicy,
  type ExcelFileFormat,
  type ExcelInvalidRowPolicy,
  type SupportedLang,
  type UpdateAccountSettingsInput,
  type UserRole,
} from '../../shared/schemas.ts';
import type { AppDatabase } from '../db.ts';
import { getPgErrorCode } from '../lib/pgErrors.ts';
import { accountSettings, accountSettingsAuditLogs, users } from '../schema.ts';

export const SETTINGS_SINGLETON_KEY = 'default';

export const DEFAULT_ACCOUNT_SETTINGS: UpdateAccountSettingsInput = {
  accountCreationEnabled: true,
  roleCreationEnabled: {
    admin: true,
    teacher: true,
    student: true,
    parent: true,
  },
  defaultNewAccountStatus: 'active',
  defaultPreferredLang: 'en',
  defaultUserRole: 'teacher',
  excelImportEnabled: true,
  allowedExcelFormats: ['.xlsx', '.xls'],
  excelDuplicatePolicy: 'skip',
  excelInvalidRowPolicy: 'import_valid',
};

export class SettingsMigrationRequiredError extends Error {
  readonly code = 'SETTINGS_MIGRATION_REQUIRED';

  constructor(
    message = 'Account settings tables have not been migrated yet. Apply migration 20261217000000_account_settings.sql first.',
  ) {
    super(message);
    this.name = 'SettingsMigrationRequiredError';
  }
}

let warnedMissingSettingsTable = false;

export function isMissingSettingsTableError(error: unknown): boolean {
  const code = getPgErrorCode(error);
  if (code === '42P01' || code === '42703') {
    return true;
  }
  const msg = error instanceof Error ? error.message : String(error);
  return (
    msg.includes('account_settings') &&
    (msg.includes('does not exist') || msg.includes('undefined_table'))
  );
}

function normalizeAllowedFormats(raw: unknown): ExcelFileFormat[] {
  if (!Array.isArray(raw)) {
    return [...DEFAULT_ACCOUNT_SETTINGS.allowedExcelFormats];
  }
  const filtered = raw.filter((item): item is ExcelFileFormat =>
    (EXCEL_FILE_FORMATS as readonly string[]).includes(String(item)),
  );
  const unique = Array.from(new Set(filtered));
  return unique.length > 0 ? unique : [...DEFAULT_ACCOUNT_SETTINGS.allowedExcelFormats];
}

function normalizeLang(raw: unknown): SupportedLang {
  return raw === 'ar' ? 'ar' : 'en';
}

function normalizeRole(raw: unknown): DefaultAssignableUserRole {
  return (DEFAULT_ASSIGNABLE_USER_ROLES as readonly string[]).includes(String(raw))
    ? (String(raw) as DefaultAssignableUserRole)
    : DEFAULT_ACCOUNT_SETTINGS.defaultUserRole;
}

function normalizeDuplicatePolicy(raw: unknown): ExcelDuplicatePolicy {
  return (EXCEL_DUPLICATE_POLICIES as readonly string[]).includes(String(raw))
    ? (String(raw) as ExcelDuplicatePolicy)
    : DEFAULT_ACCOUNT_SETTINGS.excelDuplicatePolicy;
}

function normalizeInvalidRowPolicy(raw: unknown): ExcelInvalidRowPolicy {
  return (EXCEL_INVALID_ROW_POLICIES as readonly string[]).includes(String(raw))
    ? (String(raw) as ExcelInvalidRowPolicy)
    : DEFAULT_ACCOUNT_SETTINGS.excelInvalidRowPolicy;
}

export function rowToSettingsDto(
  row: typeof accountSettings.$inferSelect,
  actor: { id: string; fullName: string; username: string } | null = null,
): AccountSettingsDto {
  return {
    accountCreationEnabled: row.accountCreationEnabled,
    roleCreationEnabled: {
      admin: row.allowAdminCreation,
      teacher: row.allowTeacherCreation,
      student: row.allowStudentCreation,
      parent: row.allowParentCreation,
    },
    defaultNewAccountStatus: 'active',
    defaultPreferredLang: normalizeLang(row.defaultPreferredLang),
    defaultUserRole: normalizeRole(row.defaultUserRole),
    excelImportEnabled: row.excelImportEnabled,
    allowedExcelFormats: normalizeAllowedFormats(row.allowedExcelFormats),
    excelDuplicatePolicy: normalizeDuplicatePolicy(row.excelDuplicatePolicy),
    excelInvalidRowPolicy: normalizeInvalidRowPolicy(row.excelInvalidRowPolicy),
    updatedAt: row.updatedAt.toISOString(),
    updatedBy: actor,
  };
}

function dtoToComparableMap(settings: UpdateAccountSettingsInput): Record<string, unknown> {
  return {
    accountCreationEnabled: settings.accountCreationEnabled,
    'roleCreationEnabled.admin': settings.roleCreationEnabled.admin,
    'roleCreationEnabled.teacher': settings.roleCreationEnabled.teacher,
    'roleCreationEnabled.student': settings.roleCreationEnabled.student,
    'roleCreationEnabled.parent': settings.roleCreationEnabled.parent,
    defaultNewAccountStatus: settings.defaultNewAccountStatus,
    defaultPreferredLang: settings.defaultPreferredLang,
    defaultUserRole: settings.defaultUserRole,
    excelImportEnabled: settings.excelImportEnabled,
    allowedExcelFormats: [...settings.allowedExcelFormats].sort(),
    excelDuplicatePolicy: settings.excelDuplicatePolicy,
    excelInvalidRowPolicy: settings.excelInvalidRowPolicy,
  };
}

export function computeSettingsDiff(
  previous: UpdateAccountSettingsInput,
  next: UpdateAccountSettingsInput,
): {
  changedKeys: string[];
  previousValues: Record<string, unknown>;
  newValues: Record<string, unknown>;
} {
  const prevMap = dtoToComparableMap(previous);
  const nextMap = dtoToComparableMap(next);
  const changedKeys: string[] = [];
  const previousValues: Record<string, unknown> = {};
  const newValues: Record<string, unknown> = {};

  for (const key of Object.keys(nextMap)) {
    const prevSerialized = JSON.stringify(prevMap[key]);
    const nextSerialized = JSON.stringify(nextMap[key]);
    if (prevSerialized !== nextSerialized) {
      changedKeys.push(key);
      previousValues[key] = prevMap[key];
      newValues[key] = nextMap[key];
    }
  }

  return { changedKeys, previousValues, newValues };
}

/**
 * Runtime settings loader for user-creation and Excel import endpoints.
 * Falls back to baseline defaults ONLY if the pending migration has not yet
 * created `schoolhub.account_settings` (PG 42P01/42703).
 */
export async function loadEffectiveAccountSettings(
  db: AppDatabase,
): Promise<UpdateAccountSettingsInput> {
  try {
    const rows = await db
      .select()
      .from(accountSettings)
      .where(eq(accountSettings.singletonKey, SETTINGS_SINGLETON_KEY))
      .limit(1);

    if (rows.length === 0) {
      return {
        ...DEFAULT_ACCOUNT_SETTINGS,
        roleCreationEnabled: { ...DEFAULT_ACCOUNT_SETTINGS.roleCreationEnabled },
        allowedExcelFormats: [...DEFAULT_ACCOUNT_SETTINGS.allowedExcelFormats],
      };
    }

    const dto = rowToSettingsDto(rows[0], null);
    return {
      accountCreationEnabled: dto.accountCreationEnabled,
      roleCreationEnabled: dto.roleCreationEnabled,
      defaultNewAccountStatus: dto.defaultNewAccountStatus,
      defaultPreferredLang: dto.defaultPreferredLang,
      defaultUserRole: dto.defaultUserRole,
      excelImportEnabled: dto.excelImportEnabled,
      allowedExcelFormats: dto.allowedExcelFormats,
      excelDuplicatePolicy: dto.excelDuplicatePolicy,
      excelInvalidRowPolicy: dto.excelInvalidRowPolicy,
    };
  } catch (error) {
    if (isMissingSettingsTableError(error)) {
      if (!warnedMissingSettingsTable) {
        warnedMissingSettingsTable = true;
        console.warn(
          '[SchoolHub] schoolhub.account_settings table is not yet migrated; using built-in baseline defaults for runtime checks.',
        );
      }
      return {
        ...DEFAULT_ACCOUNT_SETTINGS,
        roleCreationEnabled: { ...DEFAULT_ACCOUNT_SETTINGS.roleCreationEnabled },
        allowedExcelFormats: [...DEFAULT_ACCOUNT_SETTINGS.allowedExcelFormats],
      };
    }
    throw error;
  }
}

async function fetchUpdatedByActor(
  db: AppDatabase,
  userId: string | null,
): Promise<{ id: string; fullName: string; username: string } | null> {
  if (!userId) {
    return null;
  }
  const [actor] = await db
    .select({
      id: users.id,
      fullName: users.fullName,
      username: users.username,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return actor ?? null;
}

export async function listAccountSettingsAuditLogs(
  db: AppDatabase,
  limit = 20,
  offset = 0,
): Promise<{ items: AccountSettingsAuditLogDto[]; total: number; limit: number; offset: number }> {
  try {
    const [rows, totalRows] = await Promise.all([
      db
        .select({
          id: accountSettingsAuditLogs.id,
          action: accountSettingsAuditLogs.action,
          changedKeys: accountSettingsAuditLogs.changedKeys,
          previousValues: accountSettingsAuditLogs.previousValues,
          newValues: accountSettingsAuditLogs.newValues,
          createdAt: accountSettingsAuditLogs.createdAt,
          actorId: users.id,
          actorFullName: users.fullName,
          actorUsername: users.username,
        })
        .from(accountSettingsAuditLogs)
        .leftJoin(users, eq(accountSettingsAuditLogs.actorUserId, users.id))
        .orderBy(desc(accountSettingsAuditLogs.createdAt))
        .limit(limit)
        .offset(offset),
      db.select({ total: sql<number>`count(*)::int` }).from(accountSettingsAuditLogs),
    ]);

    const items: AccountSettingsAuditLogDto[] = rows.map((row) => ({
      id: row.id,
      action: row.action === 'SETTINGS_INITIALIZED' ? 'SETTINGS_INITIALIZED' : 'SETTINGS_UPDATED',
      actor:
        row.actorId && row.actorFullName && row.actorUsername
          ? {
              id: row.actorId,
              fullName: row.actorFullName,
              username: row.actorUsername,
            }
          : null,
      changedKeys: Array.isArray(row.changedKeys) ? row.changedKeys : [],
      previousValues:
        row.previousValues && typeof row.previousValues === 'object' ? row.previousValues : {},
      newValues: row.newValues && typeof row.newValues === 'object' ? row.newValues : {},
      createdAt: row.createdAt.toISOString(),
    }));

    return {
      items,
      total: Number(totalRows[0]?.total ?? 0),
      limit,
      offset,
    };
  } catch (error) {
    if (isMissingSettingsTableError(error)) {
      throw new SettingsMigrationRequiredError();
    }
    throw error;
  }
}

export async function getAdminAccountSettings(
  db: AppDatabase,
  auditLimit = 20,
  auditOffset = 0,
): Promise<{
  settings: AccountSettingsDto;
  auditLogs: { items: AccountSettingsAuditLogDto[]; total: number; limit: number; offset: number };
}> {
  try {
    let [existing] = await db
      .select()
      .from(accountSettings)
      .where(eq(accountSettings.singletonKey, SETTINGS_SINGLETON_KEY))
      .limit(1);

    if (!existing) {
      await db
        .insert(accountSettings)
        .values({ singletonKey: SETTINGS_SINGLETON_KEY })
        .onConflictDoNothing();

      [existing] = await db
        .select()
        .from(accountSettings)
        .where(eq(accountSettings.singletonKey, SETTINGS_SINGLETON_KEY))
        .limit(1);
    }

    if (!existing) {
      throw new SettingsMigrationRequiredError();
    }

    const [actor, auditLogs] = await Promise.all([
      fetchUpdatedByActor(db, existing.updatedBy),
      listAccountSettingsAuditLogs(db, auditLimit, auditOffset),
    ]);

    return {
      settings: rowToSettingsDto(existing, actor),
      auditLogs,
    };
  } catch (error) {
    if (error instanceof SettingsMigrationRequiredError) {
      throw error;
    }
    if (isMissingSettingsTableError(error)) {
      throw new SettingsMigrationRequiredError();
    }
    throw error;
  }
}

export async function updateAdminAccountSettings(
  db: AppDatabase,
  actorUserId: string,
  rawInput: UpdateAccountSettingsInput,
): Promise<{
  settings: AccountSettingsDto;
  auditEntry: AccountSettingsAuditLogDto | null;
  changed: boolean;
}> {
  const input = updateAccountSettingsSchema.parse(rawInput);

  try {
    const txResult = await db.transaction(async (tx) => {
      let [existing] = await tx
        .select()
        .from(accountSettings)
        .where(eq(accountSettings.singletonKey, SETTINGS_SINGLETON_KEY))
        .limit(1);

      if (!existing) {
        await tx
          .insert(accountSettings)
          .values({ singletonKey: SETTINGS_SINGLETON_KEY })
          .onConflictDoNothing();

        [existing] = await tx
          .select()
          .from(accountSettings)
          .where(eq(accountSettings.singletonKey, SETTINGS_SINGLETON_KEY))
          .limit(1);
      }

      if (!existing) {
        throw new SettingsMigrationRequiredError();
      }

      const previousDto = rowToSettingsDto(existing, null);
      const diff = computeSettingsDiff(previousDto, input);
      const now = new Date();

      const [updated] = await tx
        .update(accountSettings)
        .set({
          accountCreationEnabled: input.accountCreationEnabled,
          allowAdminCreation: input.roleCreationEnabled.admin,
          allowTeacherCreation: input.roleCreationEnabled.teacher,
          allowStudentCreation: input.roleCreationEnabled.student,
          allowParentCreation: input.roleCreationEnabled.parent,
          defaultNewAccountStatus: input.defaultNewAccountStatus,
          defaultPreferredLang: input.defaultPreferredLang,
          defaultUserRole: input.defaultUserRole,
          excelImportEnabled: input.excelImportEnabled,
          allowedExcelFormats: [...input.allowedExcelFormats],
          excelDuplicatePolicy: input.excelDuplicatePolicy,
          excelInvalidRowPolicy: input.excelInvalidRowPolicy,
          updatedAt: now,
          updatedBy: actorUserId,
        })
        .where(eq(accountSettings.singletonKey, SETTINGS_SINGLETON_KEY))
        .returning();

      let insertedAudit: typeof accountSettingsAuditLogs.$inferSelect | null = null;
      if (diff.changedKeys.length > 0) {
        const [auditRow] = await tx
          .insert(accountSettingsAuditLogs)
          .values({
            actorUserId,
            action: 'SETTINGS_UPDATED',
            changedKeys: diff.changedKeys,
            previousValues: diff.previousValues,
            newValues: diff.newValues,
          })
          .returning();
        insertedAudit = auditRow ?? null;
      }

      return { updated, insertedAudit, changed: diff.changedKeys.length > 0 };
    });

    const actor = await fetchUpdatedByActor(db, actorUserId);

    const auditEntry: AccountSettingsAuditLogDto | null = txResult.insertedAudit
      ? {
          id: txResult.insertedAudit.id,
          action: 'SETTINGS_UPDATED',
          actor,
          changedKeys: Array.isArray(txResult.insertedAudit.changedKeys)
            ? txResult.insertedAudit.changedKeys
            : [],
          previousValues:
            txResult.insertedAudit.previousValues &&
            typeof txResult.insertedAudit.previousValues === 'object'
              ? txResult.insertedAudit.previousValues
              : {},
          newValues:
            txResult.insertedAudit.newValues && typeof txResult.insertedAudit.newValues === 'object'
              ? txResult.insertedAudit.newValues
              : {},
          createdAt: txResult.insertedAudit.createdAt.toISOString(),
        }
      : null;

    return {
      settings: rowToSettingsDto(txResult.updated, actor),
      auditEntry,
      changed: txResult.changed,
    };
  } catch (error) {
    if (error instanceof SettingsMigrationRequiredError) {
      throw error;
    }
    if (isMissingSettingsTableError(error)) {
      throw new SettingsMigrationRequiredError();
    }
    throw error;
  }
}

export function assertAccountCreationAllowed(
  settings: UpdateAccountSettingsInput,
  role: UserRole,
):
  | { allowed: true }
  | {
      allowed: false;
      status: 403;
      error: string;
      code: 'ACCOUNT_CREATION_DISABLED' | 'ROLE_CREATION_DISABLED';
    } {
  if (!settings.accountCreationEnabled) {
    return {
      allowed: false,
      status: 403,
      error: 'New account creation is currently disabled by administrator settings',
      code: 'ACCOUNT_CREATION_DISABLED',
    };
  }

  if (!settings.roleCreationEnabled[role]) {
    return {
      allowed: false,
      status: 403,
      error: `Account creation for role "${role}" is currently disabled by administrator settings`,
      code: 'ROLE_CREATION_DISABLED',
    };
  }

  return { allowed: true };
}

export function detectExcelUploadFormat(file: {
  originalname: string;
  mimetype?: string;
}): ExcelFileFormat | null {
  const ext = path.extname(file.originalname ?? '').toLowerCase();
  if (ext === '.xlsx' || ext === '.xls') {
    return ext;
  }
  const mime = (file.mimetype ?? '').toLowerCase();
  if (mime.includes('spreadsheetml')) {
    return '.xlsx';
  }
  if (mime.includes('ms-excel')) {
    return '.xls';
  }
  return null;
}

export function assertExcelImportAllowed(
  settings: UpdateAccountSettingsInput,
  targetRole: UserRole,
  detectedFormat: ExcelFileFormat | null,
):
  | { allowed: true }
  | {
      allowed: false;
      status: 400 | 403;
      error: string;
      code:
        | 'EXCEL_IMPORT_DISABLED'
        | 'ACCOUNT_CREATION_DISABLED'
        | 'ROLE_CREATION_DISABLED'
        | 'EXCEL_FORMAT_NOT_ALLOWED';
    } {
  if (!settings.excelImportEnabled) {
    return {
      allowed: false,
      status: 403,
      error: 'Excel imports are currently disabled by administrator settings',
      code: 'EXCEL_IMPORT_DISABLED',
    };
  }

  const accountGate = assertAccountCreationAllowed(settings, targetRole);
  if (!accountGate.allowed) {
    return accountGate;
  }

  if (!detectedFormat || !settings.allowedExcelFormats.includes(detectedFormat)) {
    return {
      allowed: false,
      status: 400,
      error: `File format "${detectedFormat ?? 'unknown'}" is not allowed. Allowed formats: ${settings.allowedExcelFormats.join(', ')}`,
      code: 'EXCEL_FORMAT_NOT_ALLOWED',
    };
  }

  return { allowed: true };
}
