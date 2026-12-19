import { zodResolver } from '@hookform/resolvers/zod';
import {
  ArrowLeft,
  ArrowRight,
  BookOpenCheck,
  Check,
  CheckCircle2,
  ClipboardCopy,
  Languages,
  Moon,
  Search,
  Sun,
  UserPlus,
} from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import {
  submitApplicationSchema,
  type ApplicationStatus,
  type PublicApplicationStatusDto,
  type SubmitApplicationInput,
} from '../../shared/schemas.ts';
import { useTheme } from '../contexts/ThemeContext.tsx';
import { apiRequest, ApiError } from '../lib/api.ts';

const STATUS_BADGE_CLASS: Record<ApplicationStatus, string> = {
  pending:
    'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900',
  under_review:
    'bg-blue-50 text-blue-800 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-900',
  approved:
    'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900',
  rejected:
    'bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-900',
  enrolled:
    'bg-indigo-50 text-indigo-800 border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300 dark:border-indigo-900',
};

const GRADE_OPTIONS_AR = [
  'الروضة الأولى (KG1)',
  'الروضة الثانية (KG2)',
  'الصف الأول',
  'الصف الثاني',
  'الصف الثالث',
  'الصف الرابع',
  'الصف الخامس',
  'الصف السادس',
  'الصف السابع',
  'الصف الثامن',
  'الصف التاسع',
  'الصف العاشر',
  'الصف الحادي عشر',
  'الصف الثاني عشر',
];

const GRADE_OPTIONS_EN = [
  'KG1',
  'KG2',
  'Grade 1',
  'Grade 2',
  'Grade 3',
  'Grade 4',
  'Grade 5',
  'Grade 6',
  'Grade 7',
  'Grade 8',
  'Grade 9',
  'Grade 10',
  'Grade 11',
  'Grade 12',
];

export function ApplyPage() {
  const { t, i18n } = useTranslation();
  const { theme, toggleTheme } = useTheme();
  const isAr = i18n.language === 'ar';
  const nextLang = isAr ? 'en' : 'ar';
  const BackIcon = isAr ? ArrowRight : ArrowLeft;

  const [activeTab, setActiveTab] = useState<'apply' | 'track'>('apply');
  const [submittedApp, setSubmittedApp] = useState<PublicApplicationStatusDto | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);

  const [lookupCode, setLookupCode] = useState('');
  const [lookupPhone, setLookupPhone] = useState('');
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [lookupResult, setLookupResult] = useState<PublicApplicationStatusDto | null>(null);

  const form = useForm<SubmitApplicationInput>({
    resolver: zodResolver(submitApplicationSchema),
    defaultValues: {
      studentFullName: '',
      dateOfBirth: '',
      gender: '',
      requestedGrade: '',
      previousSchool: '',
      guardianName: '',
      guardianPhone: '',
      guardianEmail: '',
      address: '',
      notes: '',
    },
  });

  const gradeOptions = isAr ? GRADE_OPTIONS_AR : GRADE_OPTIONS_EN;

  const handleToggleLanguage = () => {
    void i18n.changeLanguage(nextLang);
    document.documentElement.lang = nextLang;
    document.documentElement.dir = nextLang === 'ar' ? 'rtl' : 'ltr';
  };

  const handleSubmit = async (values: SubmitApplicationInput) => {
    setSubmitError(null);
    try {
      const response = await apiRequest<{ ok: true; application: PublicApplicationStatusDto }>(
        '/api/admissions/apply',
        {
          method: 'POST',
          body: {
            studentFullName: values.studentFullName,
            dateOfBirth: values.dateOfBirth || null,
            gender: values.gender || null,
            requestedGrade: values.requestedGrade,
            previousSchool: values.previousSchool || '',
            guardianName: values.guardianName,
            guardianPhone: values.guardianPhone,
            guardianEmail: values.guardianEmail,
            address: values.address || '',
            notes: values.notes || '',
          },
        },
      );
      setSubmittedApp(response.application);
      setLookupCode(response.application.referenceCode);
      setLookupPhone(values.guardianPhone);
      form.reset();
    } catch (error) {
      if (error instanceof ApiError) {
        setSubmitError(error.message);
      } else {
        setSubmitError(
          isAr ? 'حدث خطأ أثناء إرسال الطلب. يرجى المحاولة مرة أخرى.' : 'Failed to submit application.',
        );
      }
    }
  };

  const handleCopyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      // Clipboard API may be unavailable in restricted contexts
    }
  };

  const handleTrackSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLookupError(null);
    setLookupResult(null);
    if (!lookupCode.trim() || !lookupPhone.trim()) {
      setLookupError(
        isAr
          ? 'يرجى إدخال رقم الطلب ورقم هاتف ولي الأمر.'
          : 'Please enter both reference code and guardian phone number.',
      );
      return;
    }

    setLookupLoading(true);
    try {
      const params = new URLSearchParams({
        code: lookupCode.trim().toUpperCase(),
        phone: lookupPhone.trim(),
      });
      const response = await apiRequest<{ application: PublicApplicationStatusDto }>(
        `/api/admissions/status?${params.toString()}`,
      );
      setLookupResult(response.application);
    } catch (error) {
      if (error instanceof ApiError) {
        setLookupError(error.message);
      } else {
        setLookupError(
          isAr ? 'تعذر البحث عن الطلب حالياً.' : 'Unable to check application status right now.',
        );
      }
    } finally {
      setLookupLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#090d16] text-slate-900 dark:text-slate-100 flex flex-col">
      <header className="sticky top-0 z-30 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm">
        <div className="mx-auto flex h-16 max-w-4xl items-center justify-between px-4 sm:px-6 gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-600 text-white">
              <BookOpenCheck className="h-4.5 w-4.5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-bold tracking-tight truncate">{t('app.name')}</p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {t('admissions.portalSubtitle')}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleToggleLanguage}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Languages className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t(`lang.${nextLang}`)}</span>
            </button>
            <button
              type="button"
              onClick={toggleTheme}
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              aria-label={theme === 'dark' ? t('theme.light') : t('theme.dark')}
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <Link
              to="/login"
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-slate-100 px-3 text-xs font-semibold text-white dark:text-slate-900 hover:opacity-90"
            >
              <BackIcon className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">{t('admissions.backToLogin')}</span>
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-4xl flex-1 px-4 sm:px-6 py-8 space-y-6">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 shadow-xs space-y-2">
          <div className="inline-flex items-center gap-2 rounded-lg bg-blue-50 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-900 px-3 py-1 text-xs font-semibold text-blue-700 dark:text-blue-300">
            <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t('admissions.publicBadge')}</span>
          </div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-slate-100 pt-1">
            {t('admissions.publicTitle')}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed max-w-2xl">
            {t('admissions.publicDescription')}
          </p>
        </div>

        <div className="flex gap-2 border-b border-slate-200 dark:border-slate-800">
          <button
            type="button"
            onClick={() => {
              setActiveTab('apply');
              setLookupError(null);
            }}
            className={`px-4 py-2.5 text-sm font-semibold border-b-2 transition-colors cursor-pointer ${
              activeTab === 'apply'
                ? 'border-blue-600 text-blue-600 dark:text-blue-400'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            {t('admissions.tabApply')}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('track')}
            className={`px-4 py-2.5 text-sm font-semibold border-b-2 transition-colors cursor-pointer ${
              activeTab === 'track'
                ? 'border-blue-600 text-blue-600 dark:text-blue-400'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            {t('admissions.tabTrack')}
          </button>
        </div>

        {activeTab === 'apply' ? (
          submittedApp ? (
            <div className="rounded-2xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30 p-6 sm:p-8 space-y-5">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="h-7 w-7 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <h2 className="text-lg font-bold text-emerald-900 dark:text-emerald-200">
                    {t('admissions.submitSuccessTitle')}
                  </h2>
                  <p className="text-sm text-emerald-800 dark:text-emerald-300">
                    {t('admissions.submitSuccessBody')}
                  </p>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-white dark:bg-slate-900 p-4">
                <div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {t('admissions.referenceCode')}
                  </p>
                  <p className="font-mono text-xl font-extrabold tracking-wider text-slate-900 dark:text-slate-100 mt-0.5">
                    {submittedApp.referenceCode}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleCopyCode(submittedApp.referenceCode)}
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-4 py-2 text-xs font-semibold text-white cursor-pointer"
                >
                  {copiedCode ? (
                    <>
                      <Check className="h-3.5 w-3.5" />
                      <span>{t('admissions.copied')}</span>
                    </>
                  ) : (
                    <>
                      <ClipboardCopy className="h-3.5 w-3.5" />
                      <span>{t('admissions.copyCode')}</span>
                    </>
                  )}
                </button>
              </div>

              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={() => setActiveTab('track')}
                  className="rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2 text-xs font-semibold text-white cursor-pointer"
                >
                  {t('admissions.tabTrack')}
                </button>
                <button
                  type="button"
                  onClick={() => setSubmittedApp(null)}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  {t('admissions.submitAnother')}
                </button>
              </div>
            </div>
          ) : (
            <form
              onSubmit={form.handleSubmit(handleSubmit)}
              className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 shadow-xs space-y-6"
              noValidate
            >
              {submitError && (
                <div className="rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm text-rose-700 dark:text-rose-300">
                  {submitError}
                </div>
              )}

              <section className="space-y-4">
                <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 border-b border-slate-100 dark:border-slate-800 pb-2">
                  {t('admissions.studentSection')}
                </h2>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="sm:col-span-2">
                    <label
                      htmlFor="apply-student-name"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      {t('admissions.studentFullName')} *
                    </label>
                    <input
                      id="apply-student-name"
                      type="text"
                      {...form.register('studentFullName')}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                    />
                    {form.formState.errors.studentFullName && (
                      <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                        {form.formState.errors.studentFullName.message}
                      </p>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="apply-grade"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      {t('admissions.requestedGrade')} *
                    </label>
                    <select
                      id="apply-grade"
                      {...form.register('requestedGrade')}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                    >
                      <option value="">{t('admissions.selectGrade')}</option>
                      {gradeOptions.map((g) => (
                        <option key={g} value={g}>
                          {g}
                        </option>
                      ))}
                    </select>
                    {form.formState.errors.requestedGrade && (
                      <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                        {form.formState.errors.requestedGrade.message}
                      </p>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="apply-dob"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      {t('admissions.dateOfBirth')}
                    </label>
                    <input
                      id="apply-dob"
                      type="date"
                      {...form.register('dateOfBirth')}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                    />
                    {form.formState.errors.dateOfBirth && (
                      <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                        {form.formState.errors.dateOfBirth.message}
                      </p>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="apply-gender"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      {t('admissions.gender')}
                    </label>
                    <select
                      id="apply-gender"
                      {...form.register('gender')}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                    >
                      <option value="">{t('admissions.genderUnset')}</option>
                      <option value="male">{t('admissions.genderMale')}</option>
                      <option value="female">{t('admissions.genderFemale')}</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="apply-prev-school"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      {t('admissions.previousSchool')}
                    </label>
                    <input
                      id="apply-prev-school"
                      type="text"
                      {...form.register('previousSchool')}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                    />
                  </div>
                </div>
              </section>

              <section className="space-y-4">
                <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 border-b border-slate-100 dark:border-slate-800 pb-2">
                  {t('admissions.guardianSection')}
                </h2>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="sm:col-span-2">
                    <label
                      htmlFor="apply-guardian-name"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      {t('admissions.guardianName')} *
                    </label>
                    <input
                      id="apply-guardian-name"
                      type="text"
                      {...form.register('guardianName')}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                    />
                    {form.formState.errors.guardianName && (
                      <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                        {form.formState.errors.guardianName.message}
                      </p>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="apply-guardian-phone"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      {t('admissions.guardianPhone')} *
                    </label>
                    <input
                      id="apply-guardian-phone"
                      type="tel"
                      dir="ltr"
                      {...form.register('guardianPhone')}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                    />
                    {form.formState.errors.guardianPhone && (
                      <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                        {form.formState.errors.guardianPhone.message}
                      </p>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="apply-guardian-email"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      {t('admissions.guardianEmail')} *
                    </label>
                    <input
                      id="apply-guardian-email"
                      type="email"
                      dir="ltr"
                      {...form.register('guardianEmail')}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                    />
                    {form.formState.errors.guardianEmail && (
                      <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                        {form.formState.errors.guardianEmail.message}
                      </p>
                    )}
                  </div>

                  <div className="sm:col-span-2">
                    <label
                      htmlFor="apply-address"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      {t('admissions.address')}
                    </label>
                    <input
                      id="apply-address"
                      type="text"
                      {...form.register('address')}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label
                      htmlFor="apply-notes"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      {t('admissions.notes')}
                    </label>
                    <textarea
                      id="apply-notes"
                      rows={3}
                      {...form.register('notes')}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                    />
                  </div>
                </div>
              </section>

              <div className="flex items-center justify-end pt-2 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="submit"
                  disabled={form.formState.isSubmitting}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-6 py-3 text-sm font-semibold text-white transition-colors min-h-[44px] cursor-pointer"
                >
                  <UserPlus className="h-4 w-4" aria-hidden="true" />
                  <span>
                    {form.formState.isSubmitting
                      ? t('admissions.submitting')
                      : t('admissions.submitButton')}
                  </span>
                </button>
              </div>
            </form>
          )
        ) : (
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 shadow-xs space-y-6">
            <form onSubmit={handleTrackSubmit} className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
              <div>
                <label
                  htmlFor="track-code"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  {t('admissions.referenceCode')}
                </label>
                <input
                  id="track-code"
                  type="text"
                  dir="ltr"
                  placeholder="ADM-2026-XXXXXX"
                  value={lookupCode}
                  onChange={(e) => setLookupCode(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm font-mono focus-visible:outline-2 focus-visible:outline-blue-600"
                />
              </div>

              <div>
                <label
                  htmlFor="track-phone"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  {t('admissions.guardianPhone')}
                </label>
                <input
                  id="track-phone"
                  type="tel"
                  dir="ltr"
                  value={lookupPhone}
                  onChange={(e) => setLookupPhone(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                />
              </div>

              <button
                type="submit"
                disabled={lookupLoading}
                className="inline-flex h-[42px] items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-4 text-sm font-semibold text-white cursor-pointer"
              >
                <Search className="h-4 w-4" aria-hidden="true" />
                <span>{lookupLoading ? t('common.loading') : t('admissions.checkStatus')}</span>
              </button>
            </form>

            {lookupError && (
              <div className="rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm text-rose-700 dark:text-rose-300">
                {lookupError}
              </div>
            )}

            {lookupResult && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950/50 p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-mono text-xs text-slate-500">{lookupResult.referenceCode}</p>
                    <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                      {lookupResult.studentFullName}
                    </h3>
                  </div>
                  <span
                    className={`inline-flex items-center rounded-md border px-2.5 py-1 text-xs font-semibold ${STATUS_BADGE_CLASS[lookupResult.status]}`}
                  >
                    {t(`admissions.statuses.${lookupResult.status}`)}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs text-slate-600 dark:text-slate-400">
                  <p>
                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                      {t('admissions.requestedGrade')}:
                    </span>{' '}
                    {lookupResult.requestedGrade}
                  </p>
                  <p>
                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                      {t('admissions.submittedAt')}:
                    </span>{' '}
                    {new Date(lookupResult.createdAt).toLocaleDateString(isAr ? 'ar' : 'en')}
                  </p>
                </div>

                {lookupResult.reviewNotes && (
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 text-xs text-slate-700 dark:text-slate-300">
                    <p className="font-semibold mb-1">{t('admissions.reviewNotes')}:</p>
                    <p>{lookupResult.reviewNotes}</p>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
