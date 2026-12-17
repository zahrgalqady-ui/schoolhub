import { and, asc, count, desc, eq, gte, inArray, lte, sql, type SQL } from 'drizzle-orm';
import { Router } from 'express';
import {
  createLessonSchema,
  idParamSchema,
  listLessonsQuerySchema,
  updateLessonSchema,
  type LessonAttendanceSummary,
  type LessonDto,
  type LessonFileDto,
  type LessonFileType,
  type LessonsListResponseDto,
  type LessonStatus,
  type TimetableScopeGroupSummary,
} from '../../shared/schemas.ts';
import { getDb, type AppDatabase } from '../db.ts';
import { requireAuth, requireRole } from '../middleware/auth.ts';
import { validateRequest } from '../middleware/validate.ts';
import {
  attendance,
  groups,
  lessonFiles,
  lessons,
  parentStudents,
  periods,
  students,
  subjects,
  teachers,
  users,
} from '../schema.ts';

export const lessonsRouter = Router();

lessonsRouter.use(requireAuth);

async function getTeacherIdForUser(db: AppDatabase, userId: string): Promise<string | null> {
  const [row] = await db
    .select({ id: teachers.id })
    .from(teachers)
    .where(eq(teachers.userId, userId))
    .limit(1);
  return row?.id ?? null;
}

async function fetchEnrichedLessons(
  db: AppDatabase,
  lessonIds: string[],
): Promise<LessonDto[]> {
  if (lessonIds.length === 0) {
    return [];
  }

  const rows = await db
    .select({
      id: lessons.id,
      title: lessons.title,
      lessonDate: lessons.lessonDate,
      subjectId: lessons.subjectId,
      subjectName: subjects.name,
      subjectNameAr: subjects.nameAr,
      subjectCode: subjects.code,
      subjectColor: subjects.color,
      groupId: lessons.groupId,
      groupName: groups.name,
      teacherId: lessons.teacherId,
      teacherName: users.fullName,
      periodId: lessons.periodId,
      periodLabel: periods.label,
      periodLabelAr: periods.labelAr,
      startTime: periods.startTime,
      endTime: periods.endTime,
      objectives: lessons.objectives,
      notes: lessons.notes,
      homework: lessons.homework,
      status: lessons.status,
      createdAt: lessons.createdAt,
      updatedAt: lessons.updatedAt,
    })
    .from(lessons)
    .innerJoin(subjects, eq(lessons.subjectId, subjects.id))
    .innerJoin(groups, eq(lessons.groupId, groups.id))
    .innerJoin(teachers, eq(lessons.teacherId, teachers.id))
    .innerJoin(users, eq(teachers.userId, users.id))
    .leftJoin(periods, eq(lessons.periodId, periods.id))
    .where(inArray(lessons.id, lessonIds))
    .orderBy(desc(lessons.lessonDate), asc(periods.orderIndex), desc(lessons.createdAt));

  const groupIds = Array.from(new Set(rows.map((r) => r.groupId)));

  const [fileRows, attCountRows, studentCountRows] = await Promise.all([
    db
      .select()
      .from(lessonFiles)
      .where(inArray(lessonFiles.lessonId, lessonIds))
      .orderBy(asc(lessonFiles.createdAt)),
    db
      .select({
        lessonId: attendance.lessonId,
        status: attendance.status,
        total: count(),
      })
      .from(attendance)
      .where(inArray(attendance.lessonId, lessonIds))
      .groupBy(attendance.lessonId, attendance.status),
    groupIds.length > 0
      ? db
          .select({
            groupId: students.groupId,
            total: count(),
          })
          .from(students)
          .where(inArray(students.groupId, groupIds))
          .groupBy(students.groupId)
      : Promise.resolve([]),
  ]);

  const filesMap = new Map<string, LessonFileDto[]>();
  for (const f of fileRows) {
    const list = filesMap.get(f.lessonId) ?? [];
    list.push({
      id: f.id,
      lessonId: f.lessonId,
      title: f.title,
      url: f.url,
      fileType: f.fileType as LessonFileType,
      createdAt: f.createdAt.toISOString(),
    });
    filesMap.set(f.lessonId, list);
  }

  const groupTotalStudentsMap = new Map<string, number>();
  for (const sc of studentCountRows) {
    if (sc.groupId) {
      groupTotalStudentsMap.set(sc.groupId, Number(sc.total));
    }
  }

  const attSummaryMap = new Map<string, Omit<LessonAttendanceSummary, 'totalStudents'>>();
  for (const ac of attCountRows) {
    const curr = attSummaryMap.get(ac.lessonId) ?? {
      recorded: 0,
      present: 0,
      absent: 0,
      late: 0,
      excused: 0,
    };
    const n = Number(ac.total);
    curr.recorded += n;
    if (ac.status === 'present') curr.present += n;
    else if (ac.status === 'absent') curr.absent += n;
    else if (ac.status === 'late') curr.late += n;
    else if (ac.status === 'excused') curr.excused += n;
    attSummaryMap.set(ac.lessonId, curr);
  }

  return rows.map((row) => {
    const counts = attSummaryMap.get(row.id) ?? {
      recorded: 0,
      present: 0,
      absent: 0,
      late: 0,
      excused: 0,
    };
    return {
      id: row.id,
      title: row.title,
      lessonDate: row.lessonDate,
      subjectId: row.subjectId,
      subjectName: row.subjectName,
      subjectNameAr: row.subjectNameAr,
      subjectCode: row.subjectCode,
      subjectColor: row.subjectColor,
      groupId: row.groupId,
      groupName: row.groupName,
      teacherId: row.teacherId,
      teacherName: row.teacherName,
      periodId: row.periodId,
      periodLabel: row.periodLabel,
      periodLabelAr: row.periodLabelAr,
      startTime: row.startTime,
      endTime: row.endTime,
      objectives: row.objectives,
      notes: row.notes,
      homework: row.homework,
      status: row.status as LessonStatus,
      files: filesMap.get(row.id) ?? [],
      attendanceSummary: {
        totalStudents: groupTotalStudentsMap.get(row.groupId) ?? 0,
        ...counts,
      },
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  });
}

interface EnrichedLessonRawAgg {
  files: Array<{
    id: string;
    lessonId: string;
    title: string;
    url: string;
    fileType: string;
    createdAt: string | Date;
  }>;
  attSummary: Omit<LessonAttendanceSummary, 'totalStudents'>;
}

async function fetchPaginatedEnrichedLessons(
  db: AppDatabase,
  params: {
    whereClause: SQL | undefined;
    limit: number;
    offset: number;
  },
): Promise<{ items: LessonDto[]; total: number }> {
  const filesJsonSql = sql<EnrichedLessonRawAgg['files']>`coalesce((
    SELECT json_agg(
      json_build_object(
        'id', lf.id,
        'lessonId', lf.lesson_id,
        'title', lf.title,
        'url', lf.url,
        'fileType', lf.file_type,
        'createdAt', lf.created_at
      )
      ORDER BY lf.created_at ASC
    )
    FROM schoolhub.lesson_files lf
    WHERE lf.lesson_id = ${lessons.id}
  ), '[]'::json)`;

  const attSummaryJsonSql = sql<EnrichedLessonRawAgg['attSummary']>`(
    SELECT json_build_object(
      'recorded', count(*)::int,
      'present', count(*) FILTER (WHERE a.status = 'present')::int,
      'absent', count(*) FILTER (WHERE a.status = 'absent')::int,
      'late', count(*) FILTER (WHERE a.status = 'late')::int,
      'excused', count(*) FILTER (WHERE a.status = 'excused')::int
    )
    FROM schoolhub.attendance a
    WHERE a.lesson_id = ${lessons.id}
  )`;

  const totalStudentsSql = sql<number>`(
    SELECT count(*)::int
    FROM schoolhub.students st
    WHERE st.group_id = ${lessons.groupId}
  )`;

  const rows = await db
    .select({
      id: lessons.id,
      title: lessons.title,
      lessonDate: lessons.lessonDate,
      subjectId: lessons.subjectId,
      subjectName: subjects.name,
      subjectNameAr: subjects.nameAr,
      subjectCode: subjects.code,
      subjectColor: subjects.color,
      groupId: lessons.groupId,
      groupName: groups.name,
      teacherId: lessons.teacherId,
      teacherName: users.fullName,
      periodId: lessons.periodId,
      periodLabel: periods.label,
      periodLabelAr: periods.labelAr,
      startTime: periods.startTime,
      endTime: periods.endTime,
      objectives: lessons.objectives,
      notes: lessons.notes,
      homework: lessons.homework,
      status: lessons.status,
      files: filesJsonSql,
      attSummary: attSummaryJsonSql,
      totalStudents: totalStudentsSql,
      totalCount: sql<number>`count(*) over()::int`,
      createdAt: lessons.createdAt,
      updatedAt: lessons.updatedAt,
    })
    .from(lessons)
    .innerJoin(subjects, eq(lessons.subjectId, subjects.id))
    .innerJoin(groups, eq(lessons.groupId, groups.id))
    .innerJoin(teachers, eq(lessons.teacherId, teachers.id))
    .innerJoin(users, eq(teachers.userId, users.id))
    .leftJoin(periods, eq(lessons.periodId, periods.id))
    .where(params.whereClause)
    .orderBy(desc(lessons.lessonDate), asc(periods.orderIndex), desc(lessons.createdAt))
    .limit(params.limit)
    .offset(params.offset);

  let total = Number(rows[0]?.totalCount ?? 0);
  if (rows.length === 0 && params.offset > 0) {
    const [totalRow] = await db
      .select({ total: count() })
      .from(lessons)
      .innerJoin(teachers, eq(lessons.teacherId, teachers.id))
      .where(params.whereClause);
    total = Number(totalRow?.total ?? 0);
  }

  const items: LessonDto[] = rows.map((row) => {
    const rawFiles = Array.isArray(row.files) ? row.files : [];
    const att = row.attSummary ?? {
      recorded: 0,
      present: 0,
      absent: 0,
      late: 0,
      excused: 0,
    };
    return {
      id: row.id,
      title: row.title,
      lessonDate: row.lessonDate,
      subjectId: row.subjectId,
      subjectName: row.subjectName,
      subjectNameAr: row.subjectNameAr,
      subjectCode: row.subjectCode,
      subjectColor: row.subjectColor,
      groupId: row.groupId,
      groupName: row.groupName,
      teacherId: row.teacherId,
      teacherName: row.teacherName,
      periodId: row.periodId,
      periodLabel: row.periodLabel,
      periodLabelAr: row.periodLabelAr,
      startTime: row.startTime,
      endTime: row.endTime,
      objectives: row.objectives,
      notes: row.notes,
      homework: row.homework,
      status: row.status as LessonStatus,
      files: rawFiles.map((f) => ({
        id: f.id,
        lessonId: f.lessonId,
        title: f.title,
        url: f.url,
        fileType: f.fileType as LessonFileType,
        createdAt: new Date(f.createdAt).toISOString(),
      })),
      attendanceSummary: {
        totalStudents: Number(row.totalStudents ?? 0),
        recorded: Number(att.recorded ?? 0),
        present: Number(att.present ?? 0),
        absent: Number(att.absent ?? 0),
        late: Number(att.late ?? 0),
        excused: Number(att.excused ?? 0),
      },
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  });

  return { items, total };
}

lessonsRouter.get(
  '/',
  validateRequest({ query: listLessonsQuerySchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const authUser = req.authUser!;
      const query = listLessonsQuerySchema.parse(req.query);

      const conditions = [];
      let scopedGroups: TimetableScopeGroupSummary[] = [];

      if (query.subjectId) {
        conditions.push(eq(lessons.subjectId, query.subjectId));
      }
      if (query.status) {
        conditions.push(eq(lessons.status, query.status));
      }
      if (query.dateFrom) {
        conditions.push(gte(lessons.lessonDate, query.dateFrom));
      }
      if (query.dateTo) {
        conditions.push(lte(lessons.lessonDate, query.dateTo));
      }

      if (authUser.role === 'student') {
        const [studentRow] = await db
          .select({
            groupId: students.groupId,
            groupName: groups.name,
            gradeLevel: groups.gradeLevel,
            academicYear: groups.academicYear,
          })
          .from(students)
          .leftJoin(groups, eq(students.groupId, groups.id))
          .where(eq(students.userId, authUser.id))
          .limit(1);

        if (!studentRow?.groupId || !studentRow.groupName) {
          res.json({
            items: [],
            total: 0,
            limit: query.limit,
            offset: query.offset,
            scopedGroups: [],
            myTeacherId: null,
          } satisfies LessonsListResponseDto);
          return;
        }

        if (query.groupId && query.groupId !== studentRow.groupId) {
          res.status(403).json({ error: 'Students may only view lessons for their own group' });
          return;
        }

        scopedGroups = [
          {
            id: studentRow.groupId,
            name: studentRow.groupName,
            gradeLevel: studentRow.gradeLevel ?? '',
            academicYear: studentRow.academicYear ?? '',
          },
        ];
        conditions.push(eq(lessons.groupId, studentRow.groupId));

        const { items, total } = await fetchPaginatedEnrichedLessons(db, {
          whereClause: and(...conditions),
          limit: query.limit,
          offset: query.offset,
        });

        res.json({
          items,
          total,
          limit: query.limit,
          offset: query.offset,
          scopedGroups,
          myTeacherId: null,
        } satisfies LessonsListResponseDto);
        return;
      }

      if (authUser.role === 'parent') {
        const childRows = await db
          .select({
            groupId: students.groupId,
            groupName: groups.name,
            gradeLevel: groups.gradeLevel,
            academicYear: groups.academicYear,
            studentName: users.fullName,
          })
          .from(parentStudents)
          .innerJoin(students, eq(parentStudents.studentId, students.id))
          .innerJoin(users, eq(students.userId, users.id))
          .leftJoin(groups, eq(students.groupId, groups.id))
          .where(eq(parentStudents.parentUserId, authUser.id));

        const allowedGroupIds = new Set<string>();
        const groupMap = new Map<string, TimetableScopeGroupSummary>();
        for (const c of childRows) {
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

        if (allowedGroupIds.size === 0) {
          res.json({
            items: [],
            total: 0,
            limit: query.limit,
            offset: query.offset,
            scopedGroups: [],
            myTeacherId: null,
          } satisfies LessonsListResponseDto);
          return;
        }

        if (query.groupId) {
          if (!allowedGroupIds.has(query.groupId)) {
            res.status(403).json({ error: 'Access denied for this student group' });
            return;
          }
          conditions.push(eq(lessons.groupId, query.groupId));
        } else {
          conditions.push(inArray(lessons.groupId, Array.from(allowedGroupIds)));
        }

        const { items, total } = await fetchPaginatedEnrichedLessons(db, {
          whereClause: and(...conditions),
          limit: query.limit,
          offset: query.offset,
        });

        res.json({
          items,
          total,
          limit: query.limit,
          offset: query.offset,
          scopedGroups,
          myTeacherId: null,
        } satisfies LessonsListResponseDto);
        return;
      }

      // admin or teacher: run scopedGroups, teacher id resolution, and enriched lessons in parallel (1 RTT)
      if (authUser.role === 'teacher') {
        conditions.push(eq(teachers.userId, authUser.id));
      } else if (query.teacherId) {
        conditions.push(eq(lessons.teacherId, query.teacherId));
      }

      if (query.groupId) {
        conditions.push(eq(lessons.groupId, query.groupId));
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

      const [staffGroups, resolvedTeacherId, page] = await Promise.all([
        db
          .select({
            id: groups.id,
            name: groups.name,
            gradeLevel: groups.gradeLevel,
            academicYear: groups.academicYear,
          })
          .from(groups)
          .orderBy(asc(groups.gradeLevel), asc(groups.name)),
        authUser.role === 'teacher' ? getTeacherIdForUser(db, authUser.id) : Promise.resolve(null),
        fetchPaginatedEnrichedLessons(db, {
          whereClause,
          limit: query.limit,
          offset: query.offset,
        }),
      ]);

      scopedGroups = staffGroups;

      if (authUser.role === 'teacher' && !resolvedTeacherId) {
        res.json({
          items: [],
          total: 0,
          limit: query.limit,
          offset: query.offset,
          scopedGroups,
          myTeacherId: null,
        } satisfies LessonsListResponseDto);
        return;
      }

      res.json({
        items: page.items,
        total: page.total,
        limit: query.limit,
        offset: query.offset,
        scopedGroups,
        myTeacherId: resolvedTeacherId,
      } satisfies LessonsListResponseDto);
    } catch (error) {
      next(error);
    }
  },
);

lessonsRouter.post(
  '/',
  requireRole('admin', 'teacher'),
  validateRequest({ body: createLessonSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const authUser = req.authUser!;
      const input = createLessonSchema.parse(req.body);

      let resolvedTeacherId = input.teacherId;
      if (authUser.role === 'teacher') {
        const myTeacherId = await getTeacherIdForUser(db, authUser.id);
        if (!myTeacherId) {
          res.status(403).json({ error: 'Teacher profile not found for your account' });
          return;
        }
        resolvedTeacherId = myTeacherId;
      }

      if (!resolvedTeacherId) {
        res.status(400).json({ error: 'Teacher is required' });
        return;
      }

      const [[groupRow], [subjectRow], [teacherRow], periodCheck] = await Promise.all([
        db.select({ id: groups.id }).from(groups).where(eq(groups.id, input.groupId)).limit(1),
        db
          .select({ id: subjects.id })
          .from(subjects)
          .where(eq(subjects.id, input.subjectId))
          .limit(1),
        db
          .select({ id: teachers.id })
          .from(teachers)
          .where(eq(teachers.id, resolvedTeacherId))
          .limit(1),
        input.periodId
          ? db
              .select({ id: periods.id, isBreak: periods.isBreak })
              .from(periods)
              .where(eq(periods.id, input.periodId))
              .limit(1)
          : Promise.resolve([]),
      ]);

      if (!groupRow || !subjectRow || !teacherRow) {
        res.status(400).json({ error: 'Selected group, subject, or teacher does not exist' });
        return;
      }

      if (input.periodId) {
        const [periodRow] = periodCheck;
        if (!periodRow) {
          res.status(400).json({ error: 'Selected period does not exist' });
          return;
        }
        if (periodRow.isBreak) {
          res.status(400).json({ error: 'Cannot assign a lesson to a break period' });
          return;
        }
      }

      const createdId = await db.transaction(async (tx) => {
        const [inserted] = await tx
          .insert(lessons)
          .values({
            title: input.title,
            lessonDate: input.lessonDate,
            subjectId: input.subjectId,
            groupId: input.groupId,
            teacherId: resolvedTeacherId,
            periodId: input.periodId ?? null,
            objectives: input.objectives || null,
            notes: input.notes || null,
            homework: input.homework || null,
            status: input.status,
          })
          .returning({ id: lessons.id });

        if (input.files.length > 0) {
          await tx.insert(lessonFiles).values(
            input.files.map((f) => ({
              lessonId: inserted.id,
              title: f.title,
              url: f.url,
              fileType: f.fileType,
            })),
          );
        }

        return inserted.id;
      });

      const [lesson] = await fetchEnrichedLessons(db, [createdId]);
      res.status(201).json({ lesson });
    } catch (error) {
      next(error);
    }
  },
);

lessonsRouter.patch(
  '/:id',
  requireRole('admin', 'teacher'),
  validateRequest({ params: idParamSchema, body: updateLessonSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const authUser = req.authUser!;
      const { id } = idParamSchema.parse(req.params);
      const input = updateLessonSchema.parse(req.body);

      const [existing] = await db.select().from(lessons).where(eq(lessons.id, id)).limit(1);
      if (!existing) {
        res.status(404).json({ error: 'Lesson not found' });
        return;
      }

      if (authUser.role === 'teacher') {
        const myTeacherId = await getTeacherIdForUser(db, authUser.id);
        if (!myTeacherId || existing.teacherId !== myTeacherId) {
          res.status(403).json({ error: 'Teachers may only modify their own lessons' });
          return;
        }
      }

      const nextGroupId = input.groupId ?? existing.groupId;
      const nextSubjectId = input.subjectId ?? existing.subjectId;
      const nextTeacherId =
        authUser.role === 'admin' ? (input.teacherId ?? existing.teacherId) : existing.teacherId;
      const nextPeriodId = input.periodId !== undefined ? input.periodId : existing.periodId;

      const [[groupRow], [subjectRow], [teacherRow], periodCheck] = await Promise.all([
        db.select({ id: groups.id }).from(groups).where(eq(groups.id, nextGroupId)).limit(1),
        db.select({ id: subjects.id }).from(subjects).where(eq(subjects.id, nextSubjectId)).limit(1),
        db.select({ id: teachers.id }).from(teachers).where(eq(teachers.id, nextTeacherId)).limit(1),
        nextPeriodId
          ? db
              .select({ id: periods.id, isBreak: periods.isBreak })
              .from(periods)
              .where(eq(periods.id, nextPeriodId))
              .limit(1)
          : Promise.resolve([]),
      ]);

      if (!groupRow || !subjectRow || !teacherRow) {
        res.status(400).json({ error: 'Selected group, subject, or teacher does not exist' });
        return;
      }

      if (nextPeriodId) {
        const [periodRow] = periodCheck;
        if (!periodRow) {
          res.status(400).json({ error: 'Selected period does not exist' });
          return;
        }
        if (periodRow.isBreak) {
          res.status(400).json({ error: 'Cannot assign a lesson to a break period' });
          return;
        }
      }

      await db.transaction(async (tx) => {
        await tx
          .update(lessons)
          .set({
            title: input.title ?? existing.title,
            lessonDate: input.lessonDate ?? existing.lessonDate,
            subjectId: nextSubjectId,
            groupId: nextGroupId,
            teacherId: nextTeacherId,
            periodId: nextPeriodId ?? null,
            objectives:
              input.objectives !== undefined ? input.objectives || null : existing.objectives,
            notes: input.notes !== undefined ? input.notes || null : existing.notes,
            homework: input.homework !== undefined ? input.homework || null : existing.homework,
            status: input.status ?? existing.status,
            updatedAt: new Date(),
          })
          .where(eq(lessons.id, id));

        if (input.files !== undefined) {
          await tx.delete(lessonFiles).where(eq(lessonFiles.lessonId, id));
          if (input.files.length > 0) {
            await tx.insert(lessonFiles).values(
              input.files.map((f) => ({
                lessonId: id,
                title: f.title,
                url: f.url,
                fileType: f.fileType,
              })),
            );
          }
        }
      });

      const [lesson] = await fetchEnrichedLessons(db, [id]);
      res.json({ lesson });
    } catch (error) {
      next(error);
    }
  },
);

lessonsRouter.delete(
  '/:id',
  requireRole('admin', 'teacher'),
  validateRequest({ params: idParamSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const authUser = req.authUser!;
      const { id } = idParamSchema.parse(req.params);

      const [existing] = await db
        .select({ id: lessons.id, teacherId: lessons.teacherId })
        .from(lessons)
        .where(eq(lessons.id, id))
        .limit(1);

      if (!existing) {
        res.status(404).json({ error: 'Lesson not found' });
        return;
      }

      if (authUser.role === 'teacher') {
        const myTeacherId = await getTeacherIdForUser(db, authUser.id);
        if (!myTeacherId || existing.teacherId !== myTeacherId) {
          res.status(403).json({ error: 'Teachers may only delete their own lessons' });
          return;
        }
      }

      await db.delete(lessons).where(eq(lessons.id, id));
      res.json({ ok: true, id });
    } catch (error) {
      next(error);
    }
  },
);
