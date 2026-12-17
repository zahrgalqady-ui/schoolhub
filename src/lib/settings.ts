import type {
  AccountSettingsAuditLogDto,
  AccountSettingsDto,
  AccountSettingsResponseDto,
  UpdateAccountSettingsInput,
} from '../../shared/schemas.ts';
import { apiRequest } from './api.ts';

export const DEFAULT_PREVIEW_SETTINGS: AccountSettingsDto = {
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
  updatedAt: '2026-12-17T00:00:00.000Z',
  updatedBy: {
    id: '10000000-0000-4000-8000-000000000001',
    fullName: 'Layla Al-Mansoor',
    username: 'admin.preview',
  },
};

export function toUpdateInput(settings: UpdateAccountSettingsInput): UpdateAccountSettingsInput {
  return {
    accountCreationEnabled: settings.accountCreationEnabled,
    roleCreationEnabled: {
      admin: settings.roleCreationEnabled.admin,
      teacher: settings.roleCreationEnabled.teacher,
      student: settings.roleCreationEnabled.student,
      parent: settings.roleCreationEnabled.parent,
    },
    defaultNewAccountStatus: 'active',
    defaultPreferredLang: settings.defaultPreferredLang,
    defaultUserRole: settings.defaultUserRole,
    excelImportEnabled: settings.excelImportEnabled,
    allowedExcelFormats: [...settings.allowedExcelFormats],
    excelDuplicatePolicy: settings.excelDuplicatePolicy,
    excelInvalidRowPolicy: settings.excelInvalidRowPolicy,
  };
}

export function areAccountSettingsEqual(
  a: UpdateAccountSettingsInput,
  b: UpdateAccountSettingsInput,
): boolean {
  return (
    a.accountCreationEnabled === b.accountCreationEnabled &&
    a.roleCreationEnabled.admin === b.roleCreationEnabled.admin &&
    a.roleCreationEnabled.teacher === b.roleCreationEnabled.teacher &&
    a.roleCreationEnabled.student === b.roleCreationEnabled.student &&
    a.roleCreationEnabled.parent === b.roleCreationEnabled.parent &&
    a.defaultNewAccountStatus === b.defaultNewAccountStatus &&
    a.defaultPreferredLang === b.defaultPreferredLang &&
    a.defaultUserRole === b.defaultUserRole &&
    a.excelImportEnabled === b.excelImportEnabled &&
    a.excelDuplicatePolicy === b.excelDuplicatePolicy &&
    a.excelInvalidRowPolicy === b.excelInvalidRowPolicy &&
    JSON.stringify([...a.allowedExcelFormats].sort()) ===
      JSON.stringify([...b.allowedExcelFormats].sort())
  );
}

export function computeClientSettingsDiff(
  previous: UpdateAccountSettingsInput,
  next: UpdateAccountSettingsInput,
): {
  changedKeys: string[];
  previousValues: Record<string, unknown>;
  newValues: Record<string, unknown>;
} {
  const prevFlat: Record<string, unknown> = {
    accountCreationEnabled: previous.accountCreationEnabled,
    'roleCreationEnabled.admin': previous.roleCreationEnabled.admin,
    'roleCreationEnabled.teacher': previous.roleCreationEnabled.teacher,
    'roleCreationEnabled.student': previous.roleCreationEnabled.student,
    'roleCreationEnabled.parent': previous.roleCreationEnabled.parent,
    defaultNewAccountStatus: previous.defaultNewAccountStatus,
    defaultPreferredLang: previous.defaultPreferredLang,
    defaultUserRole: previous.defaultUserRole,
    excelImportEnabled: previous.excelImportEnabled,
    allowedExcelFormats: [...previous.allowedExcelFormats].sort(),
    excelDuplicatePolicy: previous.excelDuplicatePolicy,
    excelInvalidRowPolicy: previous.excelInvalidRowPolicy,
  };
  const nextFlat: Record<string, unknown> = {
    accountCreationEnabled: next.accountCreationEnabled,
    'roleCreationEnabled.admin': next.roleCreationEnabled.admin,
    'roleCreationEnabled.teacher': next.roleCreationEnabled.teacher,
    'roleCreationEnabled.student': next.roleCreationEnabled.student,
    'roleCreationEnabled.parent': next.roleCreationEnabled.parent,
    defaultNewAccountStatus: next.defaultNewAccountStatus,
    defaultPreferredLang: next.defaultPreferredLang,
    defaultUserRole: next.defaultUserRole,
    excelImportEnabled: next.excelImportEnabled,
    allowedExcelFormats: [...next.allowedExcelFormats].sort(),
    excelDuplicatePolicy: next.excelDuplicatePolicy,
    excelInvalidRowPolicy: next.excelInvalidRowPolicy,
  };

  const changedKeys: string[] = [];
  const previousValues: Record<string, unknown> = {};
  const newValues: Record<string, unknown> = {};

  for (const key of Object.keys(nextFlat)) {
    if (JSON.stringify(prevFlat[key]) !== JSON.stringify(nextFlat[key])) {
      changedKeys.push(key);
      previousValues[key] = prevFlat[key];
      newValues[key] = nextFlat[key];
    }
  }

  return { changedKeys, previousValues, newValues };
}

export function fetchAccountSettings(
  auditLimit = 10,
  auditOffset = 0,
): Promise<AccountSettingsResponseDto> {
  const params = new URLSearchParams({
    auditLimit: String(auditLimit),
    auditOffset: String(auditOffset),
  });
  return apiRequest<AccountSettingsResponseDto>(`/api/settings?${params.toString()}`);
}

export function updateAccountSettings(input: UpdateAccountSettingsInput): Promise<{
  settings: AccountSettingsDto;
  auditEntry: AccountSettingsAuditLogDto | null;
  changed: boolean;
}> {
  return apiRequest('/api/settings', {
    method: 'PUT',
    body: input,
  });
}
