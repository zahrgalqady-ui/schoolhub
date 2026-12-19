import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bell,
  BookOpen,
  BookOpenCheck,
  BookText,
  Building2,
  CalendarDays,
  CheckCheck,
  ClipboardCheck,
  GraduationCap,
  Languages,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquare,
  Moon,
  Settings,
  Sun,
  UserCog,
  UserPlus,
  Users,
  UsersRound,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink, useNavigate } from 'react-router-dom';
import type {
  EduPageLiveBarResponseDto,
  NotificationDto,
  NotificationsResponseDto,
  SupportedLang,
} from '../../shared/schemas.ts';
import { useAuth } from '../contexts/AuthContext.tsx';
import { useSync } from '../contexts/SyncContext.tsx';
import { useTheme } from '../contexts/ThemeContext.tsx';
import { apiRequest } from '../lib/api.ts';

interface LayoutProps {
  pageTitle: string;
  children: ReactNode;
}

const PREVIEW_NOTIFICATIONS: NotificationDto[] = [
  {
    id: '95000000-0000-4000-8000-000000000001',
    type: 'announcement',
    title: 'Midterm Schedule Published',
    body: 'Check the updated weekly timetable for Science Lab slots.',
    link: '/messages',
    isRead: false,
    createdAt: '2026-12-11T05:15:00.000Z',
  },
  {
    id: '95000000-0000-4000-8000-000000000002',
    type: 'message',
    title: 'Lab Safety Reminder',
    body: 'Layla Hassan: Please remind students to bring lab notebooks.',
    link: '/messages',
    isRead: false,
    createdAt: '2026-12-10T14:20:00.000Z',
  },
];

export function Layout({ pageTitle, children }: LayoutProps) {
  const { t, i18n } = useTranslation();
  const { user, isPreviewMode, logout, switchLanguage } = useAuth();
  const sync = useSync();
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [unsentLogoutCount, setUnsentLogoutCount] = useState<number | null>(null);
  const [previewNotifs, setPreviewNotifs] = useState<NotificationDto[]>(PREVIEW_NOTIFICATIONS);
  const [infoModal, setInfoModal] = useState<{ title: string; content: string } | null>(null);
  const [aiChatOpen, setAiChatOpen] = useState(false);
  const [aiMessages, setAiMessages] = useState<Array<{ role: 'user' | 'assistant'; text: string }>>([
    {
      role: 'assistant',
      text: i18n.language === 'ar'
        ? 'أهلاً بك! أنا مساعد SchoolHub الذكي مدعوم بنظام Gemini. كيف يمكنني مساعدتك اليوم في جدول الحصص، الحضور، أو إدارة العمليات المدرسية للعام 2026/2027؟'
        : 'Welcome! I am SchoolHub AI assistant powered by Gemini. How can I help you with timetables, attendance, or school operations for academic year 2026/2027?',
    },
  ]);
  const [aiInput, setAiInput] = useState('');
  const [isAiLoading, setIsAiLoading] = useState(false);
  const notifContainerRef = useRef<HTMLDivElement | null>(null);

  const abortControllerRef = useRef<AbortController | null>(null);

  const closeAiChat = () => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsAiLoading(false);
    setAiChatOpen(false);
  };

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  const handleAiSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!aiInput.trim() || isAiLoading || user?.forcePasswordChange) return;
    const isArLang = i18n.language === 'ar';
    const userMsg = aiInput.trim();
    setAiInput('');
    setAiMessages((prev) => [...prev, { role: 'user', text: userMsg }]);
    setIsAiLoading(true);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    const appendOrUpdateAssistant = (text: string, hasInserted: boolean) => {
      setAiMessages((prev) => {
        const copy = [...prev];
        if (hasInserted && copy[copy.length - 1]?.role === 'assistant') {
          copy[copy.length - 1] = { role: 'assistant', text };
        } else {
          copy.push({ role: 'assistant', text });
        }
        return copy;
      });
    };

    try {
      const response = await fetch('/api/ai/chat', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify({ prompt: userMsg, stream: true }),
        signal: controller.signal,
      });

      if (!response.ok || !response.body) {
        let serverMessage = '';
        try {
          const errBody = (await response.json()) as { error?: unknown };
          if (typeof errBody?.error === 'string' && errBody.error.trim()) {
            serverMessage = errBody.error.trim();
          }
        } catch {
          // Ignore JSON parse errors on non-JSON error responses
        }
        if (response.status === 401) {
          throw new Error(
            isArLang
              ? 'يرجى تسجيل الدخول لاستخدام مساعد الذكاء الاصطناعي.'
              : 'Please sign in to use the AI assistant.',
          );
        }
        throw new Error(
          serverMessage ||
            (isArLang
              ? 'تعذر بدء الاتصال بمساعد الذكاء الاصطناعي.'
              : 'Failed to start AI stream.'),
        );
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let accumulatedText = '';
      let hasAssistantBubble = false;
      let doneStreaming = false;

      const processLine = (rawLine: string) => {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) return;
        const dataStr = line.slice(5).trim();
        if (dataStr === '[DONE]') {
          doneStreaming = true;
          return;
        }
        if (!dataStr) return;
        try {
          const parsed = JSON.parse(dataStr) as { text?: unknown; error?: unknown };
          if (typeof parsed.text === 'string' && parsed.text) {
            accumulatedText += parsed.text;
            appendOrUpdateAssistant(accumulatedText, hasAssistantBubble);
            hasAssistantBubble = true;
          } else if (typeof parsed.error === 'string' && parsed.error) {
            accumulatedText = accumulatedText
              ? `${accumulatedText}\n\n${parsed.error}`
              : parsed.error;
            appendOrUpdateAssistant(accumulatedText, hasAssistantBubble);
            hasAssistantBubble = true;
          }
        } catch {
          // Ignore malformed SSE event chunks
        }
      };

      while (!doneStreaming) {
        const { value, done } = await reader.read();
        if (done) {
          buffer += decoder.decode();
          if (buffer) {
            processLine(buffer);
          }
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          processLine(line);
          if (doneStreaming) break;
        }
      }

      if (!accumulatedText) {
        appendOrUpdateAssistant(
          isArLang ? 'لم يتم توليد أي رد.' : 'No response generated.',
          hasAssistantBubble,
        );
      }
    } catch (err: unknown) {
      if (err instanceof Error && err.name === 'AbortError') return;
      const message =
        err instanceof Error && err.message
          ? err.message
          : isArLang
            ? 'عذراً، حدث خطأ أثناء الاتصال بمساعد الذكاء الاصطناعي.'
            : 'Sorry, an error occurred while communicating with the AI assistant.';
      setAiMessages((prev) => [...prev, { role: 'assistant', text: message }]);
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      setIsAiLoading(false);
    }
  };

  const currentLang: SupportedLang = i18n.language === 'ar' ? 'ar' : 'en';
  const nextLang: SupportedLang = currentLang === 'en' ? 'ar' : 'en';
  const isAr = currentLang === 'ar';

  const notificationsQuery = useQuery<NotificationsResponseDto>({
    queryKey: ['notifications', 'bell'],
    enabled: !isPreviewMode && Boolean(user) && !user?.forcePasswordChange,
    staleTime: 10_000,
    refetchInterval: 15_000,
    queryFn: () => apiRequest<NotificationsResponseDto>('/api/notifications?limit=12&offset=0'),
  });

  const academicYearQuery = useQuery<EduPageLiveBarResponseDto>({
    queryKey: ['edupage', 'live-bar', user?.role],
    enabled: !isPreviewMode && Boolean(user) && !user?.forcePasswordChange,
    staleTime: 30_000,
    queryFn: () => apiRequest<EduPageLiveBarResponseDto>('/api/edupage/live-bar'),
  });

  const markReadMutation = useMutation({
    mutationFn: (id: string) =>
      apiRequest<{ ok: boolean }>(`/api/notifications/${id}/read`, { method: 'PATCH' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });

  const markAllReadMutation = useMutation({
    mutationFn: () =>
      apiRequest<{ ok: boolean }>('/api/notifications/read-all', { method: 'POST' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });

  useEffect(() => {
    if (!notifOpen) return;
    const handleOutsideClick = (event: MouseEvent) => {
      if (
        notifContainerRef.current &&
        !notifContainerRef.current.contains(event.target as Node)
      ) {
        setNotifOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [notifOpen]);

  const notificationsList = isPreviewMode
    ? previewNotifs
    : (notificationsQuery.data?.items ?? []);
  const unreadNotifCount = isPreviewMode
    ? previewNotifs.filter((n) => !n.isRead).length
    : (notificationsQuery.data?.unreadCount ?? 0);

  const handleNotificationClick = (notif: NotificationDto) => {
    if (!notif.isRead) {
      if (isPreviewMode) {
        setPreviewNotifs((prev) =>
          prev.map((n) => (n.id === notif.id ? { ...n, isRead: true } : n)),
        );
      } else if (!user?.forcePasswordChange) {
        void markReadMutation.mutateAsync(notif.id);
      }
    }
    setNotifOpen(false);
    if (notif.link && notif.link.startsWith('/')) {
      navigate(notif.link);
    }
  };

  const handleMarkAllRead = () => {
    if (isPreviewMode) {
      setPreviewNotifs((prev) => prev.map((n) => ({ ...n, isRead: true })));
      return;
    }
    if (user?.forcePasswordChange) {
      return;
    }
    void markAllReadMutation.mutateAsync();
  };

  const handleLanguageSwitch = () => {
    void switchLanguage(nextLang);
  };

  const handleLogout = async () => {
    if (sync.enabled && !isPreviewMode) {
      const check = await sync.prepareLogout({ force: false });
      if (!check.cleared && check.unsentCount > 0) {
        setUnsentLogoutCount(check.unsentCount);
        return;
      }
    }
    void logout();
  };

  const handleForceLogout = async () => {
    setUnsentLogoutCount(null);
    if (sync.enabled && !isPreviewMode) {
      await sync.prepareLogout({ force: true });
    }
    void logout();
  };

  const isStaff = user?.role === 'admin' || user?.role === 'teacher';

  const navItems = useMemo(
    () =>
      [
        {
          to: '/',
          label: t('nav.overview'),
          icon: LayoutDashboard,
          visible: true,
        },
        {
          to: '/timetable',
          label: t('nav.timetable'),
          icon: CalendarDays,
          visible: true,
        },
        {
          to: '/lessons',
          label: t('nav.lessons'),
          icon: BookText,
          visible: true,
        },
        {
          to: '/attendance',
          label: t('nav.attendance'),
          icon: ClipboardCheck,
          visible: true,
        },
        {
          to: '/messages',
          label: t('nav.messages'),
          icon: MessageSquare,
          visible: true,
        },
        {
          to: '/groups',
          label: t('nav.groups'),
          icon: UsersRound,
          visible: isStaff,
        },
        {
          to: '/teachers',
          label: t('nav.teachers'),
          icon: GraduationCap,
          visible: isStaff,
        },
        {
          to: '/subjects',
          label: t('nav.subjects'),
          icon: BookOpen,
          visible: isStaff,
        },
        {
          to: '/setup',
          label: t('nav.setup'),
          icon: Building2,
          visible: isStaff,
        },
        {
          to: '/admissions',
          label: t('nav.admissions'),
          icon: UserPlus,
          visible: user?.role === 'admin',
        },
        {
          to: '/users',
          label: t('nav.users'),
          icon: Users,
          visible: user?.role === 'admin',
        },
        {
          to: '/settings',
          label: t('nav.settings'),
          icon: Settings,
          visible: user?.role === 'admin',
        },
        {
          to: '/account',
          label: t('nav.account'),
          icon: UserCog,
          visible: true,
        },
        {
          to: '/catalog',
          label: t('nav.catalog') || 'Catalog',
          icon: BookOpen,
          visible: true,
        },
      ].filter((item) => item.visible),
    [isStaff, t, user?.role],
  );

  const sidebarContent = (
    <div className="flex h-full flex-col bg-white dark:bg-slate-900 border-e border-slate-200 dark:border-slate-800">
      <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-blue-600 text-white">
            <BookOpenCheck className="h-4 w-4" aria-hidden="true" />
          </div>
          <span className="text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap truncate">
            {t('app.name')}
          </span>
        </div>
        <button
          type="button"
          onClick={() => setMobileMenuOpen(false)}
          className="lg:hidden inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-blue-600"
          aria-label={t('nav.closeMenu')}
        >
          <X className="h-5 w-5" aria-hidden="true" />
        </button>
      </div>

      <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto" aria-label="Primary navigation">
        {navItems.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/'}
              onClick={() => setMobileMenuOpen(false)}
              className={({ isActive }) =>
                [
                  'flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap min-h-[44px]',
                  'focus-visible:outline-2 focus-visible:outline-blue-600',
                  isActive
                    ? 'bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100',
                ].join(' ')
              }
            >
              <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="truncate">{item.label}</span>
            </NavLink>
          );
        })}
      </nav>

      {/* EduPage Style Academic Year Selector at bottom of sidebar */}
      <div className="px-4 py-2.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
        <span className="font-semibold">{t('edupage.academicYear')}:</span>
        <div className="flex items-center gap-1 font-mono font-bold text-slate-800 dark:text-slate-200">
          <span>
            {isPreviewMode
              ? '2026/2027'
              : (academicYearQuery.data?.academicYearName ?? '2026/2027')}
          </span>
        </div>
      </div>

      {user && (
        <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
              {user.fullName}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
              <span>{t(`roles.${user.role}`)}</span>
              <span aria-hidden="true" className="mx-1.5">
                ·
              </span>
              <span className="font-mono">{user.username}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap min-h-[40px] focus-visible:outline-2 focus-visible:outline-blue-600"
          >
            <LogOut className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{isPreviewMode ? t('nav.exitPreview') : t('nav.signOut')}</span>
          </button>
        </div>
      )}
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#090d16] text-slate-900 dark:text-slate-100 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 sticky top-0 h-screen">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer Overlay */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/50"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-72 max-w-[85vw] h-full start-0">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center justify-between gap-4 px-4 sm:px-6 h-16">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                className="lg:hidden inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-blue-600"
                aria-label={t('nav.openMenu')}
              >
                <Menu className="h-5 w-5" aria-hidden="true" />
              </button>
              <h1 className="text-base sm:text-lg font-semibold text-slate-900 dark:text-slate-100 truncate">
                {pageTitle}
              </h1>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {/* EduPage AI Button */}
              <button
                type="button"
                onClick={() => setAiChatOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-md bg-blue-50 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800 px-2.5 py-1.5 text-xs font-bold text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/40 transition-colors cursor-pointer shadow-xs"
                title={t('edupage.aiAssistant')}
                aria-label={isAr ? 'المساعد الذكي' : 'AI Assistant'}
              >
                <span className="font-extrabold tracking-wide">AI</span>
                <span className="hidden sm:inline">{isAr ? 'المساعد الذكي' : 'AI Assistant'}</span>
              </button>

              {/* EduPage Help Button */}
              <button
                type="button"
                onClick={() =>
                  setInfoModal({
                    title: isAr ? 'مركز الدعم والمساعدة' : 'Help & Support Center',
                    content: isAr
                      ? 'دليل النظام: للبدء في العام الدراسي الجديد 2026/2027، تأكد من استيراد المواد والقاعات من معالج الإعدادات، واستخدام معالج المستخدمين لإضافة المعلمين والطلاب.'
                      : 'Documentation: To prepare for school year 2026/2027, ensure subjects and rooms are configured in Setup, and use the Accounts Wizard to enroll faculty and students.',
                  })
                }
                className="hidden md:inline-flex items-center gap-1 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-blue-600 dark:hover:text-blue-400 px-2 py-1.5 cursor-pointer"
              >
                <span>? {t('edupage.getHelp')}</span>
              </button>

              {/* EduPage Logged In Role Pill matching the screenshot */}
              {user && (
                <div className="hidden xl:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
                  <span>{t('edupage.loggedAs', { role: t(`roles.${user.role}`) })}</span>
                </div>
              )}

              {/* Notification Bell with 15s polling */}
              <div className="relative" ref={notifContainerRef}>
                <button
                  type="button"
                  onClick={() => setNotifOpen((prev) => !prev)}
                  className="relative inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors focus-visible:outline-2 focus-visible:outline-blue-600 cursor-pointer"
                  aria-label={t('notifications.title')}
                >
                  <Bell className="h-4 w-4" aria-hidden="true" />
                  {unreadNotifCount > 0 && (
                    <span className="absolute -top-1 -end-1 min-w-[18px] h-[18px] px-1 rounded-full bg-blue-600 text-[10px] font-bold text-white flex items-center justify-center tabular-nums">
                      {unreadNotifCount > 9 ? '9+' : unreadNotifCount}
                    </span>
                  )}
                </button>

                {notifOpen && (
                  <div className="absolute end-0 mt-2 w-80 max-w-[90vw] rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-lg z-50 overflow-hidden">
                    <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 px-4 py-3">
                      <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {t('notifications.title')}
                      </span>
                      {unreadNotifCount > 0 && (
                        <button
                          type="button"
                          onClick={handleMarkAllRead}
                          className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                        >
                          <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
                          {t('notifications.markAllRead')}
                        </button>
                      )}
                    </div>

                    <div className="max-h-80 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                      {notificationsList.length === 0 ? (
                        <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                          {t('notifications.empty')}
                        </div>
                      ) : (
                        notificationsList.map((notif) => (
                          <button
                            key={notif.id}
                            type="button"
                            onClick={() => handleNotificationClick(notif)}
                            className={`w-full text-start px-4 py-3 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer ${
                              !notif.isRead ? 'bg-blue-50/50 dark:bg-blue-950/20' : ''
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <span
                                className={`text-xs font-semibold ${
                                  !notif.isRead
                                    ? 'text-slate-900 dark:text-slate-100'
                                    : 'text-slate-600 dark:text-slate-400'
                                }`}
                              >
                                {notif.title}
                              </span>
                              <span className="text-[11px] text-slate-400 dark:text-slate-500 tabular-nums shrink-0">
                                {new Date(notif.createdAt).toLocaleTimeString([], {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })}
                              </span>
                            </div>
                            <p className="mt-1 text-xs text-slate-600 dark:text-slate-400 line-clamp-2">
                              {notif.body}
                            </p>
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={handleLanguageSwitch}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 min-h-[40px] focus-visible:outline-2 focus-visible:outline-blue-600"
                aria-label={t('lang.switchTo')}
              >
                <Languages className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{t(`lang.${nextLang}`)}</span>
              </button>

              <button
                type="button"
                onClick={toggleTheme}
                className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors focus-visible:outline-2 focus-visible:outline-blue-600"
                aria-label={theme === 'dark' ? t('theme.light') : t('theme.dark')}
                title={theme === 'dark' ? t('theme.light') : t('theme.dark')}
              >
                {theme === 'dark' ? (
                  <Sun className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Moon className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
            </div>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-6xl w-full mx-auto">
          {children}
        </main>
      </div>

      {unsentLogoutCount !== null && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-xl border border-amber-200 dark:border-amber-900/60 bg-white dark:bg-slate-900 p-6 space-y-4">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {t('common.unsentChangesTitle', { defaultValue: 'Unsent offline changes' })}
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              {t('common.unsentChangesBody', {
                count: unsentLogoutCount,
                defaultValue: `You have ${unsentLogoutCount} unsent offline operation(s). Signing out and clearing local data will discard them.`,
              })}
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setUnsentLogoutCount(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={() => void handleForceLogout()}
                className="rounded-lg bg-red-600 hover:bg-red-700 px-4 py-2 text-sm font-semibold text-white"
              >
                {t('common.signOutAndDiscard', { defaultValue: 'Sign out & discard' })}
              </button>
            </div>
          </div>
        </div>
      )}

      {aiChatOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg h-[80vh] max-h-[600px] rounded-2xl border border-blue-200 dark:border-blue-900 bg-white dark:bg-slate-900 flex flex-col shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 px-5 py-4 bg-blue-50/50 dark:bg-blue-950/30">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-600 text-white font-bold text-xs">
                  AI
                </div>
                <div>
                  <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    {isAr ? 'مساعد SchoolHub الذكي' : 'SchoolHub AI Assistant'}
                  </h2>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {isAr ? 'مدعوم بواسطة Google Gemini' : 'Powered by Google Gemini'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeAiChat}
                className="h-8 w-8 rounded-lg text-slate-500 hover:bg-slate-200/60 dark:hover:bg-slate-800 flex items-center justify-center cursor-pointer"
                aria-label={isAr ? 'إغلاق' : 'Close'}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              {aiMessages.map((msg, idx) => (
                <div
                  key={idx}
                  className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className={`max-w-[85%] rounded-2xl px-4 py-3 text-xs leading-relaxed ${
                      msg.role === 'user'
                        ? 'bg-blue-600 text-white rounded-se-sm'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 rounded-ss-sm'
                    }`}
                  >
                    <p className="whitespace-pre-wrap">{msg.text}</p>
                  </div>
                </div>
              ))}
              {isAiLoading && (
                <div className="flex justify-start">
                  <div className="bg-slate-100 dark:bg-slate-800 rounded-2xl rounded-ss-sm px-4 py-3 text-xs text-slate-500 animate-pulse">
                    {isAr ? 'جاري التفكير...' : 'Thinking...'}
                  </div>
                </div>
              )}
            </div>

            <form onSubmit={handleAiSend} className="border-t border-slate-200 dark:border-slate-800 p-3 bg-slate-50/50 dark:bg-slate-900/50 flex items-center gap-2">
              <input
                type="text"
                value={aiInput}
                onChange={(e) => setAiInput(e.target.value)}
                placeholder={isAr ? 'اكتب سؤالك هنا لمساعد الذكاء الاصطناعي...' : 'Ask AI assistant a question...'}
                className="flex-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 py-2.5 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-2 focus:outline-blue-600"
              />
              <button
                type="submit"
                disabled={isAiLoading || !aiInput.trim()}
                className="rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-4 py-2.5 text-xs font-semibold text-white transition-colors cursor-pointer shrink-0"
              >
                {isAr ? 'إرسال' : 'Send'}
              </button>
            </form>
          </div>
        </div>
      )}

      {infoModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-xl">
            <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
              {infoModal.title}
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              {infoModal.content}
            </p>
            <div className="flex items-center justify-end pt-2">
              <button
                type="button"
                onClick={() => setInfoModal(null)}
                className="rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2 text-xs font-semibold text-white transition-colors cursor-pointer"
              >
                {t('edupage.close')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
