import { and, asc, count, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { Router } from 'express';
import {
  type AnnouncementDto,
  type BackgroundJobDto,
  type BulkImportJobResult,
  type DashboardHomeworkItemDto,
  type DashboardSummaryDto,
  type DashboardTimetableItemDto,
  type JobStatus,
  type UserRole,
  type WeekDay,
} from '../../shared/schemas.ts';
import { getDb } from '../db.ts';
import { requireAuth } from '../middleware/auth.ts';
import {
  announcements,
  attendance,
  backgroundJobs,
  groups,
  lessons,
  parentStudents,
  periods,
  roles,
  rooms,
  students,
  subjects,
  teachers,
  timetableEntries,
  users,
} from '../schema.ts';

export const dashboardRouter = Router();

dashboardRouter.use(requireAuth);

const JS_DAY_TO_WEEK_DAY: readonly WeekDay[] = [
  'sun',
  'mon',
  'tue',
  'wed',
  'thu',
  'fri',
  'sat',
];

dashboardRouter.get('/', async (req, res, next) => {
  try {
    const db = getDb();
    const authUser = req.authUser!;
    const todayDay: WeekDay = JS_DAY_TO_WEEK_DAY[new Date().getDay()] ?? 'mon';

    let studentProfile: { id: string; groupId: string | null } | null = null;
    let parentStudentIds: string[] = [];
    let parentGroupIds: string[] = [];

    if (authUser.role === 'student') {
      const [sRow] = await db
        .select({ id: students.id, groupId: students.groupId })
        .from(students)
        .where(eq(students.userId, authUser.id))
        .limit(1);
      studentProfile = sRow ?? null;
    } else if (authUser.role === 'parent') {
      const cRows = await db
        .select({ studentId: students.id, groupId: students.groupId })
        .from(parentStudents)
        .innerJoin(students, eq(parentStudents.studentId, students.id))
        .where(eq(parentStudents.parentUserId, authUser.id));
      parentStudentIds = cRows.map((c) => c.studentId);
      parentGroupIds = Array.from(
        new Set(cRows.map((c) => c.groupId).filter((gid): gid is string => Boolean(gid))),
      );
    }

    const isTeacher = authUser.role === 'teacher';

    // Build scope filters for lessons / timetable / announcements / attendance
    const timetableScope = (() => {
      if (authUser.role === 'admin') return undefined;
      if (isTeacher) return eq(teachers.userId, authUser.id);
      if (authUser.role === 'student') {
        return studentProfile?.groupId
          ? eq(timetableEntries.groupId, studentProfile.groupId)
          : sql`false`;
      }
      return parentGroupIds.length > 0
        ? inArray(timetableEntries.groupId, parentGroupIds)
        : sql`false`;
    })();

    const lessonScope = (() => {
      if (authUser.role === 'admin') return undefined;
      if (isTeacher) return eq(teachers.userId, authUser.id);
      if (authUser.role === 'student') {
        return studentProfile?.groupId ? eq(lessons.groupId, studentProfile.groupId) : sql`false`;
      }
      return parentGroupIds.length > 0 ? inArray(lessons.groupId, parentGroupIds) : sql`false`;
    })();

    const announcementScope = (() => {
      if (authUser.role === 'admin' || isTeacher) return undefined;
      if (authUser.role === 'student') {
        return studentProfile?.groupId
          ? or(isNull(announcements.groupId), eq(announcements.groupId, studentProfile.groupId))
          : isNull(announcements.groupId);
      }
      return parentGroupIds.length > 0
        ? or(isNull(announcements.groupId), inArray(announcements.groupId, parentGroupIds))
        : isNull(announcements.groupId);
    })();

    const attendanceScope = (() => {
      if (authUser.role === 'admin') return undefined;
      if (isTeacher) return eq(teachers.userId, authUser.id);
      if (authUser.role === 'student') {
        return studentProfile ? eq(attendance.studentId, studentProfile.id) : sql`false`;
      }
      return parentStudentIds.length > 0
        ? inArray(attendance.studentId, parentStudentIds)
        : sql`false`;
    })();

    const lessonsCountSubquery = (
      isTeacher
        ? db
            .select({ c: count() })
            .from(lessons)
            .innerJoin(teachers, eq(lessons.teacherId, teachers.id))
            .where(lessonScope)
        : db.select({ c: count() }).from(lessons).where(lessonScope)
    );

    const attendanceStatsSubquery = (
      isTeacher
        ? db
            .select({
              stats: sql<{ total: number; attended: number }>`json_build_object(
                'total', count(*)::int,
                'attended', count(*) filter (where ${attendance.status} in ('present', 'late'))::int
              )`,
            })
            .from(attendance)
            .innerJoin(lessons, eq(attendance.lessonId, lessons.id))
            .innerJoin(teachers, eq(lessons.teacherId, teachers.id))
            .where(attendanceScope)
        : db
            .select({
              stats: sql<{ total: number; attended: number }>`json_build_object(
                'total', count(*)::int,
                'attended', count(*) filter (where ${attendance.status} in ('present', 'late'))::int
              )`,
            })
            .from(attendance)
            .innerJoin(lessons, eq(attendance.lessonId, lessons.id))
            .where(attendanceScope)
    );

    const homeworkBaseQuery = db
      .select({
        id: lessons.id,
        title: lessons.title,
        lessonDate: lessons.lessonDate,
        subjectName: subjects.name,
        subjectNameAr: subjects.nameAr,
        subjectColor: subjects.color,
        groupName: groups.name,
        homework: lessons.homework,
      })
      .from(lessons)
      .innerJoin(subjects, eq(lessons.subjectId, subjects.id))
      .innerJoin(groups, eq(lessons.groupId, groups.id));

    const [
      statsRows,
      todayScheduleRows,
      recentAnnouncementRows,
      homeworkRows,
      jobRows,
    ] = await Promise.all([
      db.execute<{
        groups_count: number;
        teachers_count: number;
        students_count: number;
        lessons_count: number;
        unread_messages: number;
        unread_notifications: number;
        attendance_stats: { total: number; attended: number } | null;
      }>(sql`
        SELECT
          (SELECT count(*)::int FROM schoolhub.groups) AS groups_count,
          (SELECT count(*)::int FROM schoolhub.teachers) AS teachers_count,
          (SELECT count(*)::int FROM schoolhub.students) AS students_count,
          (${lessonsCountSubquery})::int AS lessons_count,
          (SELECT count(*)::int FROM schoolhub.messages WHERE recipient_id = ${authUser.id} AND is_read = false) AS unread_messages,
          (SELECT count(*)::int FROM schoolhub.notifications WHERE user_id = ${authUser.id} AND is_read = false) AS unread_notifications,
          (${attendanceStatsSubquery}) AS attendance_stats
      `),
      db
        .select({
          id: timetableEntries.id,
          day: timetableEntries.day,
          periodLabel: periods.label,
          periodLabelAr: periods.labelAr,
          startTime: periods.startTime,
          endTime: periods.endTime,
          subjectName: subjects.name,
          subjectNameAr: subjects.nameAr,
          subjectColor: subjects.color,
          groupName: groups.name,
          teacherName: users.fullName,
          roomName: rooms.name,
        })
        .from(timetableEntries)
        .innerJoin(periods, eq(timetableEntries.periodId, periods.id))
        .innerJoin(subjects, eq(timetableEntries.subjectId, subjects.id))
        .innerJoin(groups, eq(timetableEntries.groupId, groups.id))
        .innerJoin(teachers, eq(timetableEntries.teacherId, teachers.id))
        .innerJoin(users, eq(teachers.userId, users.id))
        .innerJoin(rooms, eq(timetableEntries.roomId, rooms.id))
        .where(and(eq(timetableEntries.day, todayDay), timetableScope))
        .orderBy(asc(periods.orderIndex), asc(groups.name))
        .limit(12),
      db
        .select({
          id: announcements.id,
          authorId: announcements.authorId,
          authorName: users.fullName,
          authorRole: roles.name,
          groupId: announcements.groupId,
          groupName: groups.name,
          title: announcements.title,
          body: announcements.body,
          createdAt: announcements.createdAt,
        })
        .from(announcements)
        .innerJoin(users, eq(announcements.authorId, users.id))
        .innerJoin(roles, eq(users.roleId, roles.id))
        .leftJoin(groups, eq(announcements.groupId, groups.id))
        .where(announcementScope)
        .orderBy(desc(announcements.createdAt))
        .limit(5),
      (isTeacher
        ? homeworkBaseQuery.innerJoin(teachers, eq(lessons.teacherId, teachers.id))
        : homeworkBaseQuery
      )
        .where(
          and(
            lessonScope,
            isNotNull(lessons.homework),
            ne(lessons.homework, ''),
            ne(lessons.status, 'cancelled'),
          ),
        )
        .orderBy(desc(lessons.lessonDate), desc(lessons.createdAt))
        .limit(5),
      authUser.role === 'admin'
        ? db.select().from(backgroundJobs).orderBy(desc(backgroundJobs.createdAt)).limit(5)
        : Promise.resolve([]),
    ]);

    const scalarRow = statsRows[0];
    const groupsCount = Number(scalarRow?.groups_count ?? 0);
    const teachersCount = Number(scalarRow?.teachers_count ?? 0);
    const studentsCount = Number(scalarRow?.students_count ?? 0);
    const lessonsCount = Number(scalarRow?.lessons_count ?? 0);
    const unreadMessages = Number(scalarRow?.unread_messages ?? 0);
    const unreadNotifications = Number(scalarRow?.unread_notifications ?? 0);
    const attTotal = Number(scalarRow?.attendance_stats?.total ?? 0);
    const attAttended = Number(scalarRow?.attendance_stats?.attended ?? 0);
    const attendanceRate = attTotal > 0 ? Math.round((attAttended / attTotal) * 100) : null;

    const todaySchedule: DashboardTimetableItemDto[] = todayScheduleRows.map((row) => ({
      id: row.id,
      day: row.day as WeekDay,
      periodLabel: row.periodLabel,
      periodLabelAr: row.periodLabelAr,
      startTime: row.startTime,
      endTime: row.endTime,
      subjectName: row.subjectName,
      subjectNameAr: row.subjectNameAr,
      subjectColor: row.subjectColor,
      groupName: row.groupName,
      teacherName: row.teacherName,
      roomName: row.roomName,
    }));

    const recentAnnouncements: AnnouncementDto[] = recentAnnouncementRows.map((row) => ({
      id: row.id,
      authorId: row.authorId,
      authorName: row.authorName,
      authorRole: row.authorRole as UserRole,
      groupId: row.groupId,
      groupName: row.groupName,
      title: row.title,
      body: row.body,
      createdAt: row.createdAt.toISOString(),
    }));

    const upcomingHomework: DashboardHomeworkItemDto[] = homeworkRows.map((row) => ({
      id: row.id,
      title: row.title,
      lessonDate: row.lessonDate,
      subjectName: row.subjectName,
      subjectNameAr: row.subjectNameAr,
      subjectColor: row.subjectColor,
      groupName: row.groupName,
      homework: row.homework ?? '',
    }));

    const recentJobs: BackgroundJobDto[] = jobRows.map((row) => ({
      id: row.id,
      type: row.type,
      status: row.status as JobStatus,
      totalItems: row.totalItems,
      processedItems: row.processedItems,
      result: (row.result as BulkImportJobResult | null) ?? null,
      error: row.error,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));

    res.json({
      role: authUser.role,
      todayDay,
      stats: {
        groupsCount:
          authUser.role === 'parent'
            ? parentGroupIds.length
            : authUser.role === 'student'
              ? studentProfile?.groupId
                ? 1
                : 0
              : groupsCount,
        teachersCount,
        studentsCount:
          authUser.role === 'parent'
            ? parentStudentIds.length
            : studentsCount,
        lessonsCount,
        unreadMessages,
        unreadNotifications,
        attendanceRate,
      },
      todaySchedule,
      recentAnnouncements,
      upcomingHomework,
      recentJobs,
    } satisfies DashboardSummaryDto);
  } catch (error) {
    next(error);
  }
});
