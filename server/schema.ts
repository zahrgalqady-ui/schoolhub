import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgSchema,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { DEFAULT_WEEK_DAYS } from '../shared/schemas.ts';

export const schoolhubSchema = pgSchema('schoolhub');

export const roles = schoolhubSchema.table('roles', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: varchar('name', { length: 32 }).notNull().unique(),
  description: varchar('description', { length: 255 }),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
});

export const users = schoolhubSchema.table(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'restrict' }),
    username: varchar('username', { length: 64 }).notNull().unique(),
    email: varchar('email', { length: 255 }).notNull().unique(),
    passwordHash: text('password_hash').notNull(),
    fullName: varchar('full_name', { length: 150 }).notNull(),
    preferredLang: varchar('preferred_lang', { length: 5 }).default('en').notNull(),
    isActive: boolean('is_active').default(true).notNull(),
    forcePasswordChange: boolean('force_password_change').default(false).notNull(),
    permissionVersion: integer('permission_version').default(1).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    index('users_role_id_idx').on(table.roleId),
    index('users_is_active_idx').on(table.isActive),
  ],
);

export const sessions = schoolhubSchema.table(
  'sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: varchar('token_hash', { length: 128 }).notNull().unique(),
    ipAddress: varchar('ip_address', { length: 64 }),
    userAgent: varchar('user_agent', { length: 512 }),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    index('sessions_user_id_idx').on(table.userId),
    index('sessions_expires_at_idx').on(table.expiresAt),
  ],
);

export const academicYears = schoolhubSchema.table(
  'academic_years',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: varchar('name', { length: 100 }).notNull().unique(),
    startDate: varchar('start_date', { length: 20 }).notNull(),
    endDate: varchar('end_date', { length: 20 }).notNull(),
    isCurrent: boolean('is_current').default(false).notNull(),
    weekDays: jsonb('week_days').$type<string[]>().default([...DEFAULT_WEEK_DAYS]).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('academic_years_single_current_idx')
      .on(table.isCurrent)
      .where(sql`${table.isCurrent} = true`),
  ],
);

export const groups = schoolhubSchema.table(
  'groups',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: varchar('name', { length: 120 }).notNull(),
    gradeLevel: varchar('grade_level', { length: 64 }).notNull(),
    academicYearId: uuid('academic_year_id').references(() => academicYears.id, {
      onDelete: 'set null',
    }),
    academicYear: varchar('academic_year', { length: 32 }).notNull(),
    version: integer('version').default(1).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true, mode: 'date' }),
  },
  (table) => [
    index('groups_academic_year_id_idx').on(table.academicYearId),
    uniqueIndex('groups_name_year_unique_idx')
      .on(table.name, table.academicYear)
      .where(sql`${table.deletedAt} is null`),
    index('groups_active_idx')
      .on(table.gradeLevel, table.name)
      .where(sql`${table.deletedAt} is null`),
  ],
);

export const students = schoolhubSchema.table(
  'students',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: 'cascade' }),
    groupId: uuid('group_id').references(() => groups.id, { onDelete: 'set null' }),
    studentCode: varchar('student_code', { length: 64 }).notNull().unique(),
    dateOfBirth: varchar('date_of_birth', { length: 20 }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    index('students_user_id_idx').on(table.userId),
    index('students_group_id_idx').on(table.groupId),
  ],
);

export const parentStudents = schoolhubSchema.table(
  'parent_students',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    parentUserId: uuid('parent_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    studentId: uuid('student_id')
      .notNull()
      .references(() => students.id, { onDelete: 'cascade' }),
    relationship: varchar('relationship', { length: 64 }).default('parent').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('parent_students_unique_idx').on(table.parentUserId, table.studentId),
    index('parent_students_parent_user_id_idx').on(table.parentUserId),
    index('parent_students_student_id_idx').on(table.studentId),
  ],
);

export const teachers = schoolhubSchema.table(
  'teachers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: 'cascade' }),
    employeeCode: varchar('employee_code', { length: 64 }).notNull().unique(),
    specialization: varchar('specialization', { length: 150 }),
    phone: varchar('phone', { length: 40 }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [index('teachers_user_id_idx').on(table.userId)],
);

export const subjects = schoolhubSchema.table('subjects', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: varchar('name', { length: 120 }).notNull(),
  nameAr: varchar('name_ar', { length: 120 }),
  code: varchar('code', { length: 32 }).notNull().unique(),
  color: varchar('color', { length: 24 }).default('#2563EB').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
});

export const teacherSubjects = schoolhubSchema.table(
  'teacher_subjects',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    teacherId: uuid('teacher_id')
      .notNull()
      .references(() => teachers.id, { onDelete: 'cascade' }),
    subjectId: uuid('subject_id')
      .notNull()
      .references(() => subjects.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('teacher_subjects_unique_idx').on(table.teacherId, table.subjectId),
    index('teacher_subjects_teacher_id_idx').on(table.teacherId),
    index('teacher_subjects_subject_id_idx').on(table.subjectId),
  ],
);

export const rooms = schoolhubSchema.table('rooms', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: varchar('name', { length: 100 }).notNull().unique(),
  building: varchar('building', { length: 100 }),
  capacity: integer('capacity').default(30).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
});

export const periods = schoolhubSchema.table('periods', {
  id: uuid('id').defaultRandom().primaryKey(),
  orderIndex: integer('order_index').notNull().unique(),
  label: varchar('label', { length: 80 }).notNull(),
  labelAr: varchar('label_ar', { length: 80 }),
  startTime: varchar('start_time', { length: 10 }).notNull(),
  endTime: varchar('end_time', { length: 10 }).notNull(),
  isBreak: boolean('is_break').default(false).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
});

export const timetableEntries = schoolhubSchema.table(
  'timetable_entries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    groupId: uuid('group_id')
      .notNull()
      .references(() => groups.id, { onDelete: 'cascade' }),
    day: varchar('day', { length: 10 }).notNull(),
    periodId: uuid('period_id')
      .notNull()
      .references(() => periods.id, { onDelete: 'cascade' }),
    subjectId: uuid('subject_id')
      .notNull()
      .references(() => subjects.id, { onDelete: 'restrict' }),
    teacherId: uuid('teacher_id')
      .notNull()
      .references(() => teachers.id, { onDelete: 'restrict' }),
    roomId: uuid('room_id')
      .notNull()
      .references(() => rooms.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('timetable_group_slot_unique_idx').on(table.groupId, table.day, table.periodId),
    uniqueIndex('timetable_teacher_slot_unique_idx').on(table.teacherId, table.day, table.periodId),
    uniqueIndex('timetable_room_slot_unique_idx').on(table.roomId, table.day, table.periodId),
    index('timetable_group_id_idx').on(table.groupId),
    index('timetable_teacher_id_idx').on(table.teacherId),
    index('timetable_room_id_idx').on(table.roomId),
    index('timetable_period_id_idx').on(table.periodId),
    index('timetable_subject_id_idx').on(table.subjectId),
  ],
);

export const lessons = schoolhubSchema.table(
  'lessons',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    title: varchar('title', { length: 200 }).notNull(),
    lessonDate: varchar('lesson_date', { length: 20 }).notNull(),
    subjectId: uuid('subject_id')
      .notNull()
      .references(() => subjects.id, { onDelete: 'restrict' }),
    groupId: uuid('group_id')
      .notNull()
      .references(() => groups.id, { onDelete: 'cascade' }),
    teacherId: uuid('teacher_id')
      .notNull()
      .references(() => teachers.id, { onDelete: 'restrict' }),
    periodId: uuid('period_id').references(() => periods.id, { onDelete: 'set null' }),
    objectives: text('objectives'),
    notes: text('notes'),
    homework: text('homework'),
    status: varchar('status', { length: 20 }).default('planned').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    index('lessons_group_id_idx').on(table.groupId),
    index('lessons_teacher_id_idx').on(table.teacherId),
    index('lessons_subject_id_idx').on(table.subjectId),
    index('lessons_period_id_idx').on(table.periodId),
    index('lessons_date_idx').on(table.lessonDate),
  ],
);

export const lessonFiles = schoolhubSchema.table(
  'lesson_files',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    lessonId: uuid('lesson_id')
      .notNull()
      .references(() => lessons.id, { onDelete: 'cascade' }),
    title: varchar('title', { length: 200 }).notNull(),
    url: text('url').notNull(),
    fileType: varchar('file_type', { length: 40 }).default('link').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [index('lesson_files_lesson_id_idx').on(table.lessonId)],
);

export const attendance = schoolhubSchema.table(
  'attendance',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    lessonId: uuid('lesson_id')
      .notNull()
      .references(() => lessons.id, { onDelete: 'cascade' }),
    studentId: uuid('student_id')
      .notNull()
      .references(() => students.id, { onDelete: 'cascade' }),
    status: varchar('status', { length: 20 }).default('present').notNull(),
    remarks: varchar('remarks', { length: 300 }),
    recordedBy: uuid('recorded_by').references(() => users.id, { onDelete: 'set null' }),
    recordedAt: timestamp('recorded_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('attendance_lesson_student_unique_idx').on(table.lessonId, table.studentId),
    index('attendance_lesson_id_idx').on(table.lessonId),
    index('attendance_student_id_idx').on(table.studentId),
    index('attendance_recorded_by_idx').on(table.recordedBy),
  ],
);

export const messages = schoolhubSchema.table(
  'messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    senderId: uuid('sender_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    recipientId: uuid('recipient_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    subject: varchar('subject', { length: 200 }).notNull(),
    body: text('body').notNull(),
    isRead: boolean('is_read').default(false).notNull(),
    readAt: timestamp('read_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    index('messages_sender_id_idx').on(table.senderId),
    index('messages_recipient_id_idx').on(table.recipientId),
    index('messages_is_read_idx').on(table.isRead),
  ],
);

export const announcements = schoolhubSchema.table(
  'announcements',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    authorId: uuid('author_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    groupId: uuid('group_id').references(() => groups.id, { onDelete: 'cascade' }),
    title: varchar('title', { length: 200 }).notNull(),
    body: text('body').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    index('announcements_author_id_idx').on(table.authorId),
    index('announcements_group_id_idx').on(table.groupId),
  ],
);

export const notifications = schoolhubSchema.table(
  'notifications',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: varchar('type', { length: 40 }).notNull(),
    title: varchar('title', { length: 200 }).notNull(),
    body: text('body').notNull(),
    link: varchar('link', { length: 300 }),
    isRead: boolean('is_read').default(false).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    index('notifications_user_id_idx').on(table.userId),
    index('notifications_is_read_idx').on(table.isRead),
  ],
);

export const backgroundJobs = schoolhubSchema.table(
  'background_jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    type: varchar('type', { length: 64 }).notNull(),
    status: varchar('status', { length: 32 }).default('pending').notNull(),
    totalItems: integer('total_items').default(0).notNull(),
    processedItems: integer('processed_items').default(0).notNull(),
    result: jsonb('result'),
    error: text('error'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    index('background_jobs_created_by_idx').on(table.createdBy),
    index('background_jobs_status_idx').on(table.status),
  ],
);

export const syncOperations = schoolhubSchema.table(
  'sync_operations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    operationId: varchar('operation_id', { length: 128 }).notNull(),
    entityType: varchar('entity_type', { length: 64 }).notNull(),
    entityId: uuid('entity_id'),
    operationType: varchar('operation_type', { length: 64 }).notNull(),
    payloadHash: varchar('payload_hash', { length: 64 }).notNull(),
    status: varchar('status', { length: 24 }).default('processing').notNull(),
    httpStatus: integer('http_status').default(200).notNull(),
    responseBody: jsonb('response_body').$type<Record<string, unknown>>().default({}).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }),
    compactedAt: timestamp('compacted_at', { withTimezone: true, mode: 'date' }),
  },
  (table) => [
    uniqueIndex('sync_operations_user_operation_unique').on(table.userId, table.operationId),
    index('sync_operations_user_id_idx').on(table.userId),
    index('sync_operations_entity_idx').on(table.entityType, table.entityId),
    index('sync_operations_created_at_idx').on(table.createdAt),
    index('sync_operations_expires_at_idx')
      .on(table.expiresAt)
      .where(sql`${table.expiresAt} is not null and ${table.status} in ('completed', 'failed')`),
    index('sync_operations_processing_updated_idx')
      .on(table.updatedAt)
      .where(sql`${table.status} = 'processing'`),
  ],
);

export const syncPublishState = schoolhubSchema.table('sync_publish_state', {
  streamKey: varchar('stream_key', { length: 64 }).primaryKey(),
  lastSeq: bigint('last_seq', { mode: 'bigint' }).default(sql`0`).notNull(),
  minRetainedSeq: bigint('min_retained_seq', { mode: 'bigint' }).default(sql`0`).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
});

export const syncEventRegistry = schoolhubSchema.table(
  'sync_event_registry',
  {
    eventType: varchar('event_type', { length: 64 }).primaryKey(),
    isStateChanging: boolean('is_state_changing').notNull(),
    allowIgnorable: boolean('allow_ignorable').default(false).notNull(),
    description: varchar('description', { length: 255 }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [index('sync_event_registry_allow_ignorable_idx').on(table.allowIgnorable)],
);

export const syncChangeLog = schoolhubSchema.table(
  'sync_change_log',
  {
    eventId: uuid('event_id').defaultRandom().primaryKey(),
    publishSeq: bigint('publish_seq', { mode: 'bigint' }).notNull().unique(),
    entityType: varchar('entity_type', { length: 64 }).notNull(),
    entityId: uuid('entity_id').notNull(),
    eventType: varchar('event_type', { length: 32 }).notNull(),
    envelopeVersion: integer('envelope_version').default(1).notNull(),
    eventSchemaVersion: integer('event_schema_version').default(1).notNull(),
    ignorable: boolean('ignorable').default(false).notNull(),
    entityVersion: integer('entity_version').notNull(),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    correlationId: varchar('correlation_id', { length: 128 }),
    occurredAt: timestamp('occurred_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
  },
  (table) => [
    index('sync_change_log_publish_seq_idx').on(table.publishSeq),
    index('sync_change_log_entity_seq_idx').on(table.entityType, table.entityId, table.publishSeq),
    index('sync_change_log_occurred_at_idx').on(table.occurredAt),
  ],
);

export const groupLifecycleAuditLogs = schoolhubSchema.table(
  'group_lifecycle_audit_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    groupId: uuid('group_id')
      .notNull()
      .references(() => groups.id, { onDelete: 'restrict' }),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    action: varchar('action', { length: 32 }).notNull(),
    source: varchar('source', { length: 32 }).default('direct_sql').notNull(),
    previousVersion: integer('previous_version').notNull(),
    newVersion: integer('new_version').notNull(),
    correlationId: varchar('correlation_id', { length: 128 }),
    occurredAt: timestamp('occurred_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().default({}).notNull(),
  },
  (table) => [
    index('group_lifecycle_audit_logs_group_idx').on(table.groupId, table.occurredAt),
    index('group_lifecycle_audit_logs_occurred_at_idx').on(table.occurredAt),
  ],
);

export const permissions = schoolhubSchema.table(
  'permissions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: varchar('code', { length: 64 }).notNull().unique(),
    name: varchar('name', { length: 120 }).notNull(),
    description: varchar('description', { length: 255 }),
    category: varchar('category', { length: 64 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    index('permissions_code_idx').on(table.code),
    index('permissions_category_idx').on(table.category),
  ],
);

export const rolePermissions = schoolhubSchema.table(
  'role_permissions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
    permissionId: uuid('permission_id')
      .notNull()
      .references(() => permissions.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('role_permissions_unique_idx').on(table.roleId, table.permissionId),
    index('role_permissions_role_id_idx').on(table.roleId),
    index('role_permissions_permission_id_idx').on(table.permissionId),
  ],
);

export const userPermissionOverrides = schoolhubSchema.table(
  'user_permission_overrides',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    permissionId: uuid('permission_id')
      .notNull()
      .references(() => permissions.id, { onDelete: 'cascade' }),
    isAllowed: boolean('is_allowed').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('user_permission_overrides_unique_idx').on(table.userId, table.permissionId),
    index('user_permission_overrides_user_id_idx').on(table.userId),
    index('user_permission_overrides_permission_id_idx').on(table.permissionId),
  ],
);

export const userPermissionScopes = schoolhubSchema.table(
  'user_permission_scopes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    permissionId: uuid('permission_id')
      .references(() => permissions.id, { onDelete: 'cascade' }),
    scopeType: varchar('scope_type', { length: 32 }).notNull(),
    scopeId: uuid('scope_id'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    index('user_permission_scopes_user_id_idx').on(table.userId),
    index('user_permission_scopes_permission_id_idx').on(table.permissionId),
  ],
);

export const permissionAuditLogs = schoolhubSchema.table(
  'permission_audit_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    actorId: uuid('actor_id').references(() => users.id, { onDelete: 'set null' }),
    targetUserId: uuid('target_user_id').references(() => users.id, { onDelete: 'set null' }),
    roleId: uuid('role_id').references(() => roles.id, { onDelete: 'set null' }),
    permissionId: uuid('permission_id').references(() => permissions.id, { onDelete: 'set null' }),
    action: varchar('action', { length: 64 }).notNull(),
    targetType: varchar('target_type', { length: 64 }),
    details: jsonb('details').$type<Record<string, unknown>>().default({}).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    index('permission_audit_logs_actor_id_idx').on(table.actorId),
    index('permission_audit_logs_target_user_id_idx').on(table.targetUserId),
    index('permission_audit_logs_created_at_idx').on(table.createdAt),
  ],
);

export const accountSettings = schoolhubSchema.table(
  'account_settings',
  {
    singletonKey: varchar('singleton_key', { length: 32 }).default('default').primaryKey(),
    accountCreationEnabled: boolean('account_creation_enabled').default(true).notNull(),
    allowAdminCreation: boolean('allow_admin_creation').default(true).notNull(),
    allowTeacherCreation: boolean('allow_teacher_creation').default(true).notNull(),
    allowStudentCreation: boolean('allow_student_creation').default(true).notNull(),
    allowParentCreation: boolean('allow_parent_creation').default(true).notNull(),
    defaultNewAccountStatus: varchar('default_new_account_status', { length: 16 })
      .default('active')
      .notNull(),
    defaultPreferredLang: varchar('default_preferred_lang', { length: 5 }).default('en').notNull(),
    defaultUserRole: varchar('default_user_role', { length: 32 }).default('teacher').notNull(),
    excelImportEnabled: boolean('excel_import_enabled').default(true).notNull(),
    allowedExcelFormats: jsonb('allowed_excel_formats')
      .$type<string[]>()
      .default(['.xlsx', '.xls'])
      .notNull(),
    excelDuplicatePolicy: varchar('excel_duplicate_policy', { length: 16 })
      .default('skip')
      .notNull(),
    excelInvalidRowPolicy: varchar('excel_invalid_row_policy', { length: 24 })
      .default('import_valid')
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  },
  (table) => [index('account_settings_updated_by_idx').on(table.updatedBy)],
);

export const accountSettingsAuditLogs = schoolhubSchema.table(
  'account_settings_audit_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    action: varchar('action', { length: 32 }).default('SETTINGS_UPDATED').notNull(),
    changedKeys: jsonb('changed_keys').$type<string[]>().default([]).notNull(),
    previousValues: jsonb('previous_values')
      .$type<Record<string, unknown>>()
      .default({})
      .notNull(),
    newValues: jsonb('new_values').$type<Record<string, unknown>>().default({}).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    index('account_settings_audit_logs_actor_idx').on(table.actorUserId, table.createdAt),
    index('account_settings_audit_logs_created_at_idx').on(table.createdAt),
  ],
);

export const teacherSubstitutions = schoolhubSchema.table(
  'teacher_substitutions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    substitutionDate: varchar('substitution_date', { length: 20 }).notNull(),
    periodId: uuid('period_id')
      .notNull()
      .references(() => periods.id, { onDelete: 'cascade' }),
    groupId: uuid('group_id')
      .notNull()
      .references(() => groups.id, { onDelete: 'cascade' }),
    subjectId: uuid('subject_id')
      .notNull()
      .references(() => subjects.id, { onDelete: 'restrict' }),
    absentTeacherId: uuid('absent_teacher_id')
      .notNull()
      .references(() => teachers.id, { onDelete: 'restrict' }),
    substituteTeacherId: uuid('substitute_teacher_id')
      .notNull()
      .references(() => teachers.id, { onDelete: 'restrict' }),
    roomId: uuid('room_id').references(() => rooms.id, { onDelete: 'set null' }),
    reason: varchar('reason', { length: 255 }),
    status: varchar('status', { length: 24 }).default('confirmed').notNull(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    index('teacher_substitutions_date_idx').on(table.substitutionDate),
    index('teacher_substitutions_group_idx').on(table.groupId),
    index('teacher_substitutions_absent_idx').on(table.absentTeacherId),
    index('teacher_substitutions_sub_idx').on(table.substituteTeacherId),
  ],
);

export const studentGrades = schoolhubSchema.table(
  'student_grades',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    studentId: uuid('student_id')
      .notNull()
      .references(() => students.id, { onDelete: 'cascade' }),
    subjectId: uuid('subject_id')
      .notNull()
      .references(() => subjects.id, { onDelete: 'restrict' }),
    academicYearId: uuid('academic_year_id').references(() => academicYears.id, {
      onDelete: 'set null',
    }),
    term: varchar('term', { length: 40 }).default('Term 1').notNull(),
    courseworkScore: integer('coursework_score').default(0).notNull(),
    midtermScore: integer('midterm_score').default(0).notNull(),
    oralLabScore: integer('oral_lab_score').default(0).notNull(),
    finalScore: integer('final_score').default(0).notNull(),
    remarks: varchar('remarks', { length: 300 }),
    gradedBy: uuid('graded_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('student_grades_unique_idx').on(table.studentId, table.subjectId, table.term),
    index('student_grades_student_idx').on(table.studentId),
    index('student_grades_subject_idx').on(table.subjectId),
  ],
);

export const schoolInvoices = schoolhubSchema.table(
  'school_invoices',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    invoiceNumber: varchar('invoice_number', { length: 64 }).notNull().unique(),
    studentId: uuid('student_id').references(() => students.id, { onDelete: 'set null' }),
    title: varchar('title', { length: 200 }).notNull(),
    titleAr: varchar('title_ar', { length: 200 }),
    amountCents: integer('amount_cents').notNull(),
    currency: varchar('currency', { length: 8 }).default('AED').notNull(),
    dueDate: varchar('due_date', { length: 20 }).notNull(),
    status: varchar('status', { length: 24 }).default('unpaid').notNull(),
    paidAt: timestamp('paid_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    index('school_invoices_student_idx').on(table.studentId),
    index('school_invoices_status_idx').on(table.status),
  ],
);

export const canteenItems = schoolhubSchema.table(
  'canteen_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: varchar('name', { length: 160 }).notNull(),
    nameAr: varchar('name_ar', { length: 160 }),
    description: varchar('description', { length: 300 }),
    descriptionAr: varchar('description_ar', { length: 300 }),
    calories: integer('calories'),
    priceCents: integer('price_cents').notNull(),
    currency: varchar('currency', { length: 8 }).default('AED').notNull(),
    isDailySpecial: boolean('is_daily_special').default(false).notNull(),
    isAvailable: boolean('is_available').default(true).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [index('canteen_items_available_idx').on(table.isAvailable)],
);

export const studentPickups = schoolhubSchema.table(
  'student_pickups',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    studentId: uuid('student_id')
      .notNull()
      .references(() => students.id, { onDelete: 'cascade' }),
    pickupDate: varchar('pickup_date', { length: 20 }).notNull(),
    guardianName: varchar('guardian_name', { length: 150 }).notNull(),
    gateName: varchar('gate_name', { length: 100 }).notNull(),
    status: varchar('status', { length: 24 }).default('waiting').notNull(),
    updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    index('student_pickups_date_idx').on(table.pickupDate),
    index('student_pickups_student_idx').on(table.studentId),
  ],
);

export const studentApplications = schoolhubSchema.table(
  'student_applications',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    referenceCode: varchar('reference_code', { length: 32 }).notNull().unique(),
    studentFullName: varchar('student_full_name', { length: 150 }).notNull(),
    dateOfBirth: varchar('date_of_birth', { length: 20 }),
    gender: varchar('gender', { length: 16 }),
    requestedGrade: varchar('requested_grade', { length: 80 }).notNull(),
    previousSchool: varchar('previous_school', { length: 160 }),
    guardianName: varchar('guardian_name', { length: 150 }).notNull(),
    guardianPhone: varchar('guardian_phone', { length: 40 }).notNull(),
    guardianEmail: varchar('guardian_email', { length: 255 }).notNull(),
    address: varchar('address', { length: 300 }),
    notes: varchar('notes', { length: 1000 }),
    status: varchar('status', { length: 24 }).default('pending').notNull(),
    reviewNotes: varchar('review_notes', { length: 1000 }),
    reviewedBy: uuid('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true, mode: 'date' }),
    enrolledStudentId: uuid('enrolled_student_id').references(() => students.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    index('student_applications_status_idx').on(table.status),
    index('student_applications_created_at_idx').on(table.createdAt),
    index('student_applications_guardian_phone_idx').on(table.guardianPhone),
  ],
);


