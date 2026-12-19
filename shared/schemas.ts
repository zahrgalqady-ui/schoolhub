import { z } from 'zod';

export const USER_ROLES = ['admin', 'teacher', 'student', 'parent'] as const;
export type UserRole = (typeof USER_ROLES)[number];
export const userRoleSchema = z.enum(USER_ROLES);

export const WEEK_DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
export type WeekDay = (typeof WEEK_DAYS)[number];
export const weekDaySchema = z.enum(WEEK_DAYS);

export const DEFAULT_WEEK_DAYS: readonly WeekDay[] = ['sun', 'mon', 'tue', 'wed', 'thu'];

export const SUPPORTED_LANGS = ['en', 'ar'] as const;
export type SupportedLang = (typeof SUPPORTED_LANGS)[number];
export const supportedLangSchema = z.enum(SUPPORTED_LANGS);

export const LESSON_STATUSES = ['planned', 'completed', 'cancelled'] as const;
export type LessonStatus = (typeof LESSON_STATUSES)[number];
export const lessonStatusSchema = z.enum(LESSON_STATUSES);

export const ATTENDANCE_STATUSES = ['present', 'absent', 'late', 'excused'] as const;
export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];
export const attendanceStatusSchema = z.enum(ATTENDANCE_STATUSES);

export const SUBJECT_COLOR_PALETTE = [
  '#2563EB',
  '#059669',
  '#D97706',
  '#DC2626',
  '#7C3AED',
  '#0891B2',
  '#DB2777',
  '#4F46E5',
] as const;

export const uuidSchema = z.string().uuid('Invalid UUID identifier');

export const idParamSchema = z.object({
  id: uuidSchema,
});

export const paginationQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).default(0),
});
export type PaginationQuery = z.infer<typeof paginationQuerySchema>;

export const loginSchema = z.object({
  identifier: z
    .string()
    .trim()
    .min(2, 'Email or username is required')
    .max(255, 'Identifier is too long'),
  password: z
    .string()
    .min(6, 'Password must be at least 6 characters')
    .max(128, 'Password is too long'),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const bootstrapAdminSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3, 'Username must be at least 3 characters')
    .max(64)
    .regex(
      /^[a-zA-Z0-9_.-]+$/,
      'Username may only contain letters, numbers, underscores, dots, and hyphens',
    ),
  email: z.string().trim().email('Valid email is required').max(255),
  fullName: z.string().trim().min(2, 'Full name is required').max(150),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
});
export type BootstrapAdminInput = z.infer<typeof bootstrapAdminSchema>;

export const createUserSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3, 'Username must be at least 3 characters')
    .max(64)
    .regex(/^[a-zA-Z0-9_.-]+$/, 'Invalid username format')
    .optional()
    .or(z.literal('')),
  email: z.string().trim().email('Valid email is required').max(255).optional().or(z.literal('')),
  fullName: z.string().trim().min(2, 'Full three-part name is required').max(150),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  phone: z.string().trim().max(40).optional().or(z.literal('')),
  role: userRoleSchema,
  preferredLang: supportedLangSchema.default('en'),
});
export type CreateUserInput = z.infer<typeof createUserSchema>;

export const updatePreferencesSchema = z.object({
  preferredLang: supportedLangSchema,
});
export type UpdatePreferencesInput = z.infer<typeof updatePreferencesSchema>;

// --- Phase 2: Academic Setup Schemas ---

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;
const timeHHMMRegex = /^([01]\d|2[0-3]):[0-5]\d$/;
const hexColorRegex = /^#[0-9A-Fa-f]{6}$/;

export const createAcademicYearSchema = z
  .object({
    name: z.string().trim().min(2, 'Academic year name is required').max(100),
    startDate: z.string().trim().regex(isoDateRegex, 'Use YYYY-MM-DD format'),
    endDate: z.string().trim().regex(isoDateRegex, 'Use YYYY-MM-DD format'),
    isCurrent: z.boolean().default(false),
    weekDays: z.array(weekDaySchema).min(1, 'Select at least one school day').max(7).default([
      ...DEFAULT_WEEK_DAYS,
    ]),
  })
  .refine((data) => data.endDate > data.startDate, {
    path: ['endDate'],
    message: 'End date must be after start date',
  });
export type CreateAcademicYearInput = z.infer<typeof createAcademicYearSchema>;

export const updateAcademicYearSchema = z
  .object({
    name: z.string().trim().min(2, 'Academic year name is required').max(100).optional(),
    startDate: z.string().trim().regex(isoDateRegex, 'Use YYYY-MM-DD format').optional(),
    endDate: z.string().trim().regex(isoDateRegex, 'Use YYYY-MM-DD format').optional(),
    isCurrent: z.boolean().optional(),
    weekDays: z.array(weekDaySchema).min(1).max(7).optional(),
  })
  .refine(
    (data) => {
      if (data.startDate && data.endDate) {
        return data.endDate > data.startDate;
      }
      return true;
    },
    {
      path: ['endDate'],
      message: 'End date must be after start date',
    },
  );
export type UpdateAcademicYearInput = z.infer<typeof updateAcademicYearSchema>;

export const createGroupSchema = z.object({
  name: z.string().trim().min(2, 'Group name is required').max(120),
  gradeLevel: z.string().trim().min(1, 'Grade level is required').max(64),
  academicYear: z.string().trim().min(2, 'Academic year is required').max(32),
  academicYearId: uuidSchema.nullable().optional(),
});
export type CreateGroupInput = z.infer<typeof createGroupSchema>;

export const updateGroupSchema = createGroupSchema.partial();
export type UpdateGroupInput = z.infer<typeof updateGroupSchema>;

export const assignGroupStudentsSchema = z.object({
  studentIds: z.array(uuidSchema).max(500),
});
export type AssignGroupStudentsInput = z.infer<typeof assignGroupStudentsSchema>;

export const GROUP_LIFECYCLE_EVENT_TYPES = [
  'GROUP_CREATED',
  'GROUP_UPDATED',
  'GROUP_ARCHIVED',
  'GROUP_RESTORED',
] as const;
export type GroupLifecycleEventType = (typeof GROUP_LIFECYCLE_EVENT_TYPES)[number];

export const GROUP_LIFECYCLE_AUDIT_ACTIONS = [
  'GROUP_ARCHIVED',
  'GROUP_RESTORED',
] as const;
export type GroupLifecycleAuditAction = (typeof GROUP_LIFECYCLE_AUDIT_ACTIONS)[number];

export const archiveGroupSchema = z.object({
  expectedVersion: z.number().int().positive(),
});
export type ArchiveGroupInput = z.infer<typeof archiveGroupSchema>;

export const restoreGroupSchema = z.object({
  expectedVersion: z.number().int().positive(),
});
export type RestoreGroupInput = z.infer<typeof restoreGroupSchema>;

export const createSubjectSchema = z.object({
  name: z.string().trim().min(2, 'Subject name is required').max(120),
  nameAr: z.string().trim().max(120).nullable().optional(),
  code: z
    .string()
    .trim()
    .min(2, 'Subject code is required')
    .max(32)
    .regex(/^[a-zA-Z0-9_-]+$/, 'Code may only contain letters, numbers, underscores, and hyphens'),
  color: z.string().trim().regex(hexColorRegex, 'Invalid hex color').default('#2563EB'),
});
export type CreateSubjectInput = z.infer<typeof createSubjectSchema>;

export const updateSubjectSchema = createSubjectSchema.partial();
export type UpdateSubjectInput = z.infer<typeof updateSubjectSchema>;

export const createTeacherSchema = z.object({
  fullName: z.string().trim().min(2, 'Full name is required').max(150),
  username: z
    .string()
    .trim()
    .min(3, 'Username must be at least 3 characters')
    .max(64)
    .regex(/^[a-zA-Z0-9_.-]+$/, 'Invalid username format'),
  email: z.string().trim().email('Valid email is required').max(255),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  preferredLang: supportedLangSchema.default('en'),
  employeeCode: z.string().trim().min(2, 'Employee code is required').max(64),
  specialization: z.string().trim().max(150).nullable().optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  subjectIds: z.array(uuidSchema).max(50).default([]),
});
export type CreateTeacherInput = z.infer<typeof createTeacherSchema>;

export const updateTeacherSchema = z.object({
  fullName: z.string().trim().min(2).max(150).optional(),
  employeeCode: z.string().trim().min(2).max(64).optional(),
  specialization: z.string().trim().max(150).nullable().optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  subjectIds: z.array(uuidSchema).max(50).optional(),
});
export type UpdateTeacherInput = z.infer<typeof updateTeacherSchema>;

export const assignTeacherSubjectsSchema = z.object({
  subjectIds: z.array(uuidSchema).max(50),
});
export type AssignTeacherSubjectsInput = z.infer<typeof assignTeacherSubjectsSchema>;

export const createRoomSchema = z.object({
  name: z.string().trim().min(1, 'Room name is required').max(100),
  building: z.string().trim().max(100).nullable().optional(),
  capacity: z.coerce.number().int().min(1, 'Minimum capacity is 1').max(500).default(30),
});
export type CreateRoomInput = z.infer<typeof createRoomSchema>;

export const updateRoomSchema = createRoomSchema.partial();
export type UpdateRoomInput = z.infer<typeof updateRoomSchema>;

export const createPeriodSchema = z
  .object({
    orderIndex: z.coerce.number().int().min(1, 'Order must be at least 1').max(24),
    label: z.string().trim().min(1, 'Label is required').max(80),
    labelAr: z.string().trim().max(80).nullable().optional(),
    startTime: z.string().trim().regex(timeHHMMRegex, 'Use HH:MM format'),
    endTime: z.string().trim().regex(timeHHMMRegex, 'Use HH:MM format'),
    isBreak: z.boolean().default(false),
  })
  .refine((data) => data.endTime > data.startTime, {
    path: ['endTime'],
    message: 'End time must be after start time',
  });
export type CreatePeriodInput = z.infer<typeof createPeriodSchema>;

export const updatePeriodSchema = z
  .object({
    orderIndex: z.coerce.number().int().min(1).max(24).optional(),
    label: z.string().trim().min(1).max(80).optional(),
    labelAr: z.string().trim().max(80).nullable().optional(),
    startTime: z.string().trim().regex(timeHHMMRegex, 'Use HH:MM format').optional(),
    endTime: z.string().trim().regex(timeHHMMRegex, 'Use HH:MM format').optional(),
    isBreak: z.boolean().optional(),
  })
  .refine(
    (data) => {
      if (data.startTime && data.endTime) {
        return data.endTime > data.startTime;
      }
      return true;
    },
    {
      path: ['endTime'],
      message: 'End time must be after start time',
    },
  );
export type UpdatePeriodInput = z.infer<typeof updatePeriodSchema>;

// --- DTO Interfaces ---

export interface AuthUser {
  id: string;
  username: string;
  email: string;
  fullName: string;
  role: UserRole;
  preferredLang: SupportedLang;
  isActive: boolean;
  createdAt: string;
  forcePasswordChange?: boolean;
}

export interface AcademicYearDto {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  isCurrent: boolean;
  weekDays: WeekDay[];
  createdAt: string;
}

export interface GroupDto {
  id: string;
  name: string;
  gradeLevel: string;
  academicYearId: string | null;
  academicYear: string;
  studentCount: number;
  version?: number;
  deletedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GroupStudentDto {
  id: string;
  userId: string;
  groupId: string | null;
  groupName: string | null;
  studentCode: string;
  dateOfBirth: string | null;
  fullName: string;
  username: string;
  email: string;
  isActive: boolean;
}

export interface SubjectDto {
  id: string;
  name: string;
  nameAr: string | null;
  code: string;
  color: string;
  createdAt: string;
}

export interface TeacherSubjectSummary {
  id: string;
  name: string;
  nameAr: string | null;
  code: string;
  color: string;
}

export interface TeacherDto {
  id: string;
  userId: string;
  fullName: string;
  username: string;
  email: string;
  isActive: boolean;
  employeeCode: string;
  specialization: string | null;
  phone: string | null;
  subjects: TeacherSubjectSummary[];
  createdAt: string;
}

export interface RoomDto {
  id: string;
  name: string;
  building: string | null;
  capacity: number;
  createdAt: string;
}

export interface PeriodDto {
  id: string;
  orderIndex: number;
  label: string;
  labelAr: string | null;
  startTime: string;
  endTime: string;
  isBreak: boolean;
  createdAt: string;
}

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

export interface DbHealthResponse {
  ok: boolean;
  db: 'connected' | 'disconnected';
  detached?: boolean;
  latencyMs: number;
  reason?: string;
  timestamp: string;
}

export interface SetupStatusResponse {
  needsSetup: boolean;
}

// --- Phase 3: Timetable Schemas & DTOs ---

export const timetableQuerySchema = z.object({
  groupId: uuidSchema.optional(),
  teacherId: uuidSchema.optional(),
  roomId: uuidSchema.optional(),
  day: weekDaySchema.optional(),
  scopeOnly: z.enum(['true', 'false']).optional(),
});
export type TimetableQuery = z.infer<typeof timetableQuerySchema>;

export const createTimetableEntrySchema = z.object({
  groupId: uuidSchema,
  day: weekDaySchema,
  periodId: uuidSchema,
  subjectId: uuidSchema,
  teacherId: uuidSchema,
  roomId: uuidSchema,
});
export type CreateTimetableEntryInput = z.infer<typeof createTimetableEntrySchema>;

export const updateTimetableEntrySchema = createTimetableEntrySchema.partial();
export type UpdateTimetableEntryInput = z.infer<typeof updateTimetableEntrySchema>;

export type TimetableConflictType = 'group' | 'teacher' | 'room';

export interface TimetableConflictDetail {
  type: TimetableConflictType;
  entityName: string;
  day: WeekDay;
  periodId: string;
  periodLabel: string;
  existingSubject: string;
  existingGroup: string;
  existingTeacher: string;
  existingRoom: string;
}

export interface TimetableEntryDto {
  id: string;
  groupId: string;
  groupName: string;
  day: WeekDay;
  periodId: string;
  periodOrder: number;
  periodLabel: string;
  periodLabelAr: string | null;
  startTime: string;
  endTime: string;
  subjectId: string;
  subjectName: string;
  subjectNameAr: string | null;
  subjectCode: string;
  subjectColor: string;
  teacherId: string;
  teacherName: string;
  roomId: string;
  roomName: string;
  roomBuilding: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TimetableScopeGroupSummary {
  id: string;
  name: string;
  gradeLevel: string;
  academicYear: string;
  studentName?: string;
}

export interface TimetableResponseDto {
  items: TimetableEntryDto[];
  weekDays: WeekDay[];
  scopedGroups: TimetableScopeGroupSummary[];
  myTeacherId: string | null;
}

// --- Phase 4: Lessons & Attendance Schemas & DTOs ---

export const LESSON_FILE_TYPES = ['link', 'document', 'video', 'worksheet'] as const;
export type LessonFileType = (typeof LESSON_FILE_TYPES)[number];
export const lessonFileTypeSchema = z.enum(LESSON_FILE_TYPES);

export function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

const isoDateRegexPhase4 = /^\d{4}-\d{2}-\d{2}$/;

export function isValidIsoCalendarDate(value: string): boolean {
  if (!isoDateRegexPhase4.test(value)) {
    return false;
  }
  const [yearStr, monthStr, dayStr] = value.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  const utc = new Date(Date.UTC(year, month - 1, day));
  return (
    utc.getUTCFullYear() === year &&
    utc.getUTCMonth() === month - 1 &&
    utc.getUTCDate() === day
  );
}

export const isoCalendarDateSchema = z
  .string()
  .trim()
  .regex(isoDateRegexPhase4, 'Use YYYY-MM-DD format')
  .refine(isValidIsoCalendarDate, 'Invalid calendar date');

export const lessonFileInputSchema = z.object({
  title: z.string().trim().min(1, 'Attachment title is required').max(200),
  url: z
    .string()
    .trim()
    .min(1, 'URL is required')
    .max(2000)
    .refine(isSafeHttpUrl, 'Only http:// or https:// URLs are allowed'),
  fileType: lessonFileTypeSchema.default('link'),
});
export type LessonFileInput = z.infer<typeof lessonFileInputSchema>;

export const createLessonSchema = z.object({
  title: z.string().trim().min(2, 'Lesson title is required').max(200),
  lessonDate: isoCalendarDateSchema,
  subjectId: uuidSchema,
  groupId: uuidSchema,
  teacherId: uuidSchema.optional(),
  periodId: uuidSchema.nullable().optional(),
  objectives: z.string().trim().max(3000).nullable().optional(),
  notes: z.string().trim().max(5000).nullable().optional(),
  homework: z.string().trim().max(3000).nullable().optional(),
  status: lessonStatusSchema.default('planned'),
  files: z.array(lessonFileInputSchema).max(20).default([]),
});
export type CreateLessonInput = z.infer<typeof createLessonSchema>;

export const updateLessonSchema = createLessonSchema.partial();
export type UpdateLessonInput = z.infer<typeof updateLessonSchema>;

export const listLessonsQuerySchema = paginationQuerySchema.extend({
  groupId: uuidSchema.optional(),
  subjectId: uuidSchema.optional(),
  teacherId: uuidSchema.optional(),
  status: lessonStatusSchema.optional(),
  dateFrom: isoCalendarDateSchema.optional(),
  dateTo: isoCalendarDateSchema.optional(),
});
export type ListLessonsQuery = z.infer<typeof listLessonsQuerySchema>;

export const attendanceRecordInputSchema = z.object({
  studentId: uuidSchema,
  status: attendanceStatusSchema,
  remarks: z.string().trim().max(300).nullable().optional(),
});
export type AttendanceRecordInput = z.infer<typeof attendanceRecordInputSchema>;

export const batchAttendanceSchema = z.object({
  records: z.array(attendanceRecordInputSchema).min(1).max(500),
});
export type BatchAttendanceInput = z.infer<typeof batchAttendanceSchema>;

export const attendanceReportQuerySchema = z.object({
  groupId: uuidSchema.optional(),
  studentId: uuidSchema.optional(),
  dateFrom: isoCalendarDateSchema.optional(),
  dateTo: isoCalendarDateSchema.optional(),
});
export type AttendanceReportQuery = z.infer<typeof attendanceReportQuerySchema>;

export interface LessonFileDto {
  id: string;
  lessonId: string;
  title: string;
  url: string;
  fileType: LessonFileType;
  createdAt: string;
}

export interface LessonAttendanceSummary {
  totalStudents: number;
  recorded: number;
  present: number;
  absent: number;
  late: number;
  excused: number;
}

export interface LessonDto {
  id: string;
  title: string;
  lessonDate: string;
  subjectId: string;
  subjectName: string;
  subjectNameAr: string | null;
  subjectCode: string;
  subjectColor: string;
  groupId: string;
  groupName: string;
  teacherId: string;
  teacherName: string;
  periodId: string | null;
  periodLabel: string | null;
  periodLabelAr: string | null;
  startTime: string | null;
  endTime: string | null;
  objectives: string | null;
  notes: string | null;
  homework: string | null;
  status: LessonStatus;
  files: LessonFileDto[];
  attendanceSummary: LessonAttendanceSummary;
  createdAt: string;
  updatedAt: string;
}

export interface LessonsListResponseDto {
  items: LessonDto[];
  total: number;
  limit: number;
  offset: number;
  scopedGroups: TimetableScopeGroupSummary[];
  myTeacherId: string | null;
}

export interface LessonAttendanceStudentDto {
  studentId: string;
  studentCode: string;
  fullName: string;
  status: AttendanceStatus | null;
  remarks: string | null;
  recordedAt: string | null;
}

export interface LessonAttendanceResponseDto {
  lesson: {
    id: string;
    title: string;
    lessonDate: string;
    groupId: string;
    groupName: string;
    subjectName: string;
    subjectNameAr: string | null;
  };
  students: LessonAttendanceStudentDto[];
}

export interface AttendanceReportSummaryRowDto {
  studentId: string;
  studentCode: string;
  studentName: string;
  groupId: string | null;
  groupName: string | null;
  totalLessons: number;
  present: number;
  absent: number;
  late: number;
  excused: number;
  attendanceRate: number;
}

export interface AttendanceHistoryItemDto {
  id: string;
  lessonId: string;
  lessonTitle: string;
  lessonDate: string;
  subjectName: string;
  subjectNameAr: string | null;
  subjectColor: string;
  studentId: string;
  studentName: string;
  status: AttendanceStatus;
  remarks: string | null;
  recordedAt: string;
}

export interface AttendanceReportResponseDto {
  summary: AttendanceReportSummaryRowDto[];
  history: AttendanceHistoryItemDto[];
  scopedGroups: TimetableScopeGroupSummary[];
}

// --- Phase 5: Messaging, Announcements, Notifications, Dashboards & Jobs ---

export const MESSAGE_FOLDERS = ['inbox', 'sent'] as const;
export type MessageFolder = (typeof MESSAGE_FOLDERS)[number];

export const sendMessageSchema = z.object({
  recipientId: uuidSchema,
  subject: z.string().trim().min(1, 'Subject is required').max(200),
  body: z.string().trim().min(1, 'Message body is required').max(5000),
});
export type SendMessageInput = z.infer<typeof sendMessageSchema>;

export const MESSAGE_BROADCAST_AUDIENCES = ['all', 'student', 'teacher', 'parent'] as const;
export type MessageBroadcastAudience = (typeof MESSAGE_BROADCAST_AUDIENCES)[number];

export const sendBroadcastMessageSchema = z.object({
  audience: z.enum(MESSAGE_BROADCAST_AUDIENCES),
  subject: z.string().trim().min(1, 'Subject is required').max(200),
  body: z.string().trim().min(1, 'Message body is required').max(5000),
});
export type SendBroadcastMessageInput = z.infer<typeof sendBroadcastMessageSchema>;

export interface BroadcastMessageResponseDto {
  ok: true;
  audience: MessageBroadcastAudience;
  sentCount: number;
}

export const listMessagesQuerySchema = paginationQuerySchema.extend({
  folder: z.enum(MESSAGE_FOLDERS).default('inbox'),
});
export type ListMessagesQuery = z.infer<typeof listMessagesQuerySchema>;

export interface MessageRecipientDto {
  id: string;
  fullName: string;
  username: string;
  role: UserRole;
  email: string;
}

export interface MessageDto {
  id: string;
  senderId: string;
  senderName: string;
  senderRole: UserRole;
  recipientId: string;
  recipientName: string;
  recipientRole: UserRole;
  subject: string;
  body: string;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}

export interface MessagesListResponseDto {
  items: MessageDto[];
  total: number;
  unreadCount: number;
  limit: number;
  offset: number;
}

export const createAnnouncementSchema = z.object({
  title: z.string().trim().min(2, 'Announcement title is required').max(200),
  body: z.string().trim().min(2, 'Announcement body is required').max(5000),
  groupId: uuidSchema.nullable().optional(),
});
export type CreateAnnouncementInput = z.infer<typeof createAnnouncementSchema>;

export const listAnnouncementsQuerySchema = paginationQuerySchema.extend({
  groupId: uuidSchema.optional(),
});
export type ListAnnouncementsQuery = z.infer<typeof listAnnouncementsQuerySchema>;

export interface AnnouncementDto {
  id: string;
  authorId: string;
  authorName: string;
  authorRole: UserRole;
  groupId: string | null;
  groupName: string | null;
  title: string;
  body: string;
  createdAt: string;
}

export interface AnnouncementsListResponseDto {
  items: AnnouncementDto[];
  total: number;
  limit: number;
  offset: number;
  scopedGroups: TimetableScopeGroupSummary[];
}

export const listNotificationsQuerySchema = paginationQuerySchema.extend({
  unreadOnly: z.enum(['true', 'false']).optional(),
});
export type ListNotificationsQuery = z.infer<typeof listNotificationsQuerySchema>;

export interface NotificationDto {
  id: string;
  type: string;
  title: string;
  body: string;
  link: string | null;
  isRead: boolean;
  createdAt: string;
}

export interface NotificationsResponseDto {
  items: NotificationDto[];
  total: number;
  unreadCount: number;
}

export const JOB_STATUSES = ['pending', 'processing', 'completed', 'failed'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const bulkImportStudentRowSchema = z.object({
  fullName: z.string().trim().min(2, 'Full name is required').max(150),
  username: z
    .string()
    .trim()
    .min(3, 'Username must be at least 3 characters')
    .max(64)
    .regex(/^[a-zA-Z0-9_.-]+$/, 'Invalid username format'),
  email: z.string().trim().email('Valid email is required').max(255),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  studentCode: z.string().trim().min(2, 'Student code is required').max(64),
  groupId: uuidSchema.nullable().optional(),
  preferredLang: supportedLangSchema.default('en'),
  dateOfBirth: z.string().trim().max(20).nullable().optional(),
});
export type BulkImportStudentRow = z.infer<typeof bulkImportStudentRowSchema>;

export const bulkImportStudentsSchema = z.object({
  students: z.array(bulkImportStudentRowSchema).min(1).max(200),
});
export type BulkImportStudentsInput = z.infer<typeof bulkImportStudentsSchema>;

export interface BulkImportJobResult {
  createdCount: number;
  skippedCount: number;
  errors: string[];
}

export interface BackgroundJobDto {
  id: string;
  type: string;
  status: JobStatus;
  totalItems: number;
  processedItems: number;
  result: BulkImportJobResult | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DashboardTimetableItemDto {
  id: string;
  day: WeekDay;
  periodLabel: string;
  periodLabelAr: string | null;
  startTime: string;
  endTime: string;
  subjectName: string;
  subjectNameAr: string | null;
  subjectColor: string;
  groupName: string;
  teacherName: string;
  roomName: string;
}

export interface DashboardHomeworkItemDto {
  id: string;
  title: string;
  lessonDate: string;
  subjectName: string;
  subjectNameAr: string | null;
  subjectColor: string;
  groupName: string;
  homework: string;
}

export interface DashboardSummaryDto {
  role: UserRole;
  todayDay: WeekDay;
  stats: {
    groupsCount: number;
    teachersCount: number;
    studentsCount: number;
    lessonsCount: number;
    unreadMessages: number;
    unreadNotifications: number;
    attendanceRate: number | null;
  };
  todaySchedule: DashboardTimetableItemDto[];
  recentAnnouncements: AnnouncementDto[];
  upcomingHomework: DashboardHomeworkItemDto[];
  recentJobs: BackgroundJobDto[];
}

// --- Parent-Student Relationship Schemas & DTOs ---

export const linkParentStudentsSchema = z.object({
  studentIds: z
    .array(uuidSchema)
    .min(1, 'Select at least one student')
    .max(100, 'Cannot link more than 100 students at once'),
});
export type LinkParentStudentsInput = z.infer<typeof linkParentStudentsSchema>;

export interface ParentChildLinkDto {
  linkId: string;
  studentId: string;
  userId: string;
  studentCode: string;
  fullName: string;
  username: string;
  email: string;
  groupId: string | null;
  groupName: string | null;
  relationship: string;
  isActive: boolean;
  linkedAt: string;
}

export interface ParentChildrenResponseDto {
  parent: {
    id: string;
    fullName: string;
    username: string;
    email: string;
    isActive: boolean;
  };
  items: ParentChildLinkDto[];
}

export interface LinkParentStudentsResponseDto {
  ok: true;
  parentUserId: string;
  addedCount: number;
  alreadyLinkedCount: number;
  items: ParentChildLinkDto[];
}

export interface StudentParentLinkDto {
  linkId: string;
  parentUserId: string;
  fullName: string;
  username: string;
  email: string;
  relationship: string;
  isActive: boolean;
  linkedAt: string;
}

export interface StudentParentsResponseDto {
  student: {
    id: string;
    userId: string;
    studentCode: string;
    fullName: string;
    groupId: string | null;
    groupName: string | null;
  };
  items: StudentParentLinkDto[];
}

// --- Admin Account & User Settings Schemas & DTOs ---

export const NEW_ACCOUNT_STATUSES = ['active'] as const;
export type NewAccountStatus = (typeof NEW_ACCOUNT_STATUSES)[number];

export const EXCEL_FILE_FORMATS = ['.xlsx', '.xls'] as const;
export type ExcelFileFormat = (typeof EXCEL_FILE_FORMATS)[number];

export const EXCEL_DUPLICATE_POLICIES = ['skip', 'reject'] as const;
export type ExcelDuplicatePolicy = (typeof EXCEL_DUPLICATE_POLICIES)[number];

export const EXCEL_INVALID_ROW_POLICIES = ['block_all', 'import_valid'] as const;
export type ExcelInvalidRowPolicy = (typeof EXCEL_INVALID_ROW_POLICIES)[number];

export const DEFAULT_ASSIGNABLE_USER_ROLES = ['teacher', 'student', 'parent'] as const;
export type DefaultAssignableUserRole = (typeof DEFAULT_ASSIGNABLE_USER_ROLES)[number];
export const defaultAssignableUserRoleSchema = z.enum(DEFAULT_ASSIGNABLE_USER_ROLES);

export const roleCreationEnabledSchema = z.object({
  admin: z.boolean(),
  teacher: z.boolean(),
  student: z.boolean(),
  parent: z.boolean(),
});

export const updateAccountSettingsSchema = z.object({
  accountCreationEnabled: z.boolean(),
  roleCreationEnabled: roleCreationEnabledSchema,
  defaultNewAccountStatus: z.enum(NEW_ACCOUNT_STATUSES),
  defaultPreferredLang: supportedLangSchema,
  defaultUserRole: defaultAssignableUserRoleSchema,
  excelImportEnabled: z.boolean(),
  allowedExcelFormats: z
    .array(z.enum(EXCEL_FILE_FORMATS))
    .min(1, 'Select at least one Excel format')
    .max(2)
    .refine((formats) => new Set(formats).size === formats.length, {
      message: 'Duplicate Excel formats are not allowed',
    }),
  excelDuplicatePolicy: z.enum(EXCEL_DUPLICATE_POLICIES),
  excelInvalidRowPolicy: z.enum(EXCEL_INVALID_ROW_POLICIES),
});
export type UpdateAccountSettingsInput = z.infer<typeof updateAccountSettingsSchema>;

export interface AccountSettingsDto extends UpdateAccountSettingsInput {
  updatedAt: string;
  updatedBy: {
    id: string;
    fullName: string;
    username: string;
  } | null;
}

export interface AccountSettingsAuditLogDto {
  id: string;
  action: 'SETTINGS_INITIALIZED' | 'SETTINGS_UPDATED';
  actor: {
    id: string;
    fullName: string;
    username: string;
  } | null;
  changedKeys: string[];
  previousValues: Record<string, unknown>;
  newValues: Record<string, unknown>;
  createdAt: string;
}

export interface AccountSettingsResponseDto {
  settings: AccountSettingsDto;
  auditLogs: {
    items: AccountSettingsAuditLogDto[];
    total: number;
    limit: number;
    offset: number;
  };
}

// --- Personal Account Settings & Admin User Management Schemas & DTOs ---

export const changeOwnEmailSchema = z.object({
  email: z.string().trim().email('Valid email address is required').max(255),
});
export type ChangeOwnEmailInput = z.infer<typeof changeOwnEmailSchema>;

export const changeOwnPasswordSchema = z.object({
  currentPassword: z
    .string()
    .min(1, 'Current password is required')
    .max(128, 'Password is too long'),
  newPassword: z
    .string()
    .min(8, 'New password must be at least 8 characters')
    .max(128, 'New password is too long'),
});
export type ChangeOwnPasswordInput = z.infer<typeof changeOwnPasswordSchema>;

export const adminUpdateUserSchema = z.object({
  fullName: z.string().trim().min(2, 'Full name is required').max(150).optional(),
  email: z.string().trim().email('Valid email address is required').max(255).optional(),
  preferredLang: supportedLangSchema.optional(),
  isActive: z.boolean().optional(),
  employeeCode: z.string().trim().min(2, 'Employee code is required').max(64).optional(),
  specialization: z.string().trim().max(150).nullable().optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  studentCode: z.string().trim().min(2, 'Student code is required').max(64).optional(),
  dateOfBirth: isoCalendarDateSchema.nullable().optional(),
  groupId: uuidSchema.nullable().optional(),
});
export type AdminUpdateUserInput = z.infer<typeof adminUpdateUserSchema>;

export const adminResetUserPasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128).optional(),
  newPassword: z
    .string()
    .min(8, 'New password must be at least 8 characters')
    .max(128, 'New password is too long'),
});
export type AdminResetUserPasswordInput = z.infer<typeof adminResetUserPasswordSchema>;

export interface TeacherAccountProfileDto {
  teacherId: string;
  employeeCode: string;
  specialization: string | null;
  phone: string | null;
}

export interface StudentAccountProfileDto {
  studentId: string;
  studentCode: string;
  dateOfBirth: string | null;
  groupId: string | null;
  groupName: string | null;
}

export interface UserAccountDetailsDto extends AuthUser {
  teacherProfile: TeacherAccountProfileDto | null;
  studentProfile: StudentAccountProfileDto | null;
  emailVerificationSupported: boolean;
}

export interface AdminUserDto extends AuthUser {
  teacherProfile?: TeacherAccountProfileDto | null;
  studentProfile?: StudentAccountProfileDto | null;
}

// --- EduPage Modules Schemas & DTOs ---

export interface EduPageLivePeriodSlotDto {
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

export interface EduPageLiveBarResponseDto {
  academicYearName: string | null;
  academicYears: Array<{ id: string; name: string; isCurrent: boolean }>;
  todayDay: WeekDay;
  slots: EduPageLivePeriodSlotDto[];
  unpaidInvoicesCount: number;
  latestUnpaidInvoice: {
    id: string;
    invoiceNumber: string;
    title: string;
    titleAr: string | null;
    amountCents: number;
    currency: string;
  } | null;
  setupStatus: {
    groupsCount: number;
    subjectsCount: number;
    studentsCount: number;
    periodsCount: number;
    needsSetup: boolean;
  };
}

export const SUBSTITUTION_STATUSES = ['pending', 'confirmed', 'cancelled'] as const;
export type SubstitutionStatus = (typeof SUBSTITUTION_STATUSES)[number];

export const createSubstitutionSchema = z
  .object({
    substitutionDate: isoCalendarDateSchema,
    periodId: uuidSchema,
    groupId: uuidSchema,
    subjectId: uuidSchema,
    absentTeacherId: uuidSchema,
    substituteTeacherId: uuidSchema,
    roomId: uuidSchema.nullable().optional(),
    reason: z.string().trim().max(255).nullable().optional(),
    status: z.enum(SUBSTITUTION_STATUSES).default('confirmed'),
  })
  .refine((v) => v.absentTeacherId !== v.substituteTeacherId, {
    message: 'Substitute teacher must differ from absent teacher',
    path: ['substituteTeacherId'],
  });
export type CreateSubstitutionInput = z.infer<typeof createSubstitutionSchema>;

export const updateSubstitutionStatusSchema = z.object({
  status: z.enum(SUBSTITUTION_STATUSES),
});

export interface TeacherSubstitutionDto {
  id: string;
  substitutionDate: string;
  periodId: string;
  periodLabel: string;
  periodLabelAr: string | null;
  startTime: string;
  endTime: string;
  groupId: string;
  groupName: string;
  subjectId: string;
  subjectName: string;
  subjectNameAr: string | null;
  absentTeacherId: string;
  absentTeacherName: string;
  substituteTeacherId: string;
  substituteTeacherName: string;
  roomId: string | null;
  roomName: string | null;
  reason: string | null;
  status: SubstitutionStatus;
  createdAt: string;
}

export const upsertStudentGradeSchema = z.object({
  studentId: uuidSchema,
  subjectId: uuidSchema,
  term: z.string().trim().min(1).max(40).default('Term 1'),
  courseworkScore: z.coerce.number().int().min(0).max(20),
  midtermScore: z.coerce.number().int().min(0).max(30),
  oralLabScore: z.coerce.number().int().min(0).max(10),
  finalScore: z.coerce.number().int().min(0).max(40).default(0),
  remarks: z.string().trim().max(300).nullable().optional(),
});
export type UpsertStudentGradeInput = z.infer<typeof upsertStudentGradeSchema>;

export interface StudentGradeDto {
  id: string;
  studentId: string;
  studentName: string;
  studentCode: string;
  groupId?: string | null;
  groupName: string | null;
  gradeLevel?: string | null;
  subjectId: string;
  subjectName: string;
  subjectNameAr: string | null;
  term: string;
  courseworkScore: number;
  midtermScore: number;
  oralLabScore: number;
  finalScore: number;
  totalScore: number;
  remarks: string | null;
  updatedAt: string;
}

export const INVOICE_STATUSES = ['unpaid', 'paid', 'overdue', 'cancelled'] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export const createSchoolInvoiceSchema = z.object({
  invoiceNumber: z.string().trim().min(2).max(64),
  studentId: uuidSchema.nullable().optional(),
  title: z.string().trim().min(2).max(200),
  titleAr: z.string().trim().max(200).nullable().optional(),
  amountCents: z.coerce.number().int().min(0).max(100_000_000),
  currency: z.string().trim().min(2).max(8).default('AED'),
  dueDate: isoCalendarDateSchema,
});
export type CreateSchoolInvoiceInput = z.infer<typeof createSchoolInvoiceSchema>;

export const updateInvoiceStatusSchema = z.object({
  status: z.enum(INVOICE_STATUSES),
});

export interface SchoolInvoiceDto {
  id: string;
  invoiceNumber: string;
  studentId: string | null;
  studentName: string | null;
  title: string;
  titleAr: string | null;
  amountCents: number;
  currency: string;
  dueDate: string;
  status: InvoiceStatus;
  paidAt: string | null;
  createdAt: string;
}

export const createCanteenItemSchema = z.object({
  name: z.string().trim().min(2).max(160),
  nameAr: z.string().trim().max(160).nullable().optional(),
  description: z.string().trim().max(300).nullable().optional(),
  descriptionAr: z.string().trim().max(300).nullable().optional(),
  calories: z.coerce.number().int().min(0).max(5000).nullable().optional(),
  priceCents: z.coerce.number().int().min(0).max(1_000_000),
  currency: z.string().trim().min(2).max(8).default('AED'),
  isDailySpecial: z.boolean().default(false),
  isAvailable: z.boolean().default(true),
});
export type CreateCanteenItemInput = z.infer<typeof createCanteenItemSchema>;

export interface CanteenItemDto {
  id: string;
  name: string;
  nameAr: string | null;
  description: string | null;
  descriptionAr: string | null;
  calories: number | null;
  priceCents: number;
  currency: string;
  isDailySpecial: boolean;
  isAvailable: boolean;
  createdAt: string;
}

export const PICKUP_STATUSES = ['waiting', 'arrived', 'ready', 'picked_up'] as const;
export type PickupStatus = (typeof PICKUP_STATUSES)[number];

export const createStudentPickupSchema = z.object({
  studentId: uuidSchema,
  pickupDate: isoCalendarDateSchema,
  guardianName: z.string().trim().min(2).max(150),
  gateName: z.string().trim().min(2).max(100),
  status: z.enum(PICKUP_STATUSES).default('waiting'),
});
export type CreateStudentPickupInput = z.infer<typeof createStudentPickupSchema>;

export const updatePickupStatusSchema = z.object({
  status: z.enum(PICKUP_STATUSES),
});

export interface StudentPickupDto {
  id: string;
  studentId: string;
  studentName: string;
  studentCode: string;
  groupName: string | null;
  pickupDate: string;
  guardianName: string;
  gateName: string;
  status: PickupStatus;
  updatedAt: string;
}

export const APPLICATION_STATUSES = [
  'pending',
  'under_review',
  'approved',
  'rejected',
  'enrolled',
] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

export const APPLICATION_GENDERS = ['male', 'female'] as const;
export type ApplicationGender = (typeof APPLICATION_GENDERS)[number];

export const submitApplicationSchema = z.object({
  studentFullName: z.string().trim().min(2).max(150),
  dateOfBirth: z
    .union([isoCalendarDateSchema, z.literal(''), z.null()])
    .optional(),
  gender: z.union([z.enum(APPLICATION_GENDERS), z.literal(''), z.null()]).optional(),
  requestedGrade: z.string().trim().min(1).max(80),
  previousSchool: z.string().trim().max(160).optional().or(z.literal('')),
  guardianName: z.string().trim().min(2).max(150),
  guardianPhone: z.string().trim().min(6).max(40),
  guardianEmail: z.string().trim().email().max(255),
  address: z.string().trim().max(300).optional().or(z.literal('')),
  notes: z.string().trim().max(1000).optional().or(z.literal('')),
});
export type SubmitApplicationInput = z.infer<typeof submitApplicationSchema>;

export const applicationStatusLookupQuerySchema = z.object({
  code: z.string().trim().min(4).max(32),
  phone: z.string().trim().min(6).max(40),
});

export const listApplicationsQuerySchema = z.object({
  status: z.enum(APPLICATION_STATUSES).optional(),
  search: z.string().trim().max(100).optional(),
});

export const updateApplicationStatusSchema = z.object({
  status: z.enum(['pending', 'under_review', 'approved', 'rejected']),
  reviewNotes: z.string().trim().max(1000).optional().or(z.literal('')).nullable(),
});
export type UpdateApplicationStatusInput = z.infer<typeof updateApplicationStatusSchema>;

export const enrollApplicationSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3)
    .max(64)
    .regex(/^[a-zA-Z0-9._-]+$/),
  email: z.string().trim().email().max(255),
  password: z.string().min(6).max(128),
  studentCode: z.string().trim().min(2).max(40),
  groupId: uuidSchema.optional().or(z.literal('')).nullable(),
  preferredLang: z.enum(SUPPORTED_LANGS).default('ar'),
  reviewNotes: z.string().trim().max(1000).optional().or(z.literal('')).nullable(),
});
export type EnrollApplicationInput = z.infer<typeof enrollApplicationSchema>;

export interface StudentApplicationDto {
  id: string;
  referenceCode: string;
  studentFullName: string;
  dateOfBirth: string | null;
  gender: ApplicationGender | null;
  requestedGrade: string;
  previousSchool: string | null;
  guardianName: string;
  guardianPhone: string;
  guardianEmail: string;
  address: string | null;
  notes: string | null;
  status: ApplicationStatus;
  reviewNotes: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  enrolledStudentId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PublicApplicationStatusDto {
  referenceCode: string;
  studentFullName: string;
  requestedGrade: string;
  status: ApplicationStatus;
  reviewNotes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ApplicationsListResponseDto {
  items: StudentApplicationDto[];
  counts: Record<ApplicationStatus, number>;
}

export const studentAnalyticsQuerySchema = z.object({
  gradeLevel: z.string().trim().max(64).optional(),
  groupId: uuidSchema.optional(),
  term: z.string().trim().max(40).optional(),
});

export interface AnalyticsGroupOptionDto {
  id: string;
  name: string;
  gradeLevel: string;
  enrolledStudentsCount: number;
}

export interface StudentAnalyticsBucketSummaryDto {
  key: string;
  gradeLevel: string;
  groupId: string | null;
  groupName: string | null;
  label: string;
  enrolledStudentsCount: number;
  gradedStudentsCount: number;
  passedStudentsCount: number;
  recordsCount: number;
  averageScore: number;
  passRate: number;
}

export interface StudentAnalyticsStudentRowDto {
  studentId: string;
  studentName: string;
  studentCode: string;
  gradeLevel: string;
  groupId: string | null;
  groupName: string;
  recordsCount: number;
  averageScore: number;
  highestScore: number;
  lowestScore: number;
  passed: boolean;
}

export interface StudentAnalyticsKpisDto {
  enrolledStudentsCount: number;
  gradedStudentsCount: number;
  passedStudentsCount: number;
  recordsCount: number;
  averageScore: number;
  passRate: number;
  highestScore: number | null;
  lowestScore: number | null;
}

export interface StudentAnalyticsResponseDto {
  passThreshold: number;
  maxScore: number;
  appliedFilters: {
    gradeLevel: string | null;
    groupId: string | null;
    term: string | null;
  };
  availableStages: string[];
  availableGroups: AnalyticsGroupOptionDto[];
  availableTerms: string[];
  kpis: StudentAnalyticsKpisDto;
  stageSummaries: StudentAnalyticsBucketSummaryDto[];
  groupSummaries: StudentAnalyticsBucketSummaryDto[];
  studentDetails: StudentAnalyticsStudentRowDto[];
}





