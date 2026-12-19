import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  CheckCircle2,
  Inbox,
  Mail,
  MailOpen,
  Megaphone,
  Plus,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import {
  createAnnouncementSchema,
  MESSAGE_BROADCAST_AUDIENCES,
  type AnnouncementDto,
  type AnnouncementsListResponseDto,
  type BroadcastMessageResponseDto,
  type CreateAnnouncementInput,
  type MessageBroadcastAudience,
  type MessageDto,
  type MessageFolder,
  type MessageRecipientDto,
  type MessagesListResponseDto,
  type SendBroadcastMessageInput,
  type SendMessageInput,
} from '../../shared/schemas.ts';
import { Layout } from '../components/Layout.tsx';
import { useAuth } from '../contexts/AuthContext.tsx';
import { ApiError, apiRequest } from '../lib/api.ts';

const BROADCAST_VALUE_PREFIX = '__broadcast__:';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isBroadcastValue(value: string): value is `${typeof BROADCAST_VALUE_PREFIX}${MessageBroadcastAudience}` {
  if (!value.startsWith(BROADCAST_VALUE_PREFIX)) return false;
  const audience = value.slice(BROADCAST_VALUE_PREFIX.length);
  return (MESSAGE_BROADCAST_AUDIENCES as readonly string[]).includes(audience);
}

const composeMessageFormSchema = z.object({
  recipientId: z
    .string()
    .trim()
    .min(1, 'Recipient is required')
    .refine((val) => isBroadcastValue(val) || UUID_PATTERN.test(val), {
      message: 'Please select a valid recipient',
    }),
  subject: z.string().trim().min(1, 'Subject is required').max(200),
  body: z.string().trim().min(1, 'Message body is required').max(5000),
});

type SendMessageFormValues = z.input<typeof composeMessageFormSchema>;
type CreateAnnouncementFormValues = z.input<typeof createAnnouncementSchema>;

const PREVIEW_RECIPIENTS: MessageRecipientDto[] = [
  {
    id: '10000000-0000-4000-8000-000000000001',
    fullName: 'Layla Al-Mansoor',
    username: 'admin.preview',
    email: 'admin@schoolhub.local',
    role: 'admin',
  },
  {
    id: '10000000-0000-4000-8000-000000000002',
    fullName: 'Kareem Haddad',
    username: 't.kareem',
    email: 'kareem@schoolhub.local',
    role: 'teacher',
  },
  {
    id: '10000000-0000-4000-8000-000000000004',
    fullName: 'Nour Al-Ali',
    username: 's.nour',
    email: 'nour@schoolhub.local',
    role: 'student',
  },
  {
    id: '10000000-0000-4000-8000-000000000005',
    fullName: 'Salma Al-Rashed',
    username: 'p.salma',
    email: 'salma@schoolhub.local',
    role: 'parent',
  },
];

const INITIAL_PREVIEW_MESSAGES: MessageDto[] = [
  {
    id: '96000000-0000-4000-8000-000000000001',
    senderId: '10000000-0000-4000-8000-000000000002',
    senderName: 'Kareem Haddad',
    senderRole: 'teacher',
    recipientId: 'preview-user',
    recipientName: 'Preview User',
    recipientRole: 'admin',
    subject: 'Physics Lab Equipment Request',
    body: 'Hello, we need three additional force sensor kits ready for Grade 10 Section A before Thursday.',
    isRead: false,
    readAt: null,
    createdAt: '2026-12-11T04:45:00.000Z',
  },
  {
    id: '96000000-0000-4000-8000-000000000002',
    senderId: '10000000-0000-4000-8000-000000000005',
    senderName: 'Salma Al-Rashed',
    senderRole: 'parent',
    recipientId: 'preview-user',
    recipientName: 'Preview User',
    recipientRole: 'admin',
    subject: 'Excused Absence Follow-up',
    body: 'Thank you for approving Noura’s medical absence yesterday. She has already downloaded the math worksheet.',
    isRead: true,
    readAt: '2026-12-10T12:15:00.000Z',
    createdAt: '2026-12-10T11:30:00.000Z',
  },
];

const INITIAL_PREVIEW_ANNOUNCEMENTS: AnnouncementDto[] = [
  {
    id: '97000000-0000-4000-8000-000000000001',
    authorId: '10000000-0000-4000-8000-000000000001',
    authorName: 'Layla Al-Mansoor',
    authorRole: 'admin',
    groupId: null,
    groupName: null,
    title: 'Midterm Assessment Week Guidelines',
    body: 'Midterm assessments begin Sunday next week. Please verify your group timetable and ensure all homework worksheets are submitted on time.',
    createdAt: '2026-12-10T09:00:00.000Z',
  },
  {
    id: '97000000-0000-4000-8000-000000000002',
    authorId: '10000000-0000-4000-8000-000000000002',
    authorName: 'Kareem Haddad',
    authorRole: 'teacher',
    groupId: '20000000-0000-4000-8000-000000000001',
    groupName: 'Grade 10 - Section A',
    title: 'Science Lab Safety Notebooks Required',
    body: 'All Grade 10 Section A students must bring their signed lab safety notebooks for Thursday morning Period 2.',
    createdAt: '2026-12-09T14:20:00.000Z',
  },
];

const PREVIEW_SCOPED_GROUPS = [
  {
    id: '20000000-0000-4000-8000-000000000001',
    name: 'Grade 10 - Section A',
    gradeLevel: 'Grade 10',
    academicYear: '2026-2027',
  },
  {
    id: '20000000-0000-4000-8000-000000000002',
    name: 'Grade 10 - Section B',
    gradeLevel: 'Grade 10',
    academicYear: '2026-2027',
  },
];

export function MessagesPage() {
  const { t } = useTranslation();
  const { user, isPreviewMode } = useAuth();
  const queryClient = useQueryClient();

  const isStaff = user?.role === 'admin' || user?.role === 'teacher';
  const [activeTab, setActiveTab] = useState<'messages' | 'announcements'>('messages');
  const [folder, setFolder] = useState<MessageFolder>('inbox');
  const [selectedMessageId, setSelectedMessageId] = useState<string | null>(null);
  const [announcementGroupFilter, setAnnouncementGroupFilter] = useState<string>('');

  const [isComposeOpen, setIsComposeOpen] = useState(false);
  const [isAnnouncementModalOpen, setIsAnnouncementModalOpen] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [toastText, setToastText] = useState<string | null>(null);

  const [previewMessages, setPreviewMessages] = useState<MessageDto[]>(INITIAL_PREVIEW_MESSAGES);
  const [previewAnnouncements, setPreviewAnnouncements] = useState<AnnouncementDto[]>(
    INITIAL_PREVIEW_ANNOUNCEMENTS,
  );

  const messagesQuery = useQuery<MessagesListResponseDto>({
    queryKey: ['messages', { folder }],
    enabled: !isPreviewMode,
    queryFn: () =>
      apiRequest<MessagesListResponseDto>(`/api/messages?folder=${folder}&limit=50&offset=0`),
  });

  const recipientsQuery = useQuery<{ items: MessageRecipientDto[] }>({
    queryKey: ['messages', 'recipients'],
    enabled: !isPreviewMode,
    staleTime: 0,
    refetchOnMount: 'always',
    queryFn: () => apiRequest<{ items: MessageRecipientDto[] }>('/api/messages/recipients'),
  });

  const announcementsQuery = useQuery<AnnouncementsListResponseDto>({
    queryKey: ['announcements', { groupId: announcementGroupFilter }],
    enabled: !isPreviewMode,
    queryFn: () => {
      const params = new URLSearchParams({ limit: '50', offset: '0' });
      if (announcementGroupFilter) params.set('groupId', announcementGroupFilter);
      return apiRequest<AnnouncementsListResponseDto>(`/api/announcements?${params.toString()}`);
    },
  });

  const messageForm = useForm<SendMessageFormValues, unknown, z.output<typeof composeMessageFormSchema>>({
    resolver: zodResolver(composeMessageFormSchema),
    defaultValues: {
      recipientId: '',
      subject: '',
      body: '',
    },
  });

  const announcementForm = useForm<
    CreateAnnouncementFormValues,
    unknown,
    CreateAnnouncementInput
  >({
    resolver: zodResolver(createAnnouncementSchema),
    defaultValues: {
      title: '',
      body: '',
      groupId: null,
    },
  });

  const sendMessageMutation = useMutation({
    mutationFn: (input: SendMessageInput) =>
      apiRequest<{ message: MessageDto }>('/api/messages', { method: 'POST', body: input }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['messages'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      setIsComposeOpen(false);
      setModalError(null);
      messageForm.reset();
      setToastText(t('messages.sentSuccess'));
      setTimeout(() => setToastText(null), 3500);
    },
  });

  const sendBroadcastMutation = useMutation({
    mutationFn: (input: SendBroadcastMessageInput) =>
      apiRequest<BroadcastMessageResponseDto>('/api/messages/broadcast', {
        method: 'POST',
        body: input,
      }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['messages'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      setIsComposeOpen(false);
      setModalError(null);
      messageForm.reset();
      setToastText(t('messages.broadcastSuccess', { count: res.sentCount }));
      setTimeout(() => setToastText(null), 3500);
    },
  });

  const markMessageReadMutation = useMutation({
    mutationFn: (id: string) =>
      apiRequest<{ ok: boolean }>(`/api/messages/${id}/read`, { method: 'PATCH' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['messages'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });

  const createAnnouncementMutation = useMutation({
    mutationFn: (input: CreateAnnouncementInput) =>
      apiRequest<{ announcement: AnnouncementDto }>('/api/announcements', {
        method: 'POST',
        body: input,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['announcements'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      setIsAnnouncementModalOpen(false);
      setModalError(null);
      announcementForm.reset();
      setToastText(t('announcements.postedSuccess'));
      setTimeout(() => setToastText(null), 3500);
    },
  });

  const deleteAnnouncementMutation = useMutation({
    mutationFn: (id: string) =>
      apiRequest<{ ok: boolean }>(`/api/announcements/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['announcements'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });

  const availableRecipients = useMemo(() => {
    const base = isPreviewMode ? PREVIEW_RECIPIENTS : (recipientsQuery.data?.items ?? []);
    if (!isPreviewMode) return base;
    return isStaff
      ? base
      : base.filter((r) => r.role === 'admin' || r.role === 'teacher');
  }, [isPreviewMode, recipientsQuery.data, isStaff]);

  const audienceCounts = useMemo(() => {
    let student = 0;
    let teacher = 0;
    let parent = 0;
    for (const r of availableRecipients) {
      if (r.role === 'student') student += 1;
      else if (r.role === 'teacher') teacher += 1;
      else if (r.role === 'parent') parent += 1;
    }
    return {
      all: availableRecipients.length,
      student,
      teacher,
      parent,
    };
  }, [availableRecipients]);

  useEffect(() => {
    if (isComposeOpen && availableRecipients.length > 0 && !messageForm.getValues('recipientId')) {
      messageForm.setValue('recipientId', availableRecipients[0].id, { shouldValidate: false });
    }
  }, [isComposeOpen, availableRecipients, messageForm]);

  const messagesList = useMemo(() => {
    if (!isPreviewMode) return messagesQuery.data?.items ?? [];
    return previewMessages.filter((m) =>
      folder === 'sent' ? m.senderId === 'preview-user' : m.recipientId === 'preview-user',
    );
  }, [isPreviewMode, messagesQuery.data, previewMessages, folder]);

  const unreadCount = isPreviewMode
    ? previewMessages.filter((m) => m.recipientId === 'preview-user' && !m.isRead).length
    : (messagesQuery.data?.unreadCount ?? 0);

  const selectedMessage = useMemo(
    () => messagesList.find((m) => m.id === selectedMessageId) ?? null,
    [messagesList, selectedMessageId],
  );

  const scopedGroups = isPreviewMode
    ? PREVIEW_SCOPED_GROUPS
    : (announcementsQuery.data?.scopedGroups ?? []);

  const announcementsList = useMemo(() => {
    if (!isPreviewMode) return announcementsQuery.data?.items ?? [];
    if (!announcementGroupFilter) return previewAnnouncements;
    return previewAnnouncements.filter((a) => a.groupId === announcementGroupFilter);
  }, [isPreviewMode, announcementsQuery.data, previewAnnouncements, announcementGroupFilter]);

  const handleSelectMessage = (msg: MessageDto) => {
    setSelectedMessageId(msg.id);
    if (folder === 'inbox' && !msg.isRead) {
      if (isPreviewMode) {
        setPreviewMessages((prev) =>
          prev.map((m) =>
            m.id === msg.id ? { ...m, isRead: true, readAt: new Date().toISOString() } : m,
          ),
        );
      } else {
        void markMessageReadMutation.mutateAsync(msg.id);
      }
    }
  };

  const handleSendSubmit = messageForm.handleSubmit(async (data) => {
    setModalError(null);
    if (isBroadcastValue(data.recipientId)) {
      if (!isStaff) {
        setModalError(t('common.error'));
        return;
      }
      const audience = data.recipientId.slice(BROADCAST_VALUE_PREFIX.length) as MessageBroadcastAudience;
      if (isPreviewMode) {
        if (!user) return;
        const targets =
          audience === 'all'
            ? availableRecipients
            : availableRecipients.filter((r) => r.role === audience);
        if (targets.length === 0) {
          setModalError(t('users.emptyTitle'));
          return;
        }
        const nowIso = new Date().toISOString();
        const created: MessageDto[] = targets.map((target) => ({
          id: crypto.randomUUID(),
          senderId: 'preview-user',
          senderName: user.fullName,
          senderRole: user.role,
          recipientId: target.id,
          recipientName: target.fullName,
          recipientRole: target.role,
          subject: data.subject,
          body: data.body,
          isRead: false,
          readAt: null,
          createdAt: nowIso,
        }));
        setPreviewMessages((prev) => [...created, ...prev]);
        setIsComposeOpen(false);
        messageForm.reset();
        setToastText(t('messages.broadcastSuccess', { count: created.length }));
        setTimeout(() => setToastText(null), 3500);
        return;
      }

      try {
        await sendBroadcastMutation.mutateAsync({
          audience,
          subject: data.subject,
          body: data.body,
        });
      } catch (err) {
        setModalError(err instanceof ApiError ? err.message : t('common.error'));
      }
      return;
    }

    if (isPreviewMode) {
      const target = availableRecipients.find((r) => r.id === data.recipientId);
      if (!target || !user) return;
      const newMsg: MessageDto = {
        id: crypto.randomUUID(),
        senderId: 'preview-user',
        senderName: user.fullName,
        senderRole: user.role,
        recipientId: target.id,
        recipientName: target.fullName,
        recipientRole: target.role,
        subject: data.subject,
        body: data.body,
        isRead: false,
        readAt: null,
        createdAt: new Date().toISOString(),
      };
      setPreviewMessages((prev) => [newMsg, ...prev]);
      setIsComposeOpen(false);
      messageForm.reset();
      setToastText(t('messages.sentSuccess'));
      setTimeout(() => setToastText(null), 3500);
      return;
    }

    try {
      await sendMessageMutation.mutateAsync({
        recipientId: data.recipientId,
        subject: data.subject,
        body: data.body,
      });
    } catch (err) {
      setModalError(err instanceof ApiError ? err.message : t('common.error'));
    }
  });

  const handleAnnouncementSubmit = announcementForm.handleSubmit(async (data) => {
    setModalError(null);
    const payload: CreateAnnouncementInput = {
      title: data.title,
      body: data.body,
      groupId: data.groupId || null,
    };

    if (isPreviewMode) {
      if (!user) return;
      const grp = scopedGroups.find((g) => g.id === payload.groupId);
      const created: AnnouncementDto = {
        id: crypto.randomUUID(),
        authorId: user.id,
        authorName: user.fullName,
        authorRole: user.role,
        groupId: payload.groupId ?? null,
        groupName: grp?.name ?? null,
        title: payload.title,
        body: payload.body,
        createdAt: new Date().toISOString(),
      };
      setPreviewAnnouncements((prev) => [created, ...prev]);
      setIsAnnouncementModalOpen(false);
      announcementForm.reset();
      setToastText(t('announcements.postedSuccess'));
      setTimeout(() => setToastText(null), 3500);
      return;
    }

    try {
      await createAnnouncementMutation.mutateAsync(payload);
    } catch (err) {
      setModalError(err instanceof ApiError ? err.message : t('common.error'));
    }
  });

  const handleDeleteAnnouncement = (id: string) => {
    if (isPreviewMode) {
      setPreviewAnnouncements((prev) => prev.filter((a) => a.id !== id));
      return;
    }
    void deleteAnnouncementMutation.mutateAsync(id);
  };

  return (
    <Layout pageTitle={t('messages.title')}>
      <div className="space-y-6">
        {/* Header */}
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100">
              {t('messages.title')}
            </h2>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              {t('messages.subtitle')}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeTab === 'messages' ? (
              <button
                type="button"
                onClick={() => {
                  setModalError(null);
                  if (!isPreviewMode) {
                    void recipientsQuery.refetch();
                  }
                  messageForm.reset({
                    recipientId: availableRecipients[0]?.id ?? '',
                    subject: '',
                    body: '',
                  });
                  setIsComposeOpen(true);
                }}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 transition-colors cursor-pointer"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                {t('messages.compose')}
              </button>
            ) : (
              isStaff && (
                <button
                  type="button"
                  onClick={() => {
                    setModalError(null);
                    announcementForm.reset({ title: '', body: '', groupId: null });
                    setIsAnnouncementModalOpen(true);
                  }}
                  className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 transition-colors cursor-pointer"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  {t('announcements.create')}
                </button>
              )
            )}
          </div>
        </div>

        {toastText && (
          <div className="flex items-center gap-2 rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 px-4 py-3 text-sm text-emerald-800 dark:text-emerald-200">
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{toastText}</span>
          </div>
        )}

        {/* Primary Tabs */}
        <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800/70 p-1">
          <button
            type="button"
            onClick={() => setActiveTab('messages')}
            className={`inline-flex items-center gap-2 rounded-md px-4 py-2 text-sm font-medium transition-colors cursor-pointer ${
              activeTab === 'messages'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            <Mail className="h-4 w-4" aria-hidden="true" />
            <span>{t('messages.tabs.messages')}</span>
            {unreadCount > 0 && (
              <span className="text-xs font-bold text-blue-600 dark:text-blue-400 tabular-nums">
                ({unreadCount})
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('announcements')}
            className={`inline-flex items-center gap-2 rounded-md px-4 py-2 text-sm font-medium transition-colors cursor-pointer ${
              activeTab === 'announcements'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            <Megaphone className="h-4 w-4" aria-hidden="true" />
            <span>{t('messages.tabs.announcements')}</span>
          </button>
        </div>

        {/* Direct Messages Tab */}
        {activeTab === 'messages' && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            {/* Folder + Message List */}
            <div className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden flex flex-col">
              <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 p-3">
                <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 p-1">
                  <button
                    type="button"
                    onClick={() => {
                      setFolder('inbox');
                      setSelectedMessageId(null);
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium cursor-pointer ${
                      folder === 'inbox'
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    <Inbox className="h-3.5 w-3.5" aria-hidden="true" />
                    {t('messages.folders.inbox')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setFolder('sent');
                      setSelectedMessageId(null);
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium cursor-pointer ${
                      folder === 'sent'
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    <Send className="h-3.5 w-3.5" aria-hidden="true" />
                    {t('messages.folders.sent')}
                  </button>
                </div>
              </div>

              {!isPreviewMode && messagesQuery.isLoading ? (
                <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
                  {t('common.loading')}
                </div>
              ) : messagesList.length === 0 ? (
                <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
                  {t('messages.emptyInbox')}
                </div>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-[520px] overflow-y-auto">
                  {messagesList.map((msg) => {
                    const isSelected = msg.id === selectedMessageId;
                    const counterparty =
                      folder === 'sent' ? msg.recipientName : msg.senderName;
                    const counterpartyRole =
                      folder === 'sent' ? msg.recipientRole : msg.senderRole;
                    const isUnread = folder === 'inbox' && !msg.isRead;

                    return (
                      <button
                        key={msg.id}
                        type="button"
                        onClick={() => handleSelectMessage(msg)}
                        className={`w-full text-start p-4 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer ${
                          isSelected
                            ? 'bg-blue-50/70 dark:bg-blue-950/30'
                            : isUnread
                              ? 'bg-slate-50/80 dark:bg-slate-800/20'
                              : ''
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`text-sm truncate ${
                              isUnread
                                ? 'font-bold text-slate-900 dark:text-slate-100'
                                : 'font-medium text-slate-800 dark:text-slate-200'
                            }`}
                          >
                            {counterparty}
                          </span>
                          <span className="text-[11px] text-slate-400 dark:text-slate-500 tabular-nums shrink-0">
                            {new Date(msg.createdAt).toLocaleDateString()}
                          </span>
                        </div>
                        <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                          {t(`roles.${counterpartyRole}`)}
                          {isUnread && (
                            <>
                              <span aria-hidden="true"> · </span>
                              <span className="font-semibold text-blue-600 dark:text-blue-400">
                                {t('messages.unread')}
                              </span>
                            </>
                          )}
                        </div>
                        <div
                          className={`mt-1.5 text-sm truncate ${
                            isUnread
                              ? 'font-semibold text-slate-900 dark:text-slate-100'
                              : 'text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          {msg.subject}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Reading Pane */}
            <div className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6">
              {selectedMessage ? (
                <div className="space-y-4">
                  <div className="border-b border-slate-200 dark:border-slate-800 pb-4 space-y-2">
                    <div className="flex items-start justify-between gap-3">
                      <h3 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                        {selectedMessage.subject}
                      </h3>
                      <span className="inline-flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400 shrink-0">
                        <MailOpen className="h-3.5 w-3.5" aria-hidden="true" />
                        {selectedMessage.isRead ? t('messages.read') : t('messages.unread')}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-400">
                      <span>
                        {t('messages.from')}:{' '}
                        <strong className="text-slate-900 dark:text-slate-100">
                          {selectedMessage.senderName}
                        </strong>{' '}
                        ({t(`roles.${selectedMessage.senderRole}`)})
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {t('messages.to')}:{' '}
                        <strong className="text-slate-900 dark:text-slate-100">
                          {selectedMessage.recipientName}
                        </strong>
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        {new Date(selectedMessage.createdAt).toLocaleString()}
                      </span>
                    </div>
                  </div>

                  <p className="text-sm text-slate-700 dark:text-slate-300 whitespace-pre-line leading-relaxed">
                    {selectedMessage.body}
                  </p>
                </div>
              ) : (
                <div className="flex h-64 flex-col items-center justify-center text-center text-sm text-slate-500 dark:text-slate-400">
                  <Mail className="h-8 w-8 mb-2 text-slate-400" aria-hidden="true" />
                  <p>{t('messages.selectPrompt')}</p>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Announcements Tab */}
        {activeTab === 'announcements' && (
          <div className="space-y-4">
            {scopedGroups.length > 0 && (
              <div className="flex items-center justify-between rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
                  {t('announcements.audienceField')}
                </span>
                <select
                  value={announcementGroupFilter}
                  onChange={(e) => setAnnouncementGroupFilter(e.target.value)}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-sm text-slate-900 dark:text-slate-100"
                >
                  <option value="">{t('announcements.filterAll')}</option>
                  {scopedGroups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {!isPreviewMode && announcementsQuery.isLoading ? (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center text-sm text-slate-500">
                {t('common.loading')}
              </div>
            ) : announcementsList.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-12 text-center text-sm text-slate-500 dark:text-slate-400">
                {t('announcements.empty')}
              </div>
            ) : (
              <div className="space-y-3">
                {announcementsList.map((ann) => {
                  const canDelete =
                    user?.role === 'admin' ||
                    (user?.role === 'teacher' && ann.authorId === user.id);

                  return (
                    <article
                      key={ann.id}
                      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-2.5"
                    >
                      <div className="flex items-start justify-between gap-4">
                        <div>
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                            <span className="font-semibold text-blue-700 dark:text-blue-400">
                              {ann.groupName ?? t('announcements.schoolWide')}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>
                              {ann.authorName} ({t(`roles.${ann.authorRole}`)})
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">
                              {new Date(ann.createdAt).toLocaleString()}
                            </span>
                          </div>
                          <h3 className="mt-1 text-base font-bold text-slate-900 dark:text-slate-100">
                            {ann.title}
                          </h3>
                        </div>

                        {canDelete && (
                          <button
                            type="button"
                            onClick={() => handleDeleteAnnouncement(ann.id)}
                            aria-label={t('common.delete')}
                            className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 hover:text-rose-600 cursor-pointer"
                          >
                            <Trash2 className="h-4 w-4" aria-hidden="true" />
                          </button>
                        )}
                      </div>

                      <p className="text-sm text-slate-700 dark:text-slate-300 whitespace-pre-line leading-relaxed">
                        {ann.body}
                      </p>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Compose Message Modal */}
      {isComposeOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-lg">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 px-6 py-4">
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                {t('messages.compose')}
              </h3>
              <button
                type="button"
                onClick={() => setIsComposeOpen(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleSendSubmit} className="p-6 space-y-4">
              {modalError && (
                <div className="flex items-center gap-2 rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 px-3 py-2 text-sm text-rose-800 dark:text-rose-200">
                  <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{modalError}</span>
                </div>
              )}

              <div>
                <label
                  htmlFor="message-recipient"
                  className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  {t('messages.recipient')}
                </label>
                <select
                  id="message-recipient"
                  disabled={!isPreviewMode && recipientsQuery.isLoading && availableRecipients.length === 0}
                  {...messageForm.register('recipientId')}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 disabled:opacity-60"
                >
                  <option value="">
                    {!isPreviewMode && recipientsQuery.isFetching && availableRecipients.length === 0
                      ? t('common.loading')
                      : t('messages.selectRecipient')}
                  </option>
                  {isStaff && (
                    <optgroup label={t('messages.groupOptions')}>
                      <option
                        value={`${BROADCAST_VALUE_PREFIX}all`}
                        disabled={audienceCounts.all === 0}
                      >
                        {t('messages.audienceAll')} ({audienceCounts.all})
                      </option>
                      <option
                        value={`${BROADCAST_VALUE_PREFIX}student`}
                        disabled={audienceCounts.student === 0}
                      >
                        {t('messages.audienceStudents')} ({audienceCounts.student})
                      </option>
                      <option
                        value={`${BROADCAST_VALUE_PREFIX}teacher`}
                        disabled={audienceCounts.teacher === 0}
                      >
                        {t('messages.audienceTeachers')} ({audienceCounts.teacher})
                      </option>
                      <option
                        value={`${BROADCAST_VALUE_PREFIX}parent`}
                        disabled={audienceCounts.parent === 0}
                      >
                        {t('messages.audienceParents')} ({audienceCounts.parent})
                      </option>
                    </optgroup>
                  )}
                  {availableRecipients.length > 0 && (
                    <optgroup label={t('messages.individualOptions')}>
                      {availableRecipients.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.fullName || r.username} ({t(`roles.${r.role}`, { defaultValue: r.role })})
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
                {!isPreviewMode && recipientsQuery.isError && (
                  <div className="mt-1.5 flex items-center justify-between gap-2 text-xs text-rose-600 dark:text-rose-400">
                    <span>
                      {recipientsQuery.error instanceof ApiError
                        ? recipientsQuery.error.message
                        : t('common.error')}
                    </span>
                    <button
                      type="button"
                      onClick={() => void recipientsQuery.refetch()}
                      className="underline font-medium cursor-pointer shrink-0"
                    >
                      {t('common.retry')}
                    </button>
                  </div>
                )}
                {!isPreviewMode &&
                  !recipientsQuery.isFetching &&
                  !recipientsQuery.isError &&
                  availableRecipients.length === 0 && (
                    <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">
                      {t('users.emptyTitle')}
                    </p>
                  )}
                {messageForm.formState.errors.recipientId && (
                  <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                    {messageForm.formState.errors.recipientId.message}
                  </p>
                )}
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {t('messages.subject')}
                </label>
                <input
                  type="text"
                  {...messageForm.register('subject')}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                />
                {messageForm.formState.errors.subject && (
                  <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                    {messageForm.formState.errors.subject.message}
                  </p>
                )}
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {t('messages.body')}
                </label>
                <textarea
                  rows={4}
                  {...messageForm.register('body')}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                />
                {messageForm.formState.errors.body && (
                  <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                    {messageForm.formState.errors.body.message}
                  </p>
                )}
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setIsComposeOpen(false)}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-300 cursor-pointer"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={sendMessageMutation.isPending || sendBroadcastMutation.isPending}
                  className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                >
                  {sendMessageMutation.isPending || sendBroadcastMutation.isPending
                    ? t('messages.sending')
                    : t('messages.send')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Create Announcement Modal */}
      {isAnnouncementModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-lg">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 px-6 py-4">
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                {t('announcements.create')}
              </h3>
              <button
                type="button"
                onClick={() => setIsAnnouncementModalOpen(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleAnnouncementSubmit} className="p-6 space-y-4">
              {modalError && (
                <div className="flex items-center gap-2 rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 px-3 py-2 text-sm text-rose-800 dark:text-rose-200">
                  <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{modalError}</span>
                </div>
              )}

              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {t('announcements.audienceField')}
                </label>
                <select
                  {...announcementForm.register('groupId')}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                >
                  <option value="">{t('announcements.schoolWide')}</option>
                  {scopedGroups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {t('announcements.titleField')}
                </label>
                <input
                  type="text"
                  {...announcementForm.register('title')}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                />
                {announcementForm.formState.errors.title && (
                  <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                    {announcementForm.formState.errors.title.message}
                  </p>
                )}
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {t('announcements.bodyField')}
                </label>
                <textarea
                  rows={4}
                  {...announcementForm.register('body')}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                />
                {announcementForm.formState.errors.body && (
                  <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                    {announcementForm.formState.errors.body.message}
                  </p>
                )}
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setIsAnnouncementModalOpen(false)}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-300 cursor-pointer"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={createAnnouncementMutation.isPending}
                  className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                >
                  {createAnnouncementMutation.isPending
                    ? t('announcements.posting')
                    : t('announcements.create')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </Layout>
  );
}
