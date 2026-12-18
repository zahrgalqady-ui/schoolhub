import { ArrowUp, ChevronRight, X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import type { EduPageLiveBarResponseDto } from '../../shared/schemas.ts';

interface EduPageAlertBannersProps {
  onOpenPayments?: () => void;
  onOpenSetup?: () => void;
  isPreviewMode?: boolean;
  liveData?: EduPageLiveBarResponseDto;
}

export function EduPageAlertBanners({
  onOpenPayments,
  onOpenSetup,
  isPreviewMode = false,
  liveData,
}: EduPageAlertBannersProps) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const isAr = i18n.language === 'ar';

  const [invoiceDismissed, setInvoiceDismissed] = useState(false);
  const [importDismissed, setImportDismissed] = useState(false);

  const showInvoiceBanner = isPreviewMode
    ? !invoiceDismissed
    : !invoiceDismissed && (liveData?.unpaidInvoicesCount ?? 0) > 0;

  const showSetupBanner = isPreviewMode
    ? !importDismissed
    : !importDismissed && Boolean(liveData?.setupStatus.needsSetup);

  if (!showInvoiceBanner && !showSetupBanner) {
    return null;
  }

  const latestInvoice = liveData?.latestUnpaidInvoice;
  const invoiceTitle = latestInvoice
    ? isAr
      ? `تم تسجيل مطالبة مالية غير مسددة (${latestInvoice.invoiceNumber}) — ${(latestInvoice.amountCents / 100).toLocaleString()} ${latestInvoice.currency}`
      : `We have registered an unpaid invoice (${latestInvoice.invoiceNumber}) — ${(latestInvoice.amountCents / 100).toLocaleString()} ${latestInvoice.currency}`
    : t('edupage.unpaidInvoiceTitle');

  const missingParts: string[] = [];
  if (liveData?.setupStatus) {
    if (liveData.setupStatus.groupsCount === 0) missingParts.push(isAr ? 'الصفوف' : 'classes');
    if (liveData.setupStatus.subjectsCount === 0) missingParts.push(isAr ? 'المواد' : 'subjects');
    if (liveData.setupStatus.studentsCount === 0) missingParts.push(isAr ? 'الطلاب' : 'students');
    if (liveData.setupStatus.periodsCount === 0) missingParts.push(isAr ? 'أوقات الجرس' : 'bell times');
  }

  const setupBody =
    !isPreviewMode && missingParts.length > 0
      ? isAr
        ? `العناصر التالية غير مكتملة في قاعدة البيانات للعام الدراسي ${liveData?.academicYearName ?? 'الحالي'}: ${missingParts.join('، ')}.`
        : `The following items are missing in the database for school year ${liveData?.academicYearName ?? 'current'}: ${missingParts.join(', ')}.`
      : t('edupage.importNewSchoolYearBody');

  return (
    <div className="space-y-3">
      {/* 1. Unpaid Invoice Alert Banner */}
      {showInvoiceBanner && (
        <div className="flex items-start justify-between gap-3 p-4 rounded-xl border border-red-200 dark:border-red-900/60 bg-[#fee8e8] dark:bg-red-950/30 text-slate-800 dark:text-red-200 shadow-xs">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="p-2 rounded-full border-2 border-red-400 text-red-500 bg-white dark:bg-slate-900 shrink-0">
              <ArrowUp className="h-5 w-5 stroke-[2.5]" />
            </div>
            <div className="min-w-0">
              <h4 className="text-sm font-semibold text-slate-900 dark:text-red-100 leading-snug">
                {invoiceTitle}
              </h4>
              <button
                type="button"
                onClick={() => {
                  if (onOpenPayments) {
                    onOpenPayments();
                  } else {
                    navigate('/account');
                  }
                }}
                className="inline-flex items-center gap-1 text-xs font-bold text-red-600 dark:text-red-400 hover:underline mt-1.5 cursor-pointer"
              >
                <span>{t('edupage.unpaidInvoiceAction')}</span>
                <ChevronRight className="h-3.5 w-3.5 rtl:rotate-180" />
              </button>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setInvoiceDismissed(true)}
            className="p-1 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-red-100 dark:hover:bg-red-900/40 cursor-pointer"
            aria-label={t('edupage.dismiss')}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* 2. Import to New School Year Alert Banner */}
      {showSetupBanner && (
        <div className="flex items-start justify-between gap-3 p-4 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-[#fff0ed] dark:bg-rose-950/30 text-slate-800 dark:text-rose-200 shadow-xs">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="p-2 rounded-full border-2 border-rose-400 text-rose-500 bg-white dark:bg-slate-900 shrink-0">
              <ArrowUp className="h-5 w-5 stroke-[2.5]" />
            </div>
            <div className="min-w-0">
              <h4 className="text-sm font-bold text-slate-900 dark:text-rose-100">
                {t('edupage.importNewSchoolYearTitle')}
              </h4>
              <p className="text-xs text-slate-600 dark:text-rose-300/80 mt-1 leading-relaxed">
                {setupBody}
              </p>
              <button
                type="button"
                onClick={() => {
                  if (onOpenSetup) {
                    onOpenSetup();
                  } else {
                    navigate('/setup');
                  }
                }}
                className="inline-flex items-center gap-1 text-xs font-bold text-rose-700 dark:text-rose-400 hover:underline mt-1.5 cursor-pointer"
              >
                <span>{t('edupage.importAction')}</span>
                <ChevronRight className="h-3.5 w-3.5 rtl:rotate-180" />
              </button>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setImportDismissed(true)}
            className="p-1 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-rose-100 dark:hover:bg-rose-900/40 cursor-pointer"
            aria-label={t('edupage.dismiss')}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
    </div>
  );
}
