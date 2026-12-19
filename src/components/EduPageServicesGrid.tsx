import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeftRight,
  Award,
  Banknote,
  BarChart3,
  BookOpen,
  BookText,
  Briefcase,
  Building,
  Calendar,
  Camera,
  CheckCircle2,
  CheckSquare,
  ClipboardList,
  Database,
  FileCheck2,
  Home,
  Info,
  Lock,
  Mail,
  Megaphone,
  Plus,
  Printer,
  ShieldCheck,
  UserCheck2,
  UserPlus,
  Users,
  UtensilsCrossed,
  Wand2,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import type {
  CanteenItemDto,
  PickupStatus,
  SchoolInvoiceDto,
  StudentGradeDto,
  StudentPickupDto,
  TeacherSubstitutionDto,
} from '../../shared/schemas.ts';
import { useAuth } from '../contexts/AuthContext.tsx';
import { apiRequest } from '../lib/api.ts';
import { StudentResultsAnalytics } from './StudentResultsAnalytics.tsx';

export interface EduPageServicesGridProps {
  onOpenCreateUserModal?: () => void;
  unreadMessagesCount?: number;
  requestedModal?: string | null;
  onRequestedModalHandled?: () => void;
}

interface EduPageOptionsResponse {
  students: Array<{ id: string; studentCode: string; fullName: string }>;
  teachers: Array<{ id: string; fullName: string; specialization: string | null }>;
  subjects: Array<{ id: string; name: string; nameAr: string | null }>;
  groups: Array<{ id: string; name: string }>;
  periods: Array<{
    id: string;
    orderIndex: number;
    label: string;
    labelAr: string | null;
    startTime: string;
    endTime: string;
  }>;
  rooms: Array<{ id: string; name: string }>;
}

const PREVIEW_SUBSTITUTIONS: TeacherSubstitutionDto[] = [
  {
    id: 'sub-prev-1',
    substitutionDate: '2026-12-18',
    periodId: 'p-3',
    periodLabel: 'Period 3',
    periodLabelAr: 'الحصة الثالثة',
    startTime: '10:35',
    endTime: '11:20',
    groupId: 'g-1',
    groupName: 'Grade 10 - Section A',
    subjectId: 's-eng',
    subjectName: 'English',
    subjectNameAr: 'اللغة الإنجليزية',
    absentTeacherId: 't-1',
    absentTeacherName: 'Sarah Jenkins',
    substituteTeacherId: 't-2',
    substituteTeacherName: 'Tariq Al-Hashimi',
    roomId: 'r-1',
    roomName: 'Room 204',
    reason: 'Official training',
    status: 'confirmed',
    createdAt: '2026-12-18T08:00:00.000Z',
  },
  {
    id: 'sub-prev-2',
    substitutionDate: '2026-12-18',
    periodId: 'p-5',
    periodLabel: 'Period 5',
    periodLabelAr: 'الحصة الخامسة',
    startTime: '12:35',
    endTime: '13:20',
    groupId: 'g-2',
    groupName: 'Grade 11 - Advanced',
    subjectId: 's-phys',
    subjectName: 'Physics',
    subjectNameAr: 'الفيزياء',
    absentTeacherId: 't-3',
    absentTeacherName: 'Omar Mansour',
    substituteTeacherId: 't-4',
    substituteTeacherName: 'Layla Hassan',
    roomId: 'r-2',
    roomName: 'Science Lab 1',
    reason: 'Medical leave',
    status: 'confirmed',
    createdAt: '2026-12-18T08:00:00.000Z',
  },
];

const PREVIEW_GRADES: StudentGradeDto[] = [
  {
    id: 'gr-prev-1',
    studentId: 'stu-1',
    studentName: 'Nour Al-Ali',
    studentCode: 'STU-1001',
    groupName: 'Grade 10 - Section A',
    subjectId: 'sub-1',
    subjectName: 'Mathematics',
    subjectNameAr: 'الرياضيات',
    term: 'Term 1',
    courseworkScore: 18,
    midtermScore: 28,
    oralLabScore: 10,
    finalScore: 37,
    totalScore: 93,
    remarks: null,
    updatedAt: '2026-12-18T08:00:00.000Z',
  },
  {
    id: 'gr-prev-2',
    studentId: 'stu-1',
    studentName: 'Nour Al-Ali',
    studentCode: 'STU-1001',
    groupName: 'Grade 10 - Section A',
    subjectId: 'sub-2',
    subjectName: 'Physics',
    subjectNameAr: 'الفيزياء',
    term: 'Term 1',
    courseworkScore: 17,
    midtermScore: 27,
    oralLabScore: 9,
    finalScore: 36,
    totalScore: 89,
    remarks: null,
    updatedAt: '2026-12-18T08:00:00.000Z',
  },
];

const PREVIEW_INVOICES: SchoolInvoiceDto[] = [
  {
    id: 'inv-prev-1',
    invoiceNumber: '04-26-007191',
    studentId: null,
    studentName: 'Nour Al-Ali',
    title: 'Term 2 Tuition Fees 2026/2027',
    titleAr: 'رسوم الفصل الدراسي الثاني 2026/2027',
    amountCents: 345000,
    currency: 'AED',
    dueDate: '2026-12-30',
    status: 'unpaid',
    paidAt: null,
    createdAt: '2026-12-01T08:00:00.000Z',
  },
  {
    id: 'inv-prev-2',
    invoiceNumber: '03-26-005122',
    studentId: null,
    studentName: 'Nour Al-Ali',
    title: 'Textbooks & Uniform Fee',
    titleAr: 'رسوم الكتب والزي المدرسي',
    amountCents: 85000,
    currency: 'AED',
    dueDate: '2026-10-15',
    status: 'paid',
    paidAt: '2026-10-10T09:00:00.000Z',
    createdAt: '2026-10-01T08:00:00.000Z',
  },
];

const PREVIEW_CANTEEN: CanteenItemDto[] = [
  {
    id: 'can-prev-1',
    name: 'Grilled Chicken Breast with Basmati Rice',
    nameAr: 'صدر دجاج مشوي مع أرز بسمتي وسلطة خضراء وعصير طازج',
    description: 'Garden Salad & Fresh Juice',
    descriptionAr: 'وجبة الغداء الصحية اليوم',
    calories: 540,
    priceCents: 2200,
    currency: 'AED',
    isDailySpecial: true,
    isAvailable: true,
    createdAt: '2026-12-18T08:00:00.000Z',
  },
  {
    id: 'can-prev-2',
    name: 'Grilled Halloumi Sandwich',
    nameAr: 'سندويش جبنة حلومي مشوية',
    description: null,
    descriptionAr: null,
    calories: 280,
    priceCents: 1200,
    currency: 'AED',
    isDailySpecial: false,
    isAvailable: true,
    createdAt: '2026-12-18T08:00:00.000Z',
  },
  {
    id: 'can-prev-3',
    name: 'Fresh Seasonal Fruit Bowl',
    nameAr: 'طبق فواكه موسمية طازجة',
    description: null,
    descriptionAr: null,
    calories: 110,
    priceCents: 800,
    currency: 'AED',
    isDailySpecial: false,
    isAvailable: true,
    createdAt: '2026-12-18T08:00:00.000Z',
  },
];

const PREVIEW_PICKUPS: StudentPickupDto[] = [
  {
    id: 'pk-prev-1',
    studentId: 'stu-1',
    studentName: 'Nour Al-Ali',
    studentCode: 'STU-1001',
    groupName: 'Grade 10 - Section A',
    pickupDate: '2026-12-18',
    guardianName: 'Salma Al-Rashed (Mother)',
    gateName: 'Gate 2 - Main Gate',
    status: 'ready',
    updatedAt: '2026-12-18T12:00:00.000Z',
  },
  {
    id: 'pk-prev-2',
    studentId: 'stu-2',
    studentName: 'Zaid Al-Harbi',
    studentCode: 'STU-1002',
    groupName: 'Grade 10 - Section A',
    pickupDate: '2026-12-18',
    guardianName: 'Fahad Al-Harbi (Father)',
    gateName: 'Gate 4 - Bus Area',
    status: 'arrived',
    updatedAt: '2026-12-18T12:05:00.000Z',
  },
];

export function EduPageServicesGrid({
  onOpenCreateUserModal,
  unreadMessagesCount = 0,
  requestedModal,
  onRequestedModalHandled,
}: EduPageServicesGridProps) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user, isPreviewMode } = useAuth();
  const isAr = i18n.language === 'ar';
  const isAdmin = user?.role === 'admin';
  const isStaff = user?.role === 'admin' || user?.role === 'teacher';

  const [activeModal, setActiveModal] = useState<string | null>(null);
  const [printedDoc, setPrintedDoc] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (requestedModal) {
      setActiveModal(requestedModal);
      onRequestedModalHandled?.();
    }
  }, [onRequestedModalHandled, requestedModal]);

  const closeModal = () => {
    setActiveModal(null);
    setFormError(null);
  };

  // Queries for DB-backed modals (lazy-loaded only when the matching modal is open)
  const optionsQuery = useQuery<EduPageOptionsResponse>({
    queryKey: ['edupage', 'options'],
    enabled:
      !isPreviewMode &&
      isStaff &&
      ['substitution', 'grades', 'payments', 'pickup'].includes(activeModal ?? ''),
    staleTime: 60_000,
    queryFn: () => apiRequest<EduPageOptionsResponse>('/api/edupage/options'),
  });

  const substitutionsQuery = useQuery<{ items: TeacherSubstitutionDto[] }>({
    queryKey: ['edupage', 'substitutions'],
    enabled: !isPreviewMode && activeModal === 'substitution',
    queryFn: () => apiRequest<{ items: TeacherSubstitutionDto[] }>('/api/edupage/substitutions'),
  });

  const gradesQuery = useQuery<{ items: StudentGradeDto[] }>({
    queryKey: ['edupage', 'grades'],
    enabled: !isPreviewMode && activeModal === 'grades',
    queryFn: () => apiRequest<{ items: StudentGradeDto[] }>('/api/edupage/grades'),
  });

  const invoicesQuery = useQuery<{ items: SchoolInvoiceDto[] }>({
    queryKey: ['edupage', 'invoices'],
    enabled: !isPreviewMode && activeModal === 'payments',
    queryFn: () => apiRequest<{ items: SchoolInvoiceDto[] }>('/api/edupage/invoices'),
  });

  const canteenQuery = useQuery<{ items: CanteenItemDto[] }>({
    queryKey: ['edupage', 'canteen'],
    enabled: !isPreviewMode && activeModal === 'canteen',
    queryFn: () => apiRequest<{ items: CanteenItemDto[] }>('/api/edupage/canteen'),
  });

  const pickupsQuery = useQuery<{ items: StudentPickupDto[] }>({
    queryKey: ['edupage', 'pickups'],
    enabled: !isPreviewMode && activeModal === 'pickup',
    queryFn: () => apiRequest<{ items: StudentPickupDto[] }>('/api/edupage/pickups'),
  });

  // Form states for creating records in DB
  const todayIso = new Date().toISOString().slice(0, 10);
  const [subForm, setSubForm] = useState({
    substitutionDate: todayIso,
    periodId: '',
    groupId: '',
    subjectId: '',
    absentTeacherId: '',
    substituteTeacherId: '',
    roomId: '',
    reason: '',
  });
  const [gradeForm, setGradeForm] = useState({
    studentId: '',
    subjectId: '',
    term: 'Term 1',
    courseworkScore: '18',
    midtermScore: '27',
    oralLabScore: '9',
    finalScore: '36',
  });
  const [invoiceForm, setInvoiceForm] = useState({
    invoiceNumber: '',
    studentId: '',
    title: '',
    amountAed: '',
    dueDate: todayIso,
  });
  const [canteenForm, setCanteenForm] = useState({
    name: '',
    nameAr: '',
    calories: '',
    priceAed: '',
    isDailySpecial: false,
  });
  const [pickupForm, setPickupForm] = useState({
    studentId: '',
    guardianName: '',
    gateName: 'Gate 2 - Main Gate',
  });

  // Mutations
  const createSubMutation = useMutation({
    mutationFn: () =>
      apiRequest('/api/edupage/substitutions', {
        method: 'POST',
        body: {
          ...subForm,
          roomId: subForm.roomId || null,
          reason: subForm.reason || null,
        },
      }),
    onSuccess: () => {
      setFormError(null);
      setSubForm((p) => ({ ...p, reason: '' }));
      void queryClient.invalidateQueries({ queryKey: ['edupage', 'substitutions'] });
    },
    onError: (err: Error) => setFormError(err.message),
  });

  const upsertGradeMutation = useMutation({
    mutationFn: () =>
      apiRequest('/api/edupage/grades', {
        method: 'POST',
        body: {
          studentId: gradeForm.studentId,
          subjectId: gradeForm.subjectId,
          term: gradeForm.term,
          courseworkScore: Number(gradeForm.courseworkScore),
          midtermScore: Number(gradeForm.midtermScore),
          oralLabScore: Number(gradeForm.oralLabScore),
          finalScore: Number(gradeForm.finalScore),
        },
      }),
    onSuccess: () => {
      setFormError(null);
      void queryClient.invalidateQueries({ queryKey: ['edupage', 'grades'] });
    },
    onError: (err: Error) => setFormError(err.message),
  });

  const createInvoiceMutation = useMutation({
    mutationFn: () =>
      apiRequest('/api/edupage/invoices', {
        method: 'POST',
        body: {
          invoiceNumber: invoiceForm.invoiceNumber,
          studentId: invoiceForm.studentId || null,
          title: invoiceForm.title,
          amountCents: Math.round(Number(invoiceForm.amountAed || 0) * 100),
          dueDate: invoiceForm.dueDate,
        },
      }),
    onSuccess: () => {
      setFormError(null);
      setInvoiceForm({ invoiceNumber: '', studentId: '', title: '', amountAed: '', dueDate: todayIso });
      void queryClient.invalidateQueries({ queryKey: ['edupage', 'invoices'] });
      void queryClient.invalidateQueries({ queryKey: ['edupage', 'live-bar'] });
    },
    onError: (err: Error) => setFormError(err.message),
  });

  const markInvoicePaidMutation = useMutation({
    mutationFn: (id: string) =>
      apiRequest(`/api/edupage/invoices/${id}`, {
        method: 'PATCH',
        body: { status: 'paid' },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['edupage', 'invoices'] });
      void queryClient.invalidateQueries({ queryKey: ['edupage', 'live-bar'] });
    },
  });

  const createCanteenMutation = useMutation({
    mutationFn: () =>
      apiRequest('/api/edupage/canteen', {
        method: 'POST',
        body: {
          name: canteenForm.name,
          nameAr: canteenForm.nameAr || null,
          calories: canteenForm.calories ? Number(canteenForm.calories) : null,
          priceCents: Math.round(Number(canteenForm.priceAed || 0) * 100),
          isDailySpecial: canteenForm.isDailySpecial,
        },
      }),
    onSuccess: () => {
      setFormError(null);
      setCanteenForm({ name: '', nameAr: '', calories: '', priceAed: '', isDailySpecial: false });
      void queryClient.invalidateQueries({ queryKey: ['edupage', 'canteen'] });
    },
    onError: (err: Error) => setFormError(err.message),
  });

  const createPickupMutation = useMutation({
    mutationFn: () =>
      apiRequest('/api/edupage/pickups', {
        method: 'POST',
        body: {
          studentId: pickupForm.studentId,
          pickupDate: todayIso,
          guardianName: pickupForm.guardianName,
          gateName: pickupForm.gateName,
          status: 'waiting',
        },
      }),
    onSuccess: () => {
      setFormError(null);
      setPickupForm((p) => ({ ...p, guardianName: '' }));
      void queryClient.invalidateQueries({ queryKey: ['edupage', 'pickups'] });
    },
    onError: (err: Error) => setFormError(err.message),
  });

  const updatePickupStatusMutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: PickupStatus }) =>
      apiRequest(`/api/edupage/pickups/${id}`, {
        method: 'PATCH',
        body: { status },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['edupage', 'pickups'] });
    },
  });

  const substitutionsList = isPreviewMode
    ? PREVIEW_SUBSTITUTIONS
    : (substitutionsQuery.data?.items ?? []);
  const gradesList = isPreviewMode ? PREVIEW_GRADES : (gradesQuery.data?.items ?? []);
  const invoicesList = isPreviewMode ? PREVIEW_INVOICES : (invoicesQuery.data?.items ?? []);
  const canteenList = isPreviewMode ? PREVIEW_CANTEEN : (canteenQuery.data?.items ?? []);
  const pickupsList = isPreviewMode ? PREVIEW_PICKUPS : (pickupsQuery.data?.items ?? []);

  const modules = [
    {
      id: 'messages',
      title: t('edupage.modules.messages'),
      subtitle:
        unreadMessagesCount > 0
          ? `${unreadMessagesCount} ${t('dashboard.kpi.unreadMessages')}`
          : t('edupage.modules.messagesSub'),
      icon: Mail,
      iconColor: 'text-amber-500',
      bgColor: 'hover:border-amber-400 dark:hover:border-amber-600',
      action: () => navigate('/messages'),
    },
    {
      id: 'wizard',
      title: t('edupage.modules.wizard'),
      subtitle: t('edupage.modules.wizardSub'),
      icon: Wand2,
      iconColor: 'text-fuchsia-600 dark:text-fuchsia-400',
      bgColor: 'hover:border-fuchsia-400 dark:hover:border-fuchsia-600',
      action: () => {
        if (onOpenCreateUserModal) {
          onOpenCreateUserModal();
        } else {
          navigate('/users');
        }
      },
    },
    {
      id: 'webpage',
      title: t('edupage.modules.webpage'),
      subtitle: t('edupage.modules.webpageSub'),
      icon: Home,
      iconColor: 'text-teal-600 dark:text-teal-400',
      bgColor: 'hover:border-teal-400 dark:hover:border-teal-600',
      action: () => setActiveModal('webpage'),
    },
    {
      id: 'timetable',
      title: t('edupage.modules.timetable'),
      subtitle: t('edupage.modules.timetableSub'),
      icon: Calendar,
      iconColor: 'text-blue-600 dark:text-blue-400',
      bgColor: 'hover:border-blue-400 dark:hover:border-blue-600',
      action: () => navigate('/timetable'),
    },
    {
      id: 'substitution',
      title: t('edupage.modules.substitution'),
      subtitle: t('edupage.modules.substitutionSub'),
      icon: ArrowLeftRight,
      iconColor: 'text-rose-500 dark:text-rose-400',
      bgColor: 'hover:border-rose-400 dark:hover:border-rose-600',
      action: () => setActiveModal('substitution'),
    },
    {
      id: 'classRegister',
      title: t('edupage.modules.classRegister'),
      subtitle: t('edupage.modules.classRegisterSub'),
      icon: BookText,
      iconColor: 'text-sky-600 dark:text-sky-400',
      bgColor: 'hover:border-sky-400 dark:hover:border-sky-600',
      action: () => navigate('/lessons'),
    },
    {
      id: 'teacherAttendance',
      title: t('edupage.modules.teacherAttendance'),
      subtitle: t('edupage.modules.teacherAttendanceSub'),
      icon: UserCheck2,
      iconColor: 'text-blue-600 dark:text-blue-400',
      bgColor: 'hover:border-blue-400 dark:hover:border-blue-600',
      action: () => navigate('/attendance'),
    },
    {
      id: 'coursesOverview',
      title: t('edupage.modules.coursesOverview'),
      subtitle: t('edupage.modules.coursesOverviewSub'),
      icon: CheckCircle2,
      iconColor: 'text-emerald-600 dark:text-emerald-400',
      bgColor: 'hover:border-emerald-400 dark:hover:border-emerald-600',
      action: () => navigate('/subjects'),
    },
    {
      id: 'grades',
      title: t('edupage.modules.grades'),
      subtitle: t('edupage.modules.gradesSub'),
      icon: Award,
      iconColor: 'text-red-600 dark:text-red-400',
      bgColor: 'hover:border-red-400 dark:hover:border-red-600',
      action: () => setActiveModal('grades'),
    },
    {
      id: 'certificates',
      title: t('edupage.modules.certificates'),
      subtitle: t('edupage.modules.certificatesSub'),
      icon: FileCheck2,
      iconColor: 'text-pink-600 dark:text-pink-400',
      bgColor: 'hover:border-pink-400 dark:hover:border-pink-600',
      action: () => setActiveModal('certificates'),
    },
    {
      id: 'plans',
      title: t('edupage.modules.plans'),
      subtitle: t('edupage.modules.plansSub'),
      icon: Briefcase,
      iconColor: 'text-cyan-600 dark:text-cyan-400',
      bgColor: 'hover:border-cyan-400 dark:hover:border-cyan-600',
      action: () => setActiveModal('plans'),
    },
    {
      id: 'standards',
      title: t('edupage.modules.standards'),
      subtitle: t('edupage.modules.standardsSub'),
      icon: ShieldCheck,
      iconColor: 'text-emerald-600 dark:text-emerald-400',
      bgColor: 'hover:border-emerald-400 dark:hover:border-emerald-600',
      action: () => setActiveModal('standards'),
    },
    {
      id: 'results',
      title: t('edupage.modules.results'),
      subtitle: t('edupage.modules.resultsSub'),
      icon: BarChart3,
      iconColor: 'text-blue-600 dark:text-blue-400',
      bgColor: 'hover:border-blue-400 dark:hover:border-blue-600',
      action: () => setActiveModal('results'),
    },
    {
      id: 'agenda',
      title: t('edupage.modules.agenda'),
      subtitle: t('edupage.modules.agendaSub'),
      icon: BookOpen,
      iconColor: 'text-blue-600 dark:text-blue-400',
      bgColor: 'hover:border-blue-400 dark:hover:border-blue-600',
      action: () => navigate('/lessons'),
    },
    {
      id: 'studentAttendance',
      title: t('edupage.modules.studentAttendance'),
      subtitle: t('edupage.modules.studentAttendanceSub'),
      icon: CheckSquare,
      iconColor: 'text-emerald-600 dark:text-emerald-400',
      bgColor: 'hover:border-emerald-400 dark:hover:border-emerald-600',
      action: () => navigate('/attendance'),
    },
    {
      id: 'surveys',
      title: t('edupage.modules.surveys'),
      subtitle: t('edupage.modules.surveysSub'),
      icon: ClipboardList,
      iconColor: 'text-amber-600 dark:text-amber-400',
      bgColor: 'hover:border-amber-400 dark:hover:border-amber-600',
      action: () => setActiveModal('surveys'),
    },
    {
      id: 'basicData',
      title: t('edupage.modules.basicData'),
      subtitle: t('edupage.modules.basicDataSub'),
      icon: Database,
      iconColor: 'text-slate-600 dark:text-slate-400',
      bgColor: 'hover:border-slate-400 dark:hover:border-slate-600',
      action: () => navigate('/setup'),
    },
    {
      id: 'canteen',
      title: t('edupage.modules.canteen'),
      subtitle: t('edupage.modules.canteenSub'),
      icon: UtensilsCrossed,
      iconColor: 'text-violet-600 dark:text-violet-400',
      bgColor: 'hover:border-violet-400 dark:hover:border-violet-600',
      action: () => setActiveModal('canteen'),
    },
    {
      id: 'inside',
      title: t('edupage.modules.inside'),
      subtitle: t('edupage.modules.insideSub'),
      icon: Building,
      iconColor: 'text-sky-600 dark:text-sky-400',
      bgColor: 'hover:border-sky-400 dark:hover:border-sky-600',
      action: () => setActiveModal('inside'),
    },
    {
      id: 'applications',
      title: t('edupage.modules.applications'),
      subtitle: t('edupage.modules.applicationsSub'),
      icon: UserPlus,
      iconColor: 'text-slate-600 dark:text-slate-400',
      bgColor: 'hover:border-slate-400 dark:hover:border-slate-600',
      action: () => navigate(isAdmin ? '/admissions' : '/apply'),
    },
    {
      id: 'payments',
      title: t('edupage.modules.payments'),
      subtitle: t('edupage.modules.paymentsSub'),
      icon: Banknote,
      iconColor: 'text-emerald-600 dark:text-emerald-400',
      bgColor: 'hover:border-emerald-400 dark:hover:border-emerald-600',
      action: () => setActiveModal('payments'),
    },
    {
      id: 'photos',
      title: t('edupage.modules.photos'),
      subtitle: t('edupage.modules.photosSub'),
      icon: Camera,
      iconColor: 'text-teal-600 dark:text-teal-400',
      bgColor: 'hover:border-teal-400 dark:hover:border-teal-600',
      action: () => setActiveModal('photos'),
    },
    {
      id: 'noticeboard',
      title: t('edupage.modules.noticeboard'),
      subtitle: t('edupage.modules.noticeboardSub'),
      icon: Megaphone,
      iconColor: 'text-orange-500 dark:text-orange-400',
      bgColor: 'hover:border-orange-400 dark:hover:border-orange-600',
      action: () => navigate('/messages'),
    },
    {
      id: 'gdpr',
      title: t('edupage.modules.gdpr'),
      subtitle: t('edupage.modules.gdprSub'),
      icon: Lock,
      iconColor: 'text-blue-600 dark:text-blue-400',
      bgColor: 'hover:border-blue-400 dark:hover:border-blue-600',
      action: () => setActiveModal('gdpr'),
    },
    {
      id: 'pickup',
      title: t('edupage.modules.pickup'),
      subtitle: t('edupage.modules.pickupSub'),
      icon: Users,
      iconColor: 'text-purple-600 dark:text-purple-400',
      bgColor: 'hover:border-purple-400 dark:hover:border-purple-600',
      action: () => setActiveModal('pickup'),
    },
  ];

  const pickupStatusBadge = (status: PickupStatus) => {
    switch (status) {
      case 'ready':
        return { label: isAr ? 'جاهز للاستلام' : 'Ready at Gate', cls: 'text-emerald-700 bg-emerald-50 dark:bg-emerald-950/40' };
      case 'arrived':
        return { label: isAr ? 'وصل ولي الأمر' : 'Parent Arrived', cls: 'text-blue-700 bg-blue-50 dark:bg-blue-950/40' };
      case 'picked_up':
        return { label: isAr ? 'تم الانصراف' : 'Picked Up', cls: 'text-slate-700 bg-slate-100 dark:bg-slate-800' };
      default:
        return { label: isAr ? 'بانتظار الوصول' : 'Waiting', cls: 'text-amber-700 bg-amber-50 dark:bg-amber-950/40' };
    }
  };

  return (
    <div className="space-y-4">
      {/* Grid of 25 EduPage Modules */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
        {modules.map((mod) => {
          const Icon = mod.icon;
          return (
            <button
              key={mod.id}
              type="button"
              onClick={mod.action}
              className={`flex items-start gap-4 p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs hover:shadow-md transition-all text-start cursor-pointer group ${mod.bgColor}`}
            >
              <div
                className={`p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 shrink-0 transition-transform group-hover:scale-110 ${mod.iconColor}`}
              >
                <Icon className="h-6 w-6 stroke-[1.8]" aria-hidden="true" />
              </div>
              <div className="min-w-0 flex-1">
                <h4 className="text-sm font-bold text-slate-900 dark:text-slate-100 group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors truncate">
                  {mod.title}
                </h4>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 line-clamp-2 leading-relaxed">
                  {mod.subtitle}
                </p>
              </div>
            </button>
          );
        })}
      </div>

      {/* 1. Substitution Modal */}
      {activeModal === 'substitution' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-lg bg-rose-50 dark:bg-rose-950/40 text-rose-600">
                  <ArrowLeftRight className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                    {t('edupage.modules.substitution')}
                  </h3>
                  <p className="text-xs text-slate-500">
                    {isAr ? 'جدول تغطية المعلمين الغائبين (مرتبط بقاعدة البيانات)' : 'Teacher cover & substitution records (DB synced)'}
                  </p>
                </div>
              </div>
              <button type="button" onClick={closeModal} className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>

            {formError && <p className="text-xs text-red-600 bg-red-50 dark:bg-red-950/40 p-2.5 rounded-lg">{formError}</p>}

            {!isPreviewMode && substitutionsQuery.isLoading ? (
              <div className="h-24 rounded-xl bg-slate-100 dark:bg-slate-800 animate-pulse" />
            ) : substitutionsList.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-500">
                {isAr ? 'لا توجد حصص بديلة مسجلة حالياً.' : 'No substitution records yet.'}
              </p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {substitutionsList.map((sub) => (
                  <div key={sub.id} className="py-3.5 flex flex-wrap items-center justify-between gap-4 text-xs">
                    <div>
                      <span className="font-semibold text-rose-600 dark:text-rose-400">
                        {isAr ? 'غائب: ' : 'Absent: '}
                        {sub.absentTeacherName} ({isAr && sub.subjectNameAr ? sub.subjectNameAr : sub.subjectName})
                      </span>
                      <div className="mt-1 text-slate-700 dark:text-slate-300 font-medium">
                        {isAr ? 'المعلم البديل: ' : 'Cover Teacher: '}
                        <span className="text-blue-600 font-bold">{sub.substituteTeacherName}</span>
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {sub.groupName} {sub.roomName ? `· ${sub.roomName}` : ''} {sub.reason ? `(${sub.reason})` : ''} · {sub.substitutionDate}
                      </div>
                    </div>
                    <span className="px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 font-medium text-slate-700 dark:text-slate-300 shrink-0">
                      {isAr && sub.periodLabelAr ? sub.periodLabelAr : sub.periodLabel} ({sub.startTime}-{sub.endTime})
                    </span>
                  </div>
                ))}
              </div>
            )}

            {isAdmin && !isPreviewMode && optionsQuery.data && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  createSubMutation.mutate();
                }}
                className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-3 text-xs"
              >
                <div className="font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                  <Plus className="h-3.5 w-3.5" />
                  <span>{isAr ? 'تسجيل حصة بديلة جديدة' : 'Assign New Substitution'}</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <input type="date" value={subForm.substitutionDate} onChange={(e) => setSubForm({ ...subForm, substitutionDate: e.target.value })} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5" required />
                  <select value={subForm.periodId} onChange={(e) => setSubForm({ ...subForm, periodId: e.target.value })} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5" required>
                    <option value="">{isAr ? 'اختر الحصة...' : 'Select period...'}</option>
                    {optionsQuery.data.periods.map((p) => (
                      <option key={p.id} value={p.id}>{isAr && p.labelAr ? p.labelAr : p.label} ({p.startTime})</option>
                    ))}
                  </select>
                  <select value={subForm.groupId} onChange={(e) => setSubForm({ ...subForm, groupId: e.target.value })} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5" required>
                    <option value="">{isAr ? 'اختر الصف...' : 'Select group...'}</option>
                    {optionsQuery.data.groups.map((g) => (
                      <option key={g.id} value={g.id}>{g.name}</option>
                    ))}
                  </select>
                  <select value={subForm.subjectId} onChange={(e) => setSubForm({ ...subForm, subjectId: e.target.value })} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5" required>
                    <option value="">{isAr ? 'اختر المادة...' : 'Select subject...'}</option>
                    {optionsQuery.data.subjects.map((s) => (
                      <option key={s.id} value={s.id}>{isAr && s.nameAr ? s.nameAr : s.name}</option>
                    ))}
                  </select>
                  <select value={subForm.absentTeacherId} onChange={(e) => setSubForm({ ...subForm, absentTeacherId: e.target.value })} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5" required>
                    <option value="">{isAr ? 'المعلم الغائب...' : 'Absent teacher...'}</option>
                    {optionsQuery.data.teachers.map((tc) => (
                      <option key={tc.id} value={tc.id}>{tc.fullName}</option>
                    ))}
                  </select>
                  <select value={subForm.substituteTeacherId} onChange={(e) => setSubForm({ ...subForm, substituteTeacherId: e.target.value })} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5" required>
                    <option value="">{isAr ? 'المعلم البديل...' : 'Cover teacher...'}</option>
                    {optionsQuery.data.teachers.map((tc) => (
                      <option key={tc.id} value={tc.id}>{tc.fullName}</option>
                    ))}
                  </select>
                </div>
                <div className="flex items-center gap-2">
                  <input type="text" placeholder={isAr ? 'السبب (اختياري)' : 'Reason (optional)'} value={subForm.reason} onChange={(e) => setSubForm({ ...subForm, reason: e.target.value })} className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5" />
                  <button type="submit" disabled={createSubMutation.isPending} className="px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-semibold cursor-pointer">
                    {createSubMutation.isPending ? t('common.saving') : t('common.create')}
                  </button>
                </div>
              </form>
            )}

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button type="button" onClick={closeModal} className="px-4 py-2 text-xs font-semibold rounded-lg bg-slate-200 dark:bg-slate-800 text-slate-800 dark:text-slate-200 cursor-pointer">
                {t('edupage.close')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 2. Grades Modal */}
      {activeModal === 'grades' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-lg bg-red-50 dark:bg-red-950/40 text-red-600">
                  <Award className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                    {t('edupage.modules.grades')}
                  </h3>
                  <p className="text-xs text-slate-500">
                    {isAr ? 'دفتر العلامات ومعدلات الطلاب المحفوظة' : 'Gradebook & student marks stored in database'}
                  </p>
                </div>
              </div>
              <button type="button" onClick={closeModal} className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>

            {formError && <p className="text-xs text-red-600 bg-red-50 dark:bg-red-950/40 p-2.5 rounded-lg">{formError}</p>}

            {!isPreviewMode && gradesQuery.isLoading ? (
              <div className="h-28 rounded-xl bg-slate-100 dark:bg-slate-800 animate-pulse" />
            ) : gradesList.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-500">
                {isAr ? 'لا توجد درجات مسجلة حتى الآن.' : 'No grade records found yet.'}
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-start">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-700 text-slate-500 font-semibold">
                      <th className="py-2 text-start">{isAr ? 'الطالب' : 'Student'}</th>
                      <th className="py-2 text-start">{isAr ? 'المادة' : 'Subject'}</th>
                      <th className="py-2 text-center">{isAr ? 'الأعمال /20' : 'CW /20'}</th>
                      <th className="py-2 text-center">{isAr ? 'النصفي /30' : 'Mid /30'}</th>
                      <th className="py-2 text-center">{isAr ? 'الشفهي /10' : 'Lab /10'}</th>
                      <th className="py-2 text-center">{isAr ? 'النهائي /40' : 'Final /40'}</th>
                      <th className="py-2 text-end">{isAr ? 'المجموع' : 'Total'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-medium">
                    {gradesList.map((row) => (
                      <tr key={row.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="py-2.5">
                          <div className="font-bold text-slate-900 dark:text-slate-100">{row.studentName}</div>
                          <div className="text-[10px] text-slate-400">{row.studentCode} · {row.term}</div>
                        </td>
                        <td className="py-2.5 font-semibold text-slate-700 dark:text-slate-200">
                          {isAr && row.subjectNameAr ? row.subjectNameAr : row.subjectName}
                        </td>
                        <td className="py-2.5 text-center tabular-nums">{row.courseworkScore}/20</td>
                        <td className="py-2.5 text-center tabular-nums">{row.midtermScore}/30</td>
                        <td className="py-2.5 text-center tabular-nums">{row.oralLabScore}/10</td>
                        <td className="py-2.5 text-center tabular-nums">{row.finalScore}/40</td>
                        <td className="py-2.5 text-end font-bold text-emerald-600 tabular-nums">{row.totalScore}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {isStaff && !isPreviewMode && optionsQuery.data && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  upsertGradeMutation.mutate();
                }}
                className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-3 text-xs"
              >
                <div className="font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                  <Plus className="h-3.5 w-3.5" />
                  <span>{isAr ? 'رصد أو تحديث درجة طالب' : 'Save Student Grade'}</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <select value={gradeForm.studentId} onChange={(e) => setGradeForm({ ...gradeForm, studentId: e.target.value })} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5" required>
                    <option value="">{isAr ? 'اختر الطالب...' : 'Select student...'}</option>
                    {optionsQuery.data.students.map((st) => (
                      <option key={st.id} value={st.id}>{st.fullName} ({st.studentCode})</option>
                    ))}
                  </select>
                  <select value={gradeForm.subjectId} onChange={(e) => setGradeForm({ ...gradeForm, subjectId: e.target.value })} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5" required>
                    <option value="">{isAr ? 'اختر المادة...' : 'Select subject...'}</option>
                    {optionsQuery.data.subjects.map((s) => (
                      <option key={s.id} value={s.id}>{isAr && s.nameAr ? s.nameAr : s.name}</option>
                    ))}
                  </select>
                  <input type="text" value={gradeForm.term} onChange={(e) => setGradeForm({ ...gradeForm, term: e.target.value })} placeholder="Term 1" className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5" required />
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 items-end">
                  <label className="space-y-1">
                    <span className="text-[11px] text-slate-500">{isAr ? 'أعمال (0-20)' : 'CW (0-20)'}</span>
                    <input type="number" min={0} max={20} value={gradeForm.courseworkScore} onChange={(e) => setGradeForm({ ...gradeForm, courseworkScore: e.target.value })} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5" required />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] text-slate-500">{isAr ? 'نصفي (0-30)' : 'Mid (0-30)'}</span>
                    <input type="number" min={0} max={30} value={gradeForm.midtermScore} onChange={(e) => setGradeForm({ ...gradeForm, midtermScore: e.target.value })} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5" required />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] text-slate-500">{isAr ? 'شفهي (0-10)' : 'Lab (0-10)'}</span>
                    <input type="number" min={0} max={10} value={gradeForm.oralLabScore} onChange={(e) => setGradeForm({ ...gradeForm, oralLabScore: e.target.value })} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5" required />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] text-slate-500">{isAr ? 'نهائي (0-40)' : 'Final (0-40)'}</span>
                    <input type="number" min={0} max={40} value={gradeForm.finalScore} onChange={(e) => setGradeForm({ ...gradeForm, finalScore: e.target.value })} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5" required />
                  </label>
                  <button type="submit" disabled={upsertGradeMutation.isPending} className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-semibold cursor-pointer">
                    {upsertGradeMutation.isPending ? t('common.saving') : t('common.save')}
                  </button>
                </div>
              </form>
            )}

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button type="button" onClick={closeModal} className="px-4 py-2 text-xs font-semibold rounded-lg bg-slate-200 dark:bg-slate-800 text-slate-800 dark:text-slate-200 cursor-pointer">
                {t('edupage.close')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 2b. Student Results Analytics Modal */}
      {activeModal === 'results' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-6xl max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-lg bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400">
                  <BarChart3 className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                    {t('edupage.modules.results')}
                  </h3>
                  <p className="text-xs text-slate-500">
                    {t('edupage.modules.resultsSub')}
                  </p>
                </div>
              </div>
              <button type="button" onClick={closeModal} className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-800 cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>

            <StudentResultsAnalytics />

            <div className="flex justify-end pt-2 border-t border-slate-200 dark:border-slate-800">
              <button type="button" onClick={closeModal} className="px-4 py-2 text-xs font-semibold rounded-lg bg-slate-200 dark:bg-slate-800 text-slate-800 dark:text-slate-200 cursor-pointer">
                {t('edupage.close')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 3. Certificates & Printouts Modal */}
      {activeModal === 'certificates' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-lg bg-pink-50 dark:bg-pink-950/40 text-pink-600">
                  <FileCheck2 className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                    {t('edupage.modules.certificates')}
                  </h3>
                  <p className="text-xs text-slate-500">
                    {isAr ? 'طباعة كشوف العلامات والشهادات المعتمدة' : 'Official transcripts & student certificates generator'}
                  </p>
                </div>
              </div>
              <button type="button" onClick={closeModal} className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-2 text-xs">
              {[
                { title: isAr ? 'جلاء الدرجات الفصلي (Term Report Card)' : 'Term Report Card (Grades & Attendance)' },
                { title: isAr ? 'شهادة تقدير وتفوق أكاديمي' : 'Academic Excellence Certificate' },
                { title: isAr ? 'إفادة تسجيل وانتظام دراسي' : 'Student Enrollment Certificate' },
                { title: isAr ? 'بطاقة الطالب المدرسية الرسمية' : 'Official School Student ID Card' },
              ].map((doc, idx) => (
                <div key={idx} className="flex items-center justify-between p-3 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors">
                  <span className="font-semibold text-slate-800 dark:text-slate-200">{doc.title}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setPrintedDoc(doc.title);
                      window.print();
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400 hover:bg-blue-100 font-medium cursor-pointer"
                  >
                    <Printer className="h-3.5 w-3.5" />
                    <span>{printedDoc === doc.title ? (isAr ? 'تمت الطباعة ✓' : 'Printed ✓') : (isAr ? 'طباعة' : 'Print')}</span>
                  </button>
                </div>
              ))}
            </div>

            <div className="flex justify-end pt-2 border-t border-slate-100 dark:border-slate-800">
              <button type="button" onClick={closeModal} className="px-4 py-2 text-xs font-semibold rounded-lg bg-slate-200 dark:bg-slate-800 text-slate-800 dark:text-slate-200 cursor-pointer">
                {t('edupage.close')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 4. Canteen Modal */}
      {activeModal === 'canteen' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-lg bg-purple-50 dark:bg-purple-950/40 text-purple-600">
                  <UtensilsCrossed className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                    {t('edupage.modules.canteen')}
                  </h3>
                  <p className="text-xs text-slate-500">
                    {isAr ? 'قائمة الوجبات اليومية المحفوظة في قاعدة البيانات' : 'Cafeteria menu items synced with database'}
                  </p>
                </div>
              </div>
              <button type="button" onClick={closeModal} className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>

            {formError && <p className="text-xs text-red-600 bg-red-50 dark:bg-red-950/40 p-2.5 rounded-lg">{formError}</p>}

            {!isPreviewMode && canteenQuery.isLoading ? (
              <div className="h-24 rounded-xl bg-slate-100 dark:bg-slate-800 animate-pulse" />
            ) : canteenList.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-500">
                {isAr ? 'لا توجد وجبات مضافة في المقصف حالياً.' : 'No canteen items added yet.'}
              </p>
            ) : (
              <div className="space-y-2.5 text-xs">
                {canteenList.map((item) => (
                  <div
                    key={item.id}
                    className={`p-3.5 rounded-xl border flex items-center justify-between gap-3 ${
                      item.isDailySpecial
                        ? 'bg-purple-50/70 dark:bg-purple-950/20 border-purple-200 dark:border-purple-900/60'
                        : 'border-slate-200 dark:border-slate-800'
                    }`}
                  >
                    <div>
                      <div className="font-bold text-slate-900 dark:text-slate-100">
                        {isAr && item.nameAr ? item.nameAr : item.name}
                        {item.calories !== null && (
                          <span className="text-slate-400 font-normal ms-2">({item.calories} kcal)</span>
                        )}
                      </div>
                      {(item.description || item.descriptionAr) && (
                        <p className="text-slate-500 mt-0.5">
                          {isAr && item.descriptionAr ? item.descriptionAr : item.description}
                        </p>
                      )}
                    </div>
                    <span className="font-mono font-bold text-purple-700 dark:text-purple-300 shrink-0">
                      {(item.priceCents / 100).toFixed(0)} {item.currency}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {isAdmin && !isPreviewMode && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  createCanteenMutation.mutate();
                }}
                className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-2.5 text-xs"
              >
                <div className="font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                  <Plus className="h-3.5 w-3.5" />
                  <span>{isAr ? 'إضافة وجبة للمقصف' : 'Add Canteen Item'}</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input type="text" placeholder={isAr ? 'اسم الوجبة (EN)' : 'Item name (EN)'} value={canteenForm.name} onChange={(e) => setCanteenForm({ ...canteenForm, name: e.target.value })} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5" required />
                  <input type="text" placeholder={isAr ? 'اسم الوجبة (AR)' : 'Item name (AR)'} value={canteenForm.nameAr} onChange={(e) => setCanteenForm({ ...canteenForm, nameAr: e.target.value })} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5" />
                  <input type="number" min={0} placeholder={isAr ? 'السعر (AED)' : 'Price (AED)'} value={canteenForm.priceAed} onChange={(e) => setCanteenForm({ ...canteenForm, priceAed: e.target.value })} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5" required />
                  <input type="number" min={0} placeholder={isAr ? 'السعرات الحرارية' : 'Calories'} value={canteenForm.calories} onChange={(e) => setCanteenForm({ ...canteenForm, calories: e.target.value })} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5" />
                </div>
                <div className="flex items-center justify-between">
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" checked={canteenForm.isDailySpecial} onChange={(e) => setCanteenForm({ ...canteenForm, isDailySpecial: e.target.checked })} />
                    <span>{isAr ? 'وجبة اليوم المميزة' : 'Daily special'}</span>
                  </label>
                  <button type="submit" disabled={createCanteenMutation.isPending} className="px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-semibold cursor-pointer">
                    {createCanteenMutation.isPending ? t('common.saving') : t('common.create')}
                  </button>
                </div>
              </form>
            )}

            <div className="flex justify-end pt-2 border-t border-slate-100 dark:border-slate-800">
              <button type="button" onClick={closeModal} className="px-4 py-2 text-xs font-semibold rounded-lg bg-slate-200 dark:bg-slate-800 text-slate-800 dark:text-slate-200 cursor-pointer">
                {t('edupage.close')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 5. Student Pick Up Modal */}
      {activeModal === 'pickup' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-lg bg-purple-50 dark:bg-purple-950/40 text-purple-600">
                  <Users className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                    {t('edupage.modules.pickup')}
                  </h3>
                  <p className="text-xs text-slate-500">
                    {isAr ? 'طابور الانصراف وأولياء الأمور المعتمدين (مرتبط بقاعدة البيانات)' : 'Dismissal queue & guardian check-in (DB synced)'}
                  </p>
                </div>
              </div>
              <button type="button" onClick={closeModal} className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>

            {formError && <p className="text-xs text-red-600 bg-red-50 dark:bg-red-950/40 p-2.5 rounded-lg">{formError}</p>}

            {!isPreviewMode && pickupsQuery.isLoading ? (
              <div className="h-24 rounded-xl bg-slate-100 dark:bg-slate-800 animate-pulse" />
            ) : pickupsList.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-500">
                {isAr ? 'لا توجد طلبات استلام طلاب مسجلة اليوم.' : 'No pickup entries scheduled yet.'}
              </p>
            ) : (
              <div className="space-y-2.5 text-xs">
                {pickupsList.map((row) => {
                  const badge = pickupStatusBadge(row.status);
                  return (
                    <div key={row.id} className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h5 className="font-bold text-slate-900 dark:text-slate-100">
                          {row.studentName} {row.groupName ? `(${row.groupName})` : ''}
                        </h5>
                        <p className="text-slate-500 mt-0.5">
                          {row.guardianName} · {row.gateName} · {row.pickupDate}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className={`px-2.5 py-1 rounded-full font-bold ${badge.cls}`}>
                          {badge.label}
                        </span>
                        {!isPreviewMode && isStaff && row.status !== 'picked_up' && (
                          <button
                            type="button"
                            onClick={() =>
                              updatePickupStatusMutation.mutate({
                                id: row.id,
                                status: row.status === 'ready' ? 'picked_up' : 'ready',
                              })
                            }
                            className="px-2.5 py-1 rounded-lg bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400 font-semibold hover:bg-blue-100 cursor-pointer"
                          >
                            {row.status === 'ready' ? (isAr ? 'تأكيد الاستلام' : 'Mark Picked Up') : (isAr ? 'تجهيز بالبوابة' : 'Mark Ready')}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {isStaff && !isPreviewMode && optionsQuery.data && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  createPickupMutation.mutate();
                }}
                className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-2.5 text-xs"
              >
                <div className="font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                  <Plus className="h-3.5 w-3.5" />
                  <span>{isAr ? 'إضافة طالب لطابور الانصراف' : 'Register Student Pickup'}</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <select value={pickupForm.studentId} onChange={(e) => setPickupForm({ ...pickupForm, studentId: e.target.value })} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5" required>
                    <option value="">{isAr ? 'اختر الطالب...' : 'Select student...'}</option>
                    {optionsQuery.data.students.map((st) => (
                      <option key={st.id} value={st.id}>{st.fullName}</option>
                    ))}
                  </select>
                  <input type="text" placeholder={isAr ? 'اسم المستلم / ولي الأمر' : 'Guardian name'} value={pickupForm.guardianName} onChange={(e) => setPickupForm({ ...pickupForm, guardianName: e.target.value })} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5" required />
                  <input type="text" placeholder={isAr ? 'البوابة' : 'Gate'} value={pickupForm.gateName} onChange={(e) => setPickupForm({ ...pickupForm, gateName: e.target.value })} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5" required />
                </div>
                <div className="flex justify-end">
                  <button type="submit" disabled={createPickupMutation.isPending} className="px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-semibold cursor-pointer">
                    {createPickupMutation.isPending ? t('common.saving') : t('common.create')}
                  </button>
                </div>
              </form>
            )}

            <div className="flex justify-end pt-2 border-t border-slate-100 dark:border-slate-800">
              <button type="button" onClick={closeModal} className="px-4 py-2 text-xs font-semibold rounded-lg bg-slate-200 dark:bg-slate-800 text-slate-800 dark:text-slate-200 cursor-pointer">
                {t('edupage.close')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 6. Payments & Invoices Modal */}
      {activeModal === 'payments' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600">
                  <Banknote className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                    {t('edupage.modules.payments')}
                  </h3>
                  <p className="text-xs text-slate-500">
                    {isAr ? 'الأقساط المدرسية والفواتير المحفوظة في قاعدة البيانات' : 'Tuition fees & billing statements (DB synced)'}
                  </p>
                </div>
              </div>
              <button type="button" onClick={closeModal} className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>

            {formError && <p className="text-xs text-red-600 bg-red-50 dark:bg-red-950/40 p-2.5 rounded-lg">{formError}</p>}

            {!isPreviewMode && invoicesQuery.isLoading ? (
              <div className="h-24 rounded-xl bg-slate-100 dark:bg-slate-800 animate-pulse" />
            ) : invoicesList.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-500">
                {isAr ? 'لا توجد فواتير مسجلة.' : 'No invoices found.'}
              </p>
            ) : (
              <div className="space-y-2.5 text-xs">
                {invoicesList.map((inv) => {
                  const isPaid = inv.status === 'paid';
                  return (
                    <div
                      key={inv.id}
                      className={`p-3.5 rounded-xl border flex flex-wrap items-center justify-between gap-3 ${
                        isPaid
                          ? 'border-slate-200 dark:border-slate-800'
                          : 'border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30'
                      }`}
                    >
                      <div>
                        <span className={`font-bold ${isPaid ? 'text-slate-800 dark:text-slate-200' : 'text-rose-900 dark:text-rose-200'}`}>
                          {inv.invoiceNumber} · {isAr && inv.titleAr ? inv.titleAr : inv.title}
                        </span>
                        <p className="text-slate-500 mt-0.5">
                          {inv.studentName ? `${inv.studentName} · ` : ''}
                          {isAr ? 'الاستحقاق: ' : 'Due: '}
                          {inv.dueDate}
                        </p>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <div className="text-end">
                          <div className={`font-bold font-mono text-sm ${isPaid ? 'text-slate-800 dark:text-slate-200' : 'text-rose-800 dark:text-rose-300'}`}>
                            {(inv.amountCents / 100).toLocaleString()} {inv.currency}
                          </div>
                          <span className={`text-[10px] font-bold ${isPaid ? 'text-emerald-600' : 'text-rose-600'}`}>
                            {isPaid ? (isAr ? 'تم السداد ✓' : 'Paid ✓') : (isAr ? 'مستحق السداد' : 'Unpaid')}
                          </span>
                        </div>
                        {isAdmin && !isPreviewMode && !isPaid && (
                          <button
                            type="button"
                            onClick={() => markInvoicePaidMutation.mutate(inv.id)}
                            className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer"
                          >
                            {isAr ? 'تأكيد السداد' : 'Mark Paid'}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {isAdmin && !isPreviewMode && optionsQuery.data && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  createInvoiceMutation.mutate();
                }}
                className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-2.5 text-xs"
              >
                <div className="font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                  <Plus className="h-3.5 w-3.5" />
                  <span>{isAr ? 'إصدار فاتورة جديدة' : 'Issue New Invoice'}</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input type="text" placeholder={isAr ? 'رقم الفاتورة (مثل 04-26-007192)' : 'Invoice #'} value={invoiceForm.invoiceNumber} onChange={(e) => setInvoiceForm({ ...invoiceForm, invoiceNumber: e.target.value })} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5" required />
                  <select value={invoiceForm.studentId} onChange={(e) => setInvoiceForm({ ...invoiceForm, studentId: e.target.value })} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5">
                    <option value="">{isAr ? 'فاتورة عامة للمدرسة' : 'School-wide / No specific student'}</option>
                    {optionsQuery.data.students.map((st) => (
                      <option key={st.id} value={st.id}>{st.fullName} ({st.studentCode})</option>
                    ))}
                  </select>
                  <input type="text" placeholder={isAr ? 'وصف الرسوم' : 'Invoice title'} value={invoiceForm.title} onChange={(e) => setInvoiceForm({ ...invoiceForm, title: e.target.value })} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5" required />
                  <input type="number" min={0} step="0.01" placeholder={isAr ? 'المبلغ (AED)' : 'Amount (AED)'} value={invoiceForm.amountAed} onChange={(e) => setInvoiceForm({ ...invoiceForm, amountAed: e.target.value })} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5" required />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <input type="date" value={invoiceForm.dueDate} onChange={(e) => setInvoiceForm({ ...invoiceForm, dueDate: e.target.value })} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5" required />
                  <button type="submit" disabled={createInvoiceMutation.isPending} className="px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-semibold cursor-pointer">
                    {createInvoiceMutation.isPending ? t('common.saving') : t('common.create')}
                  </button>
                </div>
              </form>
            )}

            <div className="flex justify-end pt-2 border-t border-slate-100 dark:border-slate-800">
              <button type="button" onClick={closeModal} className="px-4 py-2 text-xs font-semibold rounded-lg bg-slate-200 dark:bg-slate-800 text-slate-800 dark:text-slate-200 cursor-pointer">
                {t('edupage.close')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 7. Generic Informational EduPage Modal for portal reference tiles */}
      {activeModal && !['substitution', 'grades', 'results', 'certificates', 'canteen', 'pickup', 'payments'].includes(activeModal) && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-lg bg-blue-50 dark:bg-blue-950/40 text-blue-600">
                  <Info className="h-5 w-5" />
                </div>
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100 capitalize">
                  {activeModal}
                </h3>
              </div>
              <button type="button" onClick={closeModal} className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              {isAr
                ? 'هذه الوحدة جاهزة ضمن بوابة المدرسة، ويمكنك متابعة السجلات المرتبطة بها من أقسام الدروس، المقررات، الإعدادات، والرسائل في القائمة الجانبية.'
                : 'This portal module is active in the workspace. Related academic and administrative records can also be managed via Lessons, Subjects, Setup, and Messages.'}
            </p>
            <div className="flex justify-end pt-2 border-t border-slate-100 dark:border-slate-800">
              <button type="button" onClick={closeModal} className="px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white cursor-pointer">
                {t('edupage.close')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
