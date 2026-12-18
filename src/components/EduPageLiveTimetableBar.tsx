import { Calendar, Clock, ExternalLink } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import type { EduPageLivePeriodSlotDto } from '../../shared/schemas.ts';

interface PreviewPeriodSlot {
  periodId: string;
  orderIndex: number;
  label: string;
  labelAr: string | null;
  startTime: string;
  endTime: string;
  isBreak: boolean;
  entry: {
    id: string;
    subjectName: string;
    subjectNameAr: string | null;
    subjectColor: string;
    groupName: string;
    teacherName: string;
    roomName: string;
  } | null;
}

const PREVIEW_PERIODS: PreviewPeriodSlot[] = [
  {
    periodId: 'prev-1',
    orderIndex: 1,
    label: 'Period 1',
    labelAr: 'الحصة 1',
    startTime: '08:45',
    endTime: '09:30',
    isBreak: false,
    entry: {
      id: 'e-1',
      subjectName: 'Mathematics',
      subjectNameAr: 'الرياضيات',
      subjectColor: '#2563EB',
      groupName: 'Grade 10 - Section A',
      teacherName: 'Layla Hassan',
      roomName: 'Room 101',
    },
  },
  {
    periodId: 'prev-2',
    orderIndex: 2,
    label: 'Period 2',
    labelAr: 'الحصة 2',
    startTime: '09:30',
    endTime: '10:15',
    isBreak: false,
    entry: {
      id: 'e-2',
      subjectName: 'Physics',
      subjectNameAr: 'الفيزياء',
      subjectColor: '#059669',
      groupName: 'Grade 10 - Section A',
      teacherName: 'Omar Mansour',
      roomName: 'Science Lab 1',
    },
  },
  {
    periodId: 'prev-3',
    orderIndex: 3,
    label: 'Period 3',
    labelAr: 'الحصة 3',
    startTime: '10:35',
    endTime: '11:20',
    isBreak: false,
    entry: {
      id: 'e-3',
      subjectName: 'English',
      subjectNameAr: 'اللغة الإنجليزية',
      subjectColor: '#7C3AED',
      groupName: 'Grade 10 - Section A',
      teacherName: 'Sarah Jenkins',
      roomName: 'Room 204',
    },
  },
  {
    periodId: 'prev-4',
    orderIndex: 4,
    label: 'Period 4',
    labelAr: 'الحصة 4',
    startTime: '11:20',
    endTime: '12:05',
    isBreak: false,
    entry: {
      id: 'e-4',
      subjectName: 'Chemistry',
      subjectNameAr: 'الكيمياء',
      subjectColor: '#D97706',
      groupName: 'Grade 10 - Section A',
      teacherName: 'Fatimah Al-Zahrani',
      roomName: 'Lab 2',
    },
  },
  {
    periodId: 'prev-5',
    orderIndex: 5,
    label: 'Period 5',
    labelAr: 'الحصة 5',
    startTime: '12:35',
    endTime: '13:20',
    isBreak: false,
    entry: {
      id: 'e-5',
      subjectName: 'Arabic Literature',
      subjectNameAr: 'اللغة العربية',
      subjectColor: '#0284C7',
      groupName: 'Grade 10 - Section A',
      teacherName: 'Tariq Al-Hashimi',
      roomName: 'Room 101',
    },
  },
  {
    periodId: 'prev-6',
    orderIndex: 6,
    label: 'Period 6',
    labelAr: 'الحصة 6',
    startTime: '13:40',
    endTime: '14:25',
    isBreak: false,
    entry: {
      id: 'e-6',
      subjectName: 'Computer Science',
      subjectNameAr: 'علوم الحاسوب',
      subjectColor: '#4F46E5',
      groupName: 'Grade 10 - Section A',
      teacherName: 'Zaid Al-Qadi',
      roomName: 'IT Lab',
    },
  },
  {
    periodId: 'prev-7',
    orderIndex: 7,
    label: 'Period 7',
    labelAr: 'الحصة 7',
    startTime: '14:25',
    endTime: '15:10',
    isBreak: false,
    entry: {
      id: 'e-7',
      subjectName: 'Physical Education',
      subjectNameAr: 'التربية الرياضية',
      subjectColor: '#16A34A',
      groupName: 'Grade 10 - Section A',
      teacherName: 'Kareem Haddad',
      roomName: 'Sports Hall',
    },
  },
];

function parseHmToSeconds(hm: string): number {
  const [hStr, mStr] = hm.split(':');
  const h = Number(hStr);
  const m = Number(mStr);
  if (Number.isNaN(h) || Number.isNaN(m)) return -1;
  return h * 3600 + m * 60;
}

function formatRemaining(seconds: number): string {
  const clamped = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export interface EduPageLiveTimetableBarProps {
  slots?: EduPageLivePeriodSlotDto[];
  isLoading?: boolean;
  isPreviewMode?: boolean;
  academicYearName?: string | null;
}

export function EduPageLiveTimetableBar({
  slots,
  isLoading = false,
  isPreviewMode = false,
  academicYearName,
}: EduPageLiveTimetableBarProps) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const isAr = i18n.language === 'ar';

  const [selectedSlot, setSelectedSlot] = useState<EduPageLivePeriodSlotDto | null>(null);
  const [nowSeconds, setNowSeconds] = useState(() => {
    const d = new Date();
    return d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds();
  });

  useEffect(() => {
    const timer = setInterval(() => {
      const d = new Date();
      setNowSeconds(d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const todayStr = useMemo(() => {
    const now = new Date();
    return `${now.getDate()}.${now.getMonth() + 1}.`;
  }, []);

  const displaySlots = useMemo(() => {
    if (isPreviewMode) {
      return PREVIEW_PERIODS;
    }
    const list = slots ?? [];
    return list.filter((s) => !s.isBreak || s.entry !== null);
  }, [isPreviewMode, slots]);

  const activeInfo = useMemo(() => {
    for (const slot of displaySlots) {
      const start = parseHmToSeconds(slot.startTime);
      const end = parseHmToSeconds(slot.endTime);
      if (start >= 0 && end > start && nowSeconds >= start && nowSeconds < end) {
        return {
          periodId: slot.periodId,
          orderIndex: slot.orderIndex,
          remaining: formatRemaining(end - nowSeconds),
          isLive: true,
        };
      }
    }
    if (isPreviewMode && displaySlots[1]) {
      return {
        periodId: displaySlots[1].periodId,
        orderIndex: displaySlots[1].orderIndex,
        remaining: '01:20',
        isLive: false,
      };
    }
    return null;
  }, [displaySlots, isPreviewMode, nowSeconds]);

  return (
    <div className="rounded-2xl border border-slate-700/60 bg-[#16273d] text-white overflow-hidden shadow-lg">
      {/* Top Header inside widget */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 bg-[#111f33] border-b border-slate-700/50">
        <div className="flex items-center gap-2.5">
          <Calendar className="h-4 w-4 text-blue-400" />
          <span className="text-xs sm:text-sm font-bold tracking-wide">
            {t('edupage.timetableToday', { date: todayStr })}
          </span>
          {academicYearName && (
            <span className="hidden sm:inline-block text-[11px] font-mono text-slate-400 px-2 py-0.5 rounded bg-slate-800/80">
              {academicYearName}
            </span>
          )}
        </div>

        {/* Active Period Countdown Pill */}
        <div className="flex items-center gap-2">
          {activeInfo ? (
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-xs font-semibold tabular-nums">
              <Clock className="h-3.5 w-3.5 animate-pulse" />
              <span>
                {isAr
                  ? `الحصة ${activeInfo.orderIndex} · متبقي ${activeInfo.remaining}`
                  : `${activeInfo.orderIndex}. period ${activeInfo.remaining}`}
              </span>
            </div>
          ) : (
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-700/50 border border-slate-600/60 text-slate-300 text-xs font-medium">
              <Clock className="h-3.5 w-3.5" />
              <span>
                {isAr
                  ? `${displaySlots.length} حصص مجدولة`
                  : `${displaySlots.length} periods configured`}
              </span>
            </div>
          )}

          <button
            type="button"
            onClick={() => navigate('/timetable')}
            className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-white transition-colors cursor-pointer"
          >
            <span>{isAr ? 'عرض الجدول' : 'View Timetable'}</span>
            <ExternalLink className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* Horizontal Periods Grid */}
      <div className="overflow-x-auto p-2 scrollbar-thin">
        {isLoading && !isPreviewMode ? (
          <div className="flex items-stretch gap-1.5 min-w-[680px]">
            {[1, 2, 3, 4, 5, 6, 7].map((n) => (
              <div
                key={n}
                className="flex-1 min-w-[90px] h-16 rounded-lg bg-[#1b314d] animate-pulse"
              />
            ))}
          </div>
        ) : displaySlots.length === 0 ? (
          <div className="py-4 text-center text-xs text-slate-300">
            {isAr
              ? 'لا توجد حصص زمنية مسجلة في قاعدة البيانات حتى الآن. انتقل إلى القاعات والحصص لإعداد الجدول.'
              : 'No periods configured in the database yet. Open Rooms & Periods setup to add bell times.'}
          </div>
        ) : (
          <div className="flex items-stretch gap-1.5 min-w-[680px]">
            {displaySlots.map((slot) => {
              const isActive = activeInfo?.periodId === slot.periodId;
              const subjectLabel = slot.entry
                ? isAr && slot.entry.subjectNameAr
                  ? slot.entry.subjectNameAr
                  : slot.entry.subjectName
                : isAr && slot.labelAr
                  ? slot.labelAr
                  : slot.label;

              return (
                <button
                  key={slot.periodId}
                  type="button"
                  onClick={() => setSelectedSlot(slot)}
                  className={`flex-1 min-w-[90px] p-2.5 rounded-lg text-center transition-all cursor-pointer ${
                    isActive
                      ? 'bg-[#294d3d] border-2 border-emerald-400 shadow-md scale-[1.02]'
                      : 'bg-[#1b314d] hover:bg-[#233d5e] border border-slate-700/60'
                  }`}
                >
                  <div className="text-xs font-bold text-slate-200">{slot.orderIndex}</div>
                  <div
                    className={`text-[11px] font-semibold truncate mt-1 ${
                      slot.entry ? 'text-slate-100' : 'text-slate-400'
                    }`}
                  >
                    {subjectLabel}
                  </div>
                  <div className="text-[10px] text-slate-300/80 tabular-nums mt-0.5">
                    {slot.startTime} - {slot.endTime}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Slot Details Drawer / Popover when tapped */}
      {selectedSlot && (
        <div className="p-3 bg-[#13233a] border-t border-slate-700/50 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-bold text-emerald-400">
              {t('edupage.periodLabel', { num: selectedSlot.orderIndex })}:
            </span>
            {selectedSlot.entry ? (
              <>
                <span className="font-semibold text-white">
                  {isAr && selectedSlot.entry.subjectNameAr
                    ? selectedSlot.entry.subjectNameAr
                    : selectedSlot.entry.subjectName}
                </span>
                <span className="text-slate-400">· {selectedSlot.entry.groupName}</span>
                <span className="text-slate-400">· {selectedSlot.entry.roomName}</span>
                <span className="text-slate-300">({selectedSlot.entry.teacherName})</span>
              </>
            ) : (
              <span className="text-slate-300">
                {isAr
                  ? 'فترة حرة / لم يتم تعيين حصة دراسية لهذا الوقت اليوم'
                  : 'Free slot / no scheduled class assigned for today'}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => setSelectedSlot(null)}
            className="text-xs text-slate-400 hover:text-white cursor-pointer"
          >
            {t('edupage.close')}
          </button>
        </div>
      )}
    </div>
  );
}
