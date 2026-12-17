import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Database,
  FileSpreadsheet,
  History,
  RotateCcw,
  Save,
  ShieldCheck,
  UserCog,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  DEFAULT_ASSIGNABLE_USER_ROLES,
  EXCEL_DUPLICATE_POLICIES,
  EXCEL_FILE_FORMATS,
  EXCEL_INVALID_ROW_POLICIES,
  SUPPORTED_LANGS,
  USER_ROLES,
  updateAccountSettingsSchema,
  type AccountSettingsAuditLogDto,
  type AccountSettingsDto,
  type AccountSettingsResponseDto,
  type DefaultAssignableUserRole,
  type ExcelFileFormat,
  type UpdateAccountSettingsInput,
  type UserRole,
} from '../../shared/schemas.ts';
import { Layout } from '../components/Layout.tsx';
import { useAuth } from '../contexts/AuthContext.tsx';
import { ApiError } from '../lib/api.ts';
import {
  areAccountSettingsEqual,
  computeClientSettingsDiff,
  DEFAULT_PREVIEW_SETTINGS,
  fetchAccountSettings,
  toUpdateInput,
  updateAccountSettings,
} from '../lib/settings.ts';

const AUDIT_PAGE_LIMIT = 10;

export function SettingsPage() {
  const { t, i18n } = useTranslation();
  const { user, isPreviewMode } = useAuth();
  const queryClient = useQueryClient();

  const [auditOffset, setAuditOffset] = useState(0);
  const [previewSettings, setPreviewSettings] = useState<AccountSettingsDto>(
    DEFAULT_PREVIEW_SETTINGS,
  );
  const [previewAuditLogs, setPreviewAuditLogs] = useState<AccountSettingsAuditLogDto[]>([]);
  const [draft, setDraft] = useState<UpdateAccountSettingsInput>(
    toUpdateInput(DEFAULT_PREVIEW_SETTINGS),
  );
  const [validationError, setValidationError] = useState<string | null>(null);
  const [saveFeedback, setSaveFeedback] = useState<{
    type: 'success' | 'info' | 'error';
    message: string;
  } | null>(null);

  const settingsQuery = useQuery<AccountSettingsResponseDto>({
    queryKey: ['account-settings', { auditLimit: AUDIT_PAGE_LIMIT, auditOffset }],
    enabled: !isPreviewMode && user?.role === 'admin',
    retry: (failureCount, error) => {
      if (error instanceof ApiError && error.status === 503) {
        return false;
      }
      return failureCount < 1;
    },
    queryFn: () => fetchAccountSettings(AUDIT_PAGE_LIMIT, auditOffset),
  });

  const isMigrationRequired =
    !isPreviewMode &&
    settingsQuery.isError &&
    settingsQuery.error instanceof ApiError &&
    settingsQuery.error.status === 503;

  const savedSource: AccountSettingsDto | null = isPreviewMode
    ? previewSettings
    : (settingsQuery.data?.settings ?? null);

  useEffect(() => {
    if (savedSource) {
      setDraft(toUpdateInput(savedSource));
    }
  }, [savedSource]);

  const isDirty = useMemo(() => {
    if (!savedSource) return false;
    return !areAccountSettingsEqual(draft, toUpdateInput(savedSource));
  }, [draft, savedSource]);

  const saveMutation = useMutation({
    mutationFn: (input: UpdateAccountSettingsInput) => updateAccountSettings(input),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ['account-settings'] });
      setDraft(toUpdateInput(result.settings));
      setValidationError(null);
      setSaveFeedback(
        result.changed
          ? { type: 'success', message: t('settings.saveSuccess') }
          : { type: 'info', message: t('settings.noChangesInfo') },
      );
    },
    onError: (error) => {
      setSaveFeedback({
        type: 'error',
        message: error instanceof ApiError ? error.message : t('common.error'),
      });
    },
  });

  const handleToggleFormat = (format: ExcelFileFormat) => {
    setSaveFeedback(null);
    setValidationError(null);
    setDraft((prev) => {
      const exists = prev.allowedExcelFormats.includes(format);
      const nextFormats = exists
        ? prev.allowedExcelFormats.filter((item) => item !== format)
        : [...prev.allowedExcelFormats, format];
      return {
        ...prev,
        allowedExcelFormats: nextFormats,
      };
    });
  };

  const handleRoleToggle = (role: UserRole, checked: boolean) => {
    setSaveFeedback(null);
    setValidationError(null);
    setDraft((prev) => ({
      ...prev,
      roleCreationEnabled: {
        ...prev.roleCreationEnabled,
        [role]: checked,
      },
    }));
  };

  const handleCancel = () => {
    if (savedSource) {
      setDraft(toUpdateInput(savedSource));
    }
    setValidationError(null);
    setSaveFeedback(null);
  };

  const handleSave = async () => {
    setValidationError(null);
    setSaveFeedback(null);

    if (draft.allowedExcelFormats.length === 0) {
      setValidationError(t('settings.fields.formatRequiredError'));
      return;
    }

    const parsed = updateAccountSettingsSchema.safeParse(draft);
    if (!parsed.success) {
      setValidationError(parsed.error.issues[0]?.message ?? t('common.error'));
      return;
    }

    if (isPreviewMode) {
      const diff = computeClientSettingsDiff(toUpdateInput(previewSettings), parsed.data);
      const nowIso = new Date().toISOString();
      const updatedDto: AccountSettingsDto = {
        ...parsed.data,
        updatedAt: nowIso,
        updatedBy: user
          ? { id: user.id, fullName: user.fullName, username: user.username }
          : previewSettings.updatedBy,
      };
      setPreviewSettings(updatedDto);
      if (diff.changedKeys.length > 0) {
        const entry: AccountSettingsAuditLogDto = {
          id: crypto.randomUUID(),
          action: 'SETTINGS_UPDATED',
          actor: updatedDto.updatedBy,
          changedKeys: diff.changedKeys,
          previousValues: diff.previousValues,
          newValues: diff.newValues,
          createdAt: nowIso,
        };
        setPreviewAuditLogs((prev) => [entry, ...prev]);
        setSaveFeedback({ type: 'success', message: t('settings.saveSuccess') });
      } else {
        setSaveFeedback({ type: 'info', message: t('settings.noChangesInfo') });
      }
      return;
    }

    await saveMutation.mutateAsync(parsed.data);
  };

  const formatAuditValue = (key: string, value: unknown): string => {
    if (typeof value === 'boolean') {
      return t(`settings.audit.values.${value ? 'true' : 'false'}`);
    }
    if (Array.isArray(value)) {
      return value.join(', ');
    }
    if (key === 'defaultUserRole' && typeof value === 'string') {
      return t(`roles.${value}`, { defaultValue: value });
    }
    if (typeof value === 'string') {
      return t(`settings.audit.values.${value}`, { defaultValue: value });
    }
    return String(value ?? '—');
  };

  const formatAuditKey = (key: string): string =>
    t(`settings.audit.keys.${key}`, { defaultValue: key });

  const auditItems = isPreviewMode
    ? previewAuditLogs.slice(auditOffset, auditOffset + AUDIT_PAGE_LIMIT)
    : (settingsQuery.data?.auditLogs.items ?? []);
  const auditTotal = isPreviewMode
    ? previewAuditLogs.length
    : (settingsQuery.data?.auditLogs.total ?? 0);

  const controlsDisabled = isMigrationRequired || (!isPreviewMode && settingsQuery.isLoading);

  const formattedUpdatedAt = savedSource
    ? new Date(savedSource.updatedAt).toLocaleString(i18n.language === 'ar' ? 'ar' : 'en', {
        dateStyle: 'medium',
        timeStyle: 'short',
      })
    : null;

  return (
    <Layout pageTitle={t('settings.title')}>
      <div className="space-y-6">
        {/* Page Header + Primary Actions */}
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between border-b border-slate-200 dark:border-slate-800 pb-5">
          <div className="space-y-1 min-w-0">
            <h2 className="text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
              {t('settings.title')}
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 max-w-2xl">
              {t('settings.subtitle')}
            </p>
            {savedSource && (
              <p className="text-xs text-slate-500 dark:text-slate-400 pt-1 tabular-nums">
                <span>{t('settings.lastUpdated')}:</span>{' '}
                <span>{formattedUpdatedAt}</span>
                {savedSource.updatedBy && (
                  <>
                    <span aria-hidden="true" className="mx-1.5">
                      ·
                    </span>
                    <span>
                      {t('settings.updatedBy', { name: savedSource.updatedBy.fullName })}
                    </span>
                  </>
                )}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {isDirty ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400 whitespace-nowrap">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{t('settings.unsavedChanges')}</span>
              </span>
            ) : (
              savedSource && (
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 dark:text-slate-400 whitespace-nowrap">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{t('settings.allSaved')}</span>
                </span>
              )
            )}

            <button
              type="button"
              onClick={handleCancel}
              disabled={!isDirty || saveMutation.isPending || controlsDisabled}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap min-h-[40px]"
            >
              <RotateCcw className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{t('settings.cancelButton')}</span>
            </button>

            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={!isDirty || saveMutation.isPending || controlsDisabled}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap min-h-[40px]"
            >
              <Save className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                {saveMutation.isPending ? t('settings.savingButton') : t('settings.saveButton')}
              </span>
            </button>
          </div>
        </div>

        {/* Notices & Feedback */}
        {isPreviewMode && (
          <div
            role="status"
            className="flex items-start gap-2.5 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/20 px-4 py-3 text-xs text-amber-900 dark:text-amber-200"
          >
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{t('settings.previewNotice')}</span>
          </div>
        )}

        {isMigrationRequired && (
          <div
            role="alert"
            className="flex items-start gap-3 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-4 text-sm text-amber-900 dark:text-amber-200"
          >
            <Database className="h-5 w-5 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1">
              <p className="font-semibold">{t('settings.migrationRequiredTitle')}</p>
              <p className="text-xs leading-relaxed text-amber-800 dark:text-amber-300">
                {t('settings.migrationRequiredBody')}
              </p>
            </div>
          </div>
        )}

        {!isPreviewMode && settingsQuery.isError && !isMigrationRequired && (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/20 p-4 text-sm text-red-700 dark:text-red-300"
          >
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                {settingsQuery.error instanceof ApiError
                  ? settingsQuery.error.message
                  : t('common.error')}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void settingsQuery.refetch()}
              className="rounded-lg border border-red-300 dark:border-red-800 px-3 py-1.5 text-xs font-medium hover:bg-red-100 dark:hover:bg-red-900/40 whitespace-nowrap"
            >
              {t('common.retry')}
            </button>
          </div>
        )}

        {validationError && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/20 px-4 py-3 text-sm text-red-700 dark:text-red-300"
          >
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{validationError}</span>
          </div>
        )}

        {saveFeedback && (
          <div
            role="status"
            className={`flex items-center gap-2 rounded-xl border px-4 py-3 text-sm ${
              saveFeedback.type === 'success'
                ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/20 text-emerald-800 dark:text-emerald-300'
                : saveFeedback.type === 'error'
                  ? 'border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/20 text-red-700 dark:text-red-300'
                  : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300'
            }`}
          >
            {saveFeedback.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            )}
            <span>{saveFeedback.message}</span>
          </div>
        )}

        {!isPreviewMode && settingsQuery.isLoading ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            {t('common.loading')}
          </div>
        ) : (
          <div className="space-y-6">
            {/* Section A: Account Settings */}
            <section
              aria-labelledby="settings-account-heading"
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900"
            >
              <div className="flex items-start gap-3 px-6 py-5 border-b border-slate-200 dark:border-slate-800">
                <ShieldCheck
                  className="h-5 w-5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5"
                  aria-hidden="true"
                />
                <div>
                  <h3
                    id="settings-account-heading"
                    className="text-base font-semibold text-slate-900 dark:text-slate-100"
                  >
                    {t('settings.sections.accountTitle')}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {t('settings.sections.accountSubtitle')}
                  </p>
                </div>
              </div>

              <div className="divide-y divide-slate-100 dark:divide-slate-800 px-6">
                <div className="py-5 flex items-start justify-between gap-4">
                  <div className="space-y-1">
                    <label
                      htmlFor="toggle-account-creation"
                      className="text-sm font-medium text-slate-900 dark:text-slate-100 block"
                    >
                      {t('settings.fields.accountCreationEnabled')}
                    </label>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {t('settings.fields.accountCreationEnabledHelp')}
                    </p>
                  </div>
                  <input
                    id="toggle-account-creation"
                    type="checkbox"
                    checked={draft.accountCreationEnabled}
                    disabled={controlsDisabled}
                    onChange={(e) => {
                      setSaveFeedback(null);
                      setValidationError(null);
                      setDraft((prev) => ({
                        ...prev,
                        accountCreationEnabled: e.target.checked,
                      }));
                    }}
                    className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer disabled:opacity-50"
                  />
                </div>

                <div className="py-5 space-y-3">
                  <span className="text-sm font-medium text-slate-900 dark:text-slate-100 block">
                    {t('settings.fields.roleCreationLabel')}
                  </span>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    {USER_ROLES.map((role) => (
                      <label
                        key={role}
                        className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 dark:border-slate-800 px-3.5 py-2.5 text-sm text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer"
                      >
                        <span>{t(`roles.${role}`)}</span>
                        <input
                          type="checkbox"
                          checked={draft.roleCreationEnabled[role]}
                          disabled={controlsDisabled || !draft.accountCreationEnabled}
                          onChange={(e) => handleRoleToggle(role, e.target.checked)}
                          className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer disabled:opacity-50"
                        />
                      </label>
                    ))}
                  </div>
                </div>

                <div className="py-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div className="space-y-1">
                    <label
                      htmlFor="default-account-status"
                      className="text-sm font-medium text-slate-900 dark:text-slate-100 block"
                    >
                      {t('settings.fields.defaultStatusLabel')}
                    </label>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {t('settings.fields.defaultStatusHelp')}
                    </p>
                  </div>
                  <select
                    id="default-account-status"
                    value={draft.defaultNewAccountStatus}
                    disabled
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm text-slate-700 dark:text-slate-200"
                  >
                    <option value="active">{t('settings.fields.defaultStatusActive')}</option>
                  </select>
                </div>
              </div>
            </section>

            {/* Section B: Excel Import Settings */}
            <section
              aria-labelledby="settings-excel-heading"
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900"
            >
              <div className="flex items-start gap-3 px-6 py-5 border-b border-slate-200 dark:border-slate-800">
                <FileSpreadsheet
                  className="h-5 w-5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5"
                  aria-hidden="true"
                />
                <div>
                  <h3
                    id="settings-excel-heading"
                    className="text-base font-semibold text-slate-900 dark:text-slate-100"
                  >
                    {t('settings.sections.excelTitle')}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {t('settings.sections.excelSubtitle')}
                  </p>
                </div>
              </div>

              <div className="divide-y divide-slate-100 dark:divide-slate-800 px-6">
                <div className="py-5 flex items-start justify-between gap-4">
                  <div className="space-y-1">
                    <label
                      htmlFor="toggle-excel-import"
                      className="text-sm font-medium text-slate-900 dark:text-slate-100 block"
                    >
                      {t('settings.fields.excelImportEnabled')}
                    </label>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {t('settings.fields.excelImportEnabledHelp')}
                    </p>
                  </div>
                  <input
                    id="toggle-excel-import"
                    type="checkbox"
                    checked={draft.excelImportEnabled}
                    disabled={controlsDisabled}
                    onChange={(e) => {
                      setSaveFeedback(null);
                      setValidationError(null);
                      setDraft((prev) => ({
                        ...prev,
                        excelImportEnabled: e.target.checked,
                      }));
                    }}
                    className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer disabled:opacity-50"
                  />
                </div>

                <div className="py-5 space-y-3">
                  <span className="text-sm font-medium text-slate-900 dark:text-slate-100 block">
                    {t('settings.fields.allowedFormatsLabel')}
                  </span>
                  <div className="flex flex-wrap gap-3">
                    {EXCEL_FILE_FORMATS.map((fmt) => (
                      <label
                        key={fmt}
                        className="inline-flex items-center gap-2.5 rounded-lg border border-slate-200 dark:border-slate-800 px-4 py-2 text-sm font-mono text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={draft.allowedExcelFormats.includes(fmt)}
                          disabled={controlsDisabled || !draft.excelImportEnabled}
                          onChange={() => handleToggleFormat(fmt)}
                          className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer disabled:opacity-50"
                        />
                        <span>{fmt}</span>
                      </label>
                    ))}
                  </div>
                </div>

                <div className="py-5 space-y-3">
                  <span className="text-sm font-medium text-slate-900 dark:text-slate-100 block">
                    {t('settings.fields.duplicatePolicyLabel')}
                  </span>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {EXCEL_DUPLICATE_POLICIES.map((policy) => {
                      const active = draft.excelDuplicatePolicy === policy;
                      return (
                        <label
                          key={policy}
                          className={`flex items-start gap-3 rounded-lg border px-4 py-3 cursor-pointer transition-colors ${
                            active
                              ? 'border-blue-600 bg-blue-50/60 dark:border-blue-500 dark:bg-blue-950/30'
                              : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                          }`}
                        >
                          <input
                            type="radio"
                            name="excel-duplicate-policy"
                            value={policy}
                            checked={active}
                            disabled={controlsDisabled || !draft.excelImportEnabled}
                            onChange={() => {
                              setSaveFeedback(null);
                              setValidationError(null);
                              setDraft((prev) => ({
                                ...prev,
                                excelDuplicatePolicy: policy,
                              }));
                            }}
                            className="mt-1 h-4 w-4 border-slate-300 text-blue-600 focus:ring-blue-500"
                          />
                          <div className="space-y-0.5">
                            <span className="text-sm font-medium text-slate-900 dark:text-slate-100 block">
                              {policy === 'skip'
                                ? t('settings.fields.duplicateSkip')
                                : t('settings.fields.duplicateReject')}
                            </span>
                            <span className="text-xs text-slate-500 dark:text-slate-400 block">
                              {policy === 'skip'
                                ? t('settings.fields.duplicateSkipHelp')
                                : t('settings.fields.duplicateRejectHelp')}
                            </span>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>

                <div className="py-5 space-y-3">
                  <span className="text-sm font-medium text-slate-900 dark:text-slate-100 block">
                    {t('settings.fields.invalidRowPolicyLabel')}
                  </span>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {EXCEL_INVALID_ROW_POLICIES.map((policy) => {
                      const active = draft.excelInvalidRowPolicy === policy;
                      return (
                        <label
                          key={policy}
                          className={`flex items-start gap-3 rounded-lg border px-4 py-3 cursor-pointer transition-colors ${
                            active
                              ? 'border-blue-600 bg-blue-50/60 dark:border-blue-500 dark:bg-blue-950/30'
                              : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                          }`}
                        >
                          <input
                            type="radio"
                            name="excel-invalid-row-policy"
                            value={policy}
                            checked={active}
                            disabled={controlsDisabled || !draft.excelImportEnabled}
                            onChange={() => {
                              setSaveFeedback(null);
                              setValidationError(null);
                              setDraft((prev) => ({
                                ...prev,
                                excelInvalidRowPolicy: policy,
                              }));
                            }}
                            className="mt-1 h-4 w-4 border-slate-300 text-blue-600 focus:ring-blue-500"
                          />
                          <div className="space-y-0.5">
                            <span className="text-sm font-medium text-slate-900 dark:text-slate-100 block">
                              {policy === 'import_valid'
                                ? t('settings.fields.invalidImportValid')
                                : t('settings.fields.invalidBlockAll')}
                            </span>
                            <span className="text-xs text-slate-500 dark:text-slate-400 block">
                              {policy === 'import_valid'
                                ? t('settings.fields.invalidImportValidHelp')
                                : t('settings.fields.invalidBlockAllHelp')}
                            </span>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>
              </div>
            </section>

            {/* Section C: Account Defaults */}
            <section
              aria-labelledby="settings-defaults-heading"
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900"
            >
              <div className="flex items-start gap-3 px-6 py-5 border-b border-slate-200 dark:border-slate-800">
                <UserCog
                  className="h-5 w-5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5"
                  aria-hidden="true"
                />
                <div>
                  <h3
                    id="settings-defaults-heading"
                    className="text-base font-semibold text-slate-900 dark:text-slate-100"
                  >
                    {t('settings.sections.defaultsTitle')}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {t('settings.sections.defaultsSubtitle')}
                  </p>
                </div>
              </div>

              <div className="divide-y divide-slate-100 dark:divide-slate-800 px-6">
                <div className="py-5 grid grid-cols-1 sm:grid-cols-2 gap-6">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="default-preferred-lang"
                      className="text-sm font-medium text-slate-900 dark:text-slate-100 block"
                    >
                      {t('settings.fields.defaultLangLabel')}
                    </label>
                    <select
                      id="default-preferred-lang"
                      value={draft.defaultPreferredLang}
                      disabled={controlsDisabled}
                      onChange={(e) => {
                        setSaveFeedback(null);
                        setValidationError(null);
                        setDraft((prev) => ({
                          ...prev,
                          defaultPreferredLang: e.target.value === 'ar' ? 'ar' : 'en',
                        }));
                      }}
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-2 focus:outline-blue-600 disabled:opacity-50"
                    >
                      {SUPPORTED_LANGS.map((langCode) => (
                        <option key={langCode} value={langCode}>
                          {t(`settings.audit.values.${langCode}`)}
                        </option>
                      ))}
                    </select>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {t('settings.fields.defaultLangHelp')}
                    </p>
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="default-user-role"
                      className="text-sm font-medium text-slate-900 dark:text-slate-100 block"
                    >
                      {t('settings.fields.defaultRoleLabel')}
                    </label>
                    <select
                      id="default-user-role"
                      value={draft.defaultUserRole}
                      disabled={controlsDisabled}
                      onChange={(e) => {
                        setSaveFeedback(null);
                        setValidationError(null);
                        const nextRole = (
                          DEFAULT_ASSIGNABLE_USER_ROLES as readonly string[]
                        ).includes(e.target.value)
                          ? (e.target.value as DefaultAssignableUserRole)
                          : 'teacher';
                        setDraft((prev) => ({
                          ...prev,
                          defaultUserRole: nextRole,
                        }));
                      }}
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-2 focus:outline-blue-600 disabled:opacity-50"
                    >
                      {DEFAULT_ASSIGNABLE_USER_ROLES.map((role) => (
                        <option key={role} value={role}>
                          {t(`roles.${role}`)}
                        </option>
                      ))}
                    </select>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {t('settings.fields.defaultRoleHelp')}
                    </p>
                  </div>
                </div>

                <div className="py-4 text-xs text-slate-500 dark:text-slate-400">
                  {t('settings.fields.defaultsImmutableNote')}
                </div>
              </div>
            </section>

            {/* Section D: Audit History */}
            <section
              aria-labelledby="settings-audit-heading"
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden"
            >
              <div className="flex items-start gap-3 px-6 py-5 border-b border-slate-200 dark:border-slate-800">
                <History
                  className="h-5 w-5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5"
                  aria-hidden="true"
                />
                <div>
                  <h3
                    id="settings-audit-heading"
                    className="text-base font-semibold text-slate-900 dark:text-slate-100"
                  >
                    {t('settings.sections.auditTitle')}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {t('settings.sections.auditSubtitle')}
                  </p>
                </div>
              </div>

              {auditItems.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
                  {t('settings.audit.empty')}
                </div>
              ) : (
                <>
                  <div className="overflow-x-auto">
                    <table className="w-full text-start text-sm">
                      <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-600 dark:text-slate-300">
                        <tr>
                          <th className="px-4 py-3 text-start">{t('settings.audit.when')}</th>
                          <th className="px-4 py-3 text-start">{t('settings.audit.actor')}</th>
                          <th className="px-4 py-3 text-start">{t('settings.audit.changes')}</th>
                          <th className="px-4 py-3 text-start">{t('settings.audit.previous')}</th>
                          <th className="px-4 py-3 text-start">{t('settings.audit.next')}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {auditItems.map((entry) => (
                          <tr
                            key={entry.id}
                            className="align-top hover:bg-slate-50/70 dark:hover:bg-slate-800/30"
                          >
                            <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-400 whitespace-nowrap tabular-nums">
                              {new Date(entry.createdAt).toLocaleString(
                                i18n.language === 'ar' ? 'ar' : 'en',
                                { dateStyle: 'short', timeStyle: 'short' },
                              )}
                            </td>
                            <td className="px-4 py-3 text-xs text-slate-800 dark:text-slate-200 whitespace-nowrap">
                              {entry.actor ? (
                                <span>
                                  <span className="font-medium">{entry.actor.fullName}</span>
                                  <span aria-hidden="true" className="mx-1 text-slate-400">
                                    ·
                                  </span>
                                  <span className="font-mono text-slate-500 dark:text-slate-400">
                                    {entry.actor.username}
                                  </span>
                                </span>
                              ) : (
                                <span className="text-slate-500">
                                  {t('settings.audit.systemActor')}
                                </span>
                              )}
                            </td>
                            <td className="px-4 py-3 text-xs text-slate-800 dark:text-slate-200">
                              <ul className="space-y-1">
                                {entry.changedKeys.map((k) => (
                                  <li key={k} className="font-medium">
                                    {formatAuditKey(k)}
                                  </li>
                                ))}
                              </ul>
                            </td>
                            <td className="px-4 py-3 text-xs text-slate-500 dark:text-slate-400">
                              <ul className="space-y-1">
                                {entry.changedKeys.map((k) => (
                                  <li key={k}>{formatAuditValue(k, entry.previousValues[k])}</li>
                                ))}
                              </ul>
                            </td>
                            <td className="px-4 py-3 text-xs font-medium text-slate-900 dark:text-slate-100">
                              <ul className="space-y-1">
                                {entry.changedKeys.map((k) => (
                                  <li key={k}>{formatAuditValue(k, entry.newValues[k])}</li>
                                ))}
                              </ul>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {auditTotal > AUDIT_PAGE_LIMIT && (
                    <div className="flex items-center justify-between border-t border-slate-200 dark:border-slate-800 px-4 py-3 text-xs text-slate-600 dark:text-slate-400">
                      <span className="tabular-nums">
                        {t('users.showing', {
                          from: auditOffset + 1,
                          to: Math.min(auditOffset + AUDIT_PAGE_LIMIT, auditTotal),
                          total: auditTotal,
                        })}
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={auditOffset === 0}
                          onClick={() => setAuditOffset((prev) => Math.max(0, prev - AUDIT_PAGE_LIMIT))}
                          className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 font-medium hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                        >
                          {t('users.previous')}
                        </button>
                        <button
                          type="button"
                          disabled={auditOffset + AUDIT_PAGE_LIMIT >= auditTotal}
                          onClick={() => setAuditOffset((prev) => prev + AUDIT_PAGE_LIMIT)}
                          className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 font-medium hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                        >
                          {t('users.next')}
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </section>
          </div>
        )}
      </div>
    </Layout>
  );
}
