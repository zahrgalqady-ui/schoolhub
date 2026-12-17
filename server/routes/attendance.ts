import { and, asc, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';
import {
  attendanceReportQuerySchema,
  batchAttendanceSchema,
  uuidSchema,
  type AttendanceHistoryItemDto,
  type AttendanceReportResponseDto,
  type AttendanceReportSummaryRowDto,
  type AttendanceStatus,
  type LessonAttendanceResponseDto,
  type LessonAttendanceStudentDto,
  type TimetableScopeGroupSummary,
} from '../../shared/schemas.ts';
import { getDb, type AppDatabase } from '../db.ts';
import { requireAuth, requireRole } from '../middleware/auth.ts';
import { validateRequest } from '../middleware/validate.ts';
import {
  attendance,
  groups,
  lessons,
  parentStudents,
  students,
  subjects,
  teachers,
  users,
} from '../schema.ts';

export const attendanceRouter = Router();

const lessonIdParamSchema = z.object({
  lessonId: uuidSchema,
});

attendanceRouter.use(requireAuth);

async function getTeacherIdForUser(db: AppDatabase, userId: string): Promise<string | null> {
  const [row] = await db
    .select({ id: teachers.id })
    .from(teachers)
    .where(eq(teachers.userId, userId))
    .limit(1);
  return row?.id ?? null;
}

attendanceRouter.get(
  '/lesson/:lessonId',
  requireRole('admin', 'teacher'),
  validateRequest({ params: lessonIdParamSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const authUser = req.authUser!;
      const { lessonId } = lessonIdParamSchema.parse(req.params);

      const [lessonRow] = await db
        .select({
          id: lessons.id,
          title: lessons.title,
          lessonDate: lessons.lessonDate,
          groupId: lessons.groupId,
          teacherId: lessons.teacherId,
          groupName: groups.name,
          subjectName: subjects.name,
          subjectNameAr: subjects.nameAr,
        })
        .from(lessons)
        .innerJoin(groups, eq(lessons.groupId, groups.id))
        .innerJoin(subjects, eq(lessons.subjectId, subjects.id))
        .where(eq(lessons.id, lessonId))
        .limit(1);

      if (!lessonRow) {
        res.status(404).json({ error: 'Lesson not found' });
        return;
      }

      if (authUser.role === 'teacher') {
        const myTeacherId = await getTeacherIdForUser(db, authUser.id);
        if (!myTeacherId || lessonRow.teacherId !== myTeacherId) {
          res.status(403).json({ error: 'Teachers may only view attendance for their own lessons' });
          return;
        }
      }

      const rosterRows = await db
        .select({
          studentId: students.id,
          studentCode: students.studentCode,
          fullName: users.fullName,
          status: attendance.status,
          remarks: attendance.remarks,
          recordedAt: attendance.recordedAt,
        })
        .from(students)
        .innerJoin(users, eq(students.userId, users.id))
        .leftJoin(
          attendance,
          and(eq(attendance.studentId, students.id), eq(attendance.lessonId, lessonId)),
        )
        .where(eq(students.groupId, lessonRow.groupId))
        .orderBy(asc(users.fullName));

      const roster: LessonAttendanceStudentDto[] = rosterRows.map((row) => ({
        studentId: row.studentId,
        studentCode: row.studentCode,
        fullName: row.fullName,
        status: (row.status as AttendanceStatus | null) ?? null,
        remarks: row.remarks ?? null,
        recordedAt: row.recordedAt ? row.recordedAt.toISOString() : null,
      }));

      res.json({
        lesson: {
          id: lessonRow.id,
          title: lessonRow.title,
          lessonDate: lessonRow.lessonDate,
          groupId: lessonRow.groupId,
          groupName: lessonRow.groupName,
          subjectName: lessonRow.subjectName,
          subjectNameAr: lessonRow.subjectNameAr,
        },
        students: roster,
      } satisfies LessonAttendanceResponseDto);
    } catch (error) {
      next(error);
    }
  },
);

attendanceRouter.put(
  '/lesson/:lessonId',
  requireRole('admin', 'teacher'),
  validateRequest({ params: lessonIdParamSchema, body: batchAttendanceSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const authUser = req.authUser!;
      const { lessonId } = lessonIdParamSchema.parse(req.params);
      const { records } = batchAttendanceSchema.parse(req.body);

      const [lessonRow] = await db
        .select({
          id: lessons.id,
          groupId: lessons.groupId,
          teacherId: lessons.teacherId,
        })
        .from(lessons)
        .where(eq(lessons.id, lessonId))
        .limit(1);

      if (!lessonRow) {
        res.status(404).json({ error: 'Lesson not found' });
        return;
      }

      if (authUser.role === 'teacher') {
        const myTeacherId = await getTeacherIdForUser(db, authUser.id);
        if (!myTeacherId || lessonRow.teacherId !== myTeacherId) {
          res.status(403).json({ error: 'Teachers may only record attendance for their own lessons' });
          return;
        }
      }

      // Deduplicate by studentId (last entry wins) and verify membership in lesson group
      const dedupedMap = new Map<string, (typeof records)[number]>();
      for (const rec of records) {
        dedupedMap.set(rec.studentId, rec);
      }
      const uniqueRecords = Array.from(dedupedMap.values());
      const studentIds = uniqueRecords.map((r) => r.studentId);

      const validStudents = await db
        .select({ id: students.id })
        .from(students)
        .where(and(eq(students.groupId, lessonRow.groupId), inArray(students.id, studentIds)));

      if (validStudents.length !== studentIds.length) {
        res.status(400).json({
          error: 'One or more students do not belong to this lesson group',
        });
        return;
      }

      const now = new Date();
      await db.transaction(async (tx) => {
        const CHUNK_SIZE = 500;
        for (let i = 0; i < uniqueRecords.length; i += CHUNK_SIZE) {
          const chunk = uniqueRecords.slice(i, i + CHUNK_SIZE);
          await tx
            .insert(attendance)
            .values(
              chunk.map((item) => ({
                lessonId,
                studentId: item.studentId,
                status: item.status,
                remarks: item.remarks || null,
                recordedBy: authUser.id,
                recordedAt: now,
              })),
            )
            .onConflictDoUpdate({
              target: [attendance.lessonId, attendance.studentId],
              set: {
                status: sql`excluded.status`,
                remarks: sql`excluded.remarks`,
                recordedBy: sql`excluded.recorded_by`,
                recordedAt: sql`excluded.recorded_at`,
              },
            });
        }
      });

      res.json({ ok: true, count: uniqueRecords.length });
    } catch (error) {
      next(error);
    }
  },
);

attendanceRouter.get(
  '/reports',
  validateRequest({ query: attendanceReportQuerySchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const authUser = req.authUser!;
      const query = attendanceReportQuerySchema.parse(req.query);

      const conditions = [];
      let scopedGroups: TimetableScopeGroupSummary[] = [];

      if (authUser.role === 'student') {
        const [studentRow] = await db
          .select({
            id: students.id,
            groupId: students.groupId,
            groupName: groups.name,
            gradeLevel: groups.gradeLevel,
            academicYear: groups.academicYear,
          })
          .from(students)
          .leftJoin(groups, eq(students.groupId, groups.id))
          .where(eq(students.userId, authUser.id))
          .limit(1);

        if (!studentRow) {
          res.json({
            summary: [],
            history: [],
            scopedGroups: [],
          } satisfies AttendanceReportResponseDto);
          return;
        }

        if (query.studentId && query.studentId !== studentRow.id) {
          res.status(403).json({ error: 'Students may only view their own attendance' });
          return;
        }
        if (query.groupId && query.groupId !== studentRow.groupId) {
          res.status(403).json({ error: 'Students may only view their own group attendance' });
          return;
        }

        if (studentRow.groupId && studentRow.groupName) {
          scopedGroups = [
            {
              id: studentRow.groupId,
              name: studentRow.groupName,
              gradeLevel: studentRow.gradeLevel ?? '',
              academicYear: studentRow.academicYear ?? '',
            },
          ];
        }
        conditions.push(eq(attendance.studentId, studentRow.id));
      } else if (authUser.role === 'parent') {
        const childRows = await db
          .select({
            studentId: students.id,
            studentName: users.fullName,
            groupId: students.groupId,
            groupName: groups.name,
            gradeLevel: groups.gradeLevel,
            academicYear: groups.academicYear,
          })
          .from(parentStudents)
          .innerJoin(students, eq(parentStudents.studentId, students.id))
          .innerJoin(users, eq(students.userId, users.id))
          .leftJoin(groups, eq(students.groupId, groups.id))
          .where(eq(parentStudents.parentUserId, authUser.id));

        const allowedStudentIds = new Set<string>();
        const allowedGroupIds = new Set<string>();
        const groupMap = new Map<string, TimetableScopeGroupSummary>();

        for (const c of childRows) {
          allowedStudentIds.add(c.studentId);
          if (c.groupId && c.groupName) {
            allowedGroupIds.add(c.groupId);
            if (!groupMap.has(c.groupId)) {
              groupMap.set(c.groupId, {
                id: c.groupId,
                name: c.groupName,
                gradeLevel: c.gradeLevel ?? '',
                academicYear: c.academicYear ?? '',
                studentName: c.studentName,
              });
            }
          }
        }
        scopedGroups = Array.from(groupMap.values());

        if (allowedStudentIds.size === 0) {
          res.json({
            summary: [],
            history: [],
            scopedGroups: [],
          } satisfies AttendanceReportResponseDto);
          return;
        }

        if (query.studentId) {
          if (!allowedStudentIds.has(query.studentId)) {
            res.status(403).json({ error: 'Access denied for this student attendance record' });
            return;
          }
          conditions.push(eq(attendance.studentId, query.studentId));
        } else {
          conditions.push(inArray(attendance.studentId, Array.from(allowedStudentIds)));
        }

        if (query.groupId) {
          if (!allowedGroupIds.has(query.groupId)) {
            res.status(403).json({ error: 'Access denied for this group attendance record' });
            return;
          }
          conditions.push(eq(lessons.groupId, query.groupId));
        }
      }

      const isStaff = authUser.role !== 'student' && authUser.role !== 'parent';

      if (isStaff) {
        if (authUser.role === 'teacher') {
          conditions.push(eq(teachers.userId, authUser.id));
        }
        if (query.groupId) {
          conditions.push(eq(lessons.groupId, query.groupId));
        }
        if (query.studentId) {
          conditions.push(eq(attendance.studentId, query.studentId));
        }
      }

      if (query.dateFrom) {
        conditions.push(gte(lessons.lessonDate, query.dateFrom));
      }
      if (query.dateTo) {
        conditions.push(lte(lessons.lessonDate, query.dateTo));
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

      const summaryBaseQuery = db
        .select({
          studentId: students.id,
          studentCode: students.studentCode,
          studentName: users.fullName,
          groupId: students.groupId,
          groupName: groups.name,
          totalLessons: sql<number>`count(*)::int`,
          present: sql<number>`count(*) filter (where ${attendance.status} = 'present')::int`,
          absent: sql<number>`count(*) filter (where ${attendance.status} = 'absent')::int`,
          late: sql<number>`count(*) filter (where ${attendance.status} = 'late')::int`,
          excused: sql<number>`count(*) filter (where ${attendance.status} = 'excused')::int`,
        })
        .from(attendance)
        .innerJoin(lessons, eq(attendance.lessonId, lessons.id))
        .innerJoin(students, eq(attendance.studentId, students.id))
        .innerJoin(users, eq(students.userId, users.id))
        .leftJoin(groups, eq(students.groupId, groups.id));

      const historyBaseQuery = db
        .select({
          id: attendance.id,
          lessonId: lessons.id,
          lessonTitle: lessons.title,
          lessonDate: lessons.lessonDate,
          subjectName: subjects.name,
          subjectNameAr: subjects.nameAr,
          subjectColor: subjects.color,
          studentId: students.id,
          studentName: users.fullName,
          status: attendance.status,
          remarks: attendance.remarks,
          recordedAt: attendance.recordedAt,
        })
        .from(attendance)
        .innerJoin(lessons, eq(attendance.lessonId, lessons.id))
        .innerJoin(subjects, eq(lessons.subjectId, subjects.id))
        .innerJoin(students, eq(attendance.studentId, students.id))
        .innerJoin(users, eq(students.userId, users.id));

      const [staffGroups, myTeacherId, summaryRows, historyRows] = await Promise.all([
        isStaff
          ? db
              .select({
                id: groups.id,
                name: groups.name,
                gradeLevel: groups.gradeLevel,
                academicYear: groups.academicYear,
              })
              .from(groups)
              .orderBy(asc(groups.gradeLevel), asc(groups.name))
          : Promise.resolve(scopedGroups),
        authUser.role === 'teacher' ? getTeacherIdForUser(db, authUser.id) : Promise.resolve('skip'),
        (authUser.role === 'teacher'
          ? summaryBaseQuery.innerJoin(teachers, eq(lessons.teacherId, teachers.id))
          : summaryBaseQuery
        )
          .where(whereClause)
          .groupBy(students.id, students.studentCode, users.fullName, students.groupId, groups.name)
          .orderBy(asc(users.fullName)),
        (authUser.role === 'teacher'
          ? historyBaseQuery.innerJoin(teachers, eq(lessons.teacherId, teachers.id))
          : historyBaseQuery
        )
          .where(whereClause)
          .orderBy(desc(lessons.lessonDate), desc(attendance.recordedAt))
          .limit(60),
      ]);

      scopedGroups = staffGroups;
      if (authUser.role === 'teacher' && !myTeacherId) {
        res.json({
          summary: [],
          history: [],
          scopedGroups,
        } satisfies AttendanceReportResponseDto);
        return;
      }

      const summary: AttendanceReportSummaryRowDto[] = summaryRows.map((row) => {
        const total = Number(row.totalLessons);
        const attended = Number(row.present) + Number(row.late);
        const attendanceRate = total > 0 ? Math.round((attended / total) * 100) : 0;
        return {
          studentId: row.studentId,
          studentCode: row.studentCode,
          studentName: row.studentName,
          groupId: row.groupId,
          groupName: row.groupName,
          totalLessons: total,
          present: Number(row.present),
          absent: Number(row.absent),
          late: Number(row.late),
          excused: Number(row.excused),
          attendanceRate,
        };
      });

      const history: AttendanceHistoryItemDto[] = historyRows.map((row) => ({
        id: row.id,
        lessonId: row.lessonId,
        lessonTitle: row.lessonTitle,
        lessonDate: row.lessonDate,
        subjectName: row.subjectName,
        subjectNameAr: row.subjectNameAr,
        subjectColor: row.subjectColor,
        studentId: row.studentId,
        studentName: row.studentName,
        status: row.status as AttendanceStatus,
        remarks: row.remarks,
        recordedAt: row.recordedAt.toISOString(),
      }));

      res.json({
        summary,
        history,
        scopedGroups,
      } satisfies AttendanceReportResponseDto);
    } catch (error) {
      next(error);
    }
  },
);
