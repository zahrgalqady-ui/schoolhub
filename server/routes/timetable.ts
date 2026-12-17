import { and, asc, desc, eq, inArray, ne, or } from 'drizzle-orm';
import { Router } from 'express';
import {
  createTimetableEntrySchema,
  DEFAULT_WEEK_DAYS,
  idParamSchema,
  timetableQuerySchema,
  updateTimetableEntrySchema,
  WEEK_DAYS,
  type TimetableConflictDetail,
  type TimetableEntryDto,
  type TimetableResponseDto,
  type TimetableScopeGroupSummary,
  type WeekDay,
} from '../../shared/schemas.ts';
import { getDb, type AppDatabase } from '../db.ts';
import { getPgConstraintName, getPgErrorCode } from '../lib/pgErrors.ts';
import { requireAuth, requireRole } from '../middleware/auth.ts';
import { validateRequest } from '../middleware/validate.ts';
import {
  academicYears,
  groups,
  notifications,
  parentStudents,
  periods,
  rooms,
  students,
  subjects,
  teachers,
  timetableEntries,
  users,
} from '../schema.ts';

export const timetableRouter = Router();

timetableRouter.use(requireAuth);

function parseWeekDays(raw: unknown): WeekDay[] {
  if (!Array.isArray(raw)) {
    return [...DEFAULT_WEEK_DAYS];
  }
  const filtered = raw.filter(
    (d): d is WeekDay => typeof d === 'string' && (WEEK_DAYS as readonly string[]).includes(d),
  );
  return filtered.length > 0 ? filtered : [...DEFAULT_WEEK_DAYS];
}

async function fetchActiveWeekDays(db: AppDatabase): Promise<WeekDay[]> {
  const [currentYear] = await db
    .select({ weekDays: academicYears.weekDays })
    .from(academicYears)
    .orderBy(desc(academicYears.isCurrent), asc(academicYears.startDate))
    .limit(1);

  return currentYear ? parseWeekDays(currentYear.weekDays) : [...DEFAULT_WEEK_DAYS];
}

async function fetchEnrichedTimetableEntries(
  db: AppDatabase,
  conditions: ReturnType<typeof and>[],
): Promise<TimetableEntryDto[]> {
  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const rows = await db
    .select({
      id: timetableEntries.id,
      groupId: timetableEntries.groupId,
      groupName: groups.name,
      day: timetableEntries.day,
      periodId: timetableEntries.periodId,
      periodOrder: periods.orderIndex,
      periodLabel: periods.label,
      periodLabelAr: periods.labelAr,
      startTime: periods.startTime,
      endTime: periods.endTime,
      subjectId: timetableEntries.subjectId,
      subjectName: subjects.name,
      subjectNameAr: subjects.nameAr,
      subjectCode: subjects.code,
      subjectColor: subjects.color,
      teacherId: timetableEntries.teacherId,
      teacherName: users.fullName,
      roomId: timetableEntries.roomId,
      roomName: rooms.name,
      roomBuilding: rooms.building,
      createdAt: timetableEntries.createdAt,
      updatedAt: timetableEntries.updatedAt,
    })
    .from(timetableEntries)
    .innerJoin(groups, eq(timetableEntries.groupId, groups.id))
    .innerJoin(periods, eq(timetableEntries.periodId, periods.id))
    .innerJoin(subjects, eq(timetableEntries.subjectId, subjects.id))
    .innerJoin(teachers, eq(timetableEntries.teacherId, teachers.id))
    .innerJoin(users, eq(teachers.userId, users.id))
    .innerJoin(rooms, eq(timetableEntries.roomId, rooms.id))
    .where(whereClause)
    .orderBy(asc(periods.orderIndex), asc(timetableEntries.day), asc(groups.name));

  return rows.map((row) => ({
    id: row.id,
    groupId: row.groupId,
    groupName: row.groupName,
    day: row.day as WeekDay,
    periodId: row.periodId,
    periodOrder: row.periodOrder,
    periodLabel: row.periodLabel,
    periodLabelAr: row.periodLabelAr,
    startTime: row.startTime,
    endTime: row.endTime,
    subjectId: row.subjectId,
    subjectName: row.subjectName,
    subjectNameAr: row.subjectNameAr,
    subjectCode: row.subjectCode,
    subjectColor: row.subjectColor,
    teacherId: row.teacherId,
    teacherName: row.teacherName,
    roomId: row.roomId,
    roomName: row.roomName,
    roomBuilding: row.roomBuilding,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }));
}

async function detectSlotConflicts(
  db: AppDatabase,
  params: {
    excludeEntryId?: string;
    groupId: string;
    teacherId: string;
    roomId: string;
    day: WeekDay;
    periodId: string;
  },
): Promise<TimetableConflictDetail[]> {
  const baseCond = and(
    eq(timetableEntries.day, params.day),
    eq(timetableEntries.periodId, params.periodId),
    or(
      eq(timetableEntries.groupId, params.groupId),
      eq(timetableEntries.teacherId, params.teacherId),
      eq(timetableEntries.roomId, params.roomId),
    ),
  );

  const fullCond = params.excludeEntryId
    ? and(baseCond, ne(timetableEntries.id, params.excludeEntryId))
    : baseCond;

  const collidingRows = await db
    .select({
      groupId: timetableEntries.groupId,
      groupName: groups.name,
      teacherId: timetableEntries.teacherId,
      teacherName: users.fullName,
      roomId: timetableEntries.roomId,
      roomName: rooms.name,
      periodId: timetableEntries.periodId,
      periodLabel: periods.label,
      subjectName: subjects.name,
    })
    .from(timetableEntries)
    .innerJoin(groups, eq(timetableEntries.groupId, groups.id))
    .innerJoin(periods, eq(timetableEntries.periodId, periods.id))
    .innerJoin(subjects, eq(timetableEntries.subjectId, subjects.id))
    .innerJoin(teachers, eq(timetableEntries.teacherId, teachers.id))
    .innerJoin(users, eq(teachers.userId, users.id))
    .innerJoin(rooms, eq(timetableEntries.roomId, rooms.id))
    .where(fullCond);

  const conflicts: TimetableConflictDetail[] = [];

  for (const row of collidingRows) {
    if (row.groupId === params.groupId) {
      conflicts.push({
        type: 'group',
        entityName: row.groupName,
        day: params.day,
        periodId: row.periodId,
        periodLabel: row.periodLabel,
        existingSubject: row.subjectName,
        existingGroup: row.groupName,
        existingTeacher: row.teacherName,
        existingRoom: row.roomName,
      });
    }
    if (row.teacherId === params.teacherId) {
      conflicts.push({
        type: 'teacher',
        entityName: row.teacherName,
        day: params.day,
        periodId: row.periodId,
        periodLabel: row.periodLabel,
        existingSubject: row.subjectName,
        existingGroup: row.groupName,
        existingTeacher: row.teacherName,
        existingRoom: row.roomName,
      });
    }
    if (row.roomId === params.roomId) {
      conflicts.push({
        type: 'room',
        entityName: row.roomName,
        day: params.day,
        periodId: row.periodId,
        periodLabel: row.periodLabel,
        existingSubject: row.subjectName,
        existingGroup: row.groupName,
        existingTeacher: row.teacherName,
        existingRoom: row.roomName,
      });
    }
  }

  return conflicts;
}

function buildConflictMessage(conflicts: TimetableConflictDetail[]): string {
  if (conflicts.length === 0) {
    return 'Timetable slot conflict detected';
  }
  return conflicts
    .map((c) => {
      const target =
        c.type === 'group'
          ? `Group "${c.entityName}"`
          : c.type === 'teacher'
            ? `Teacher "${c.entityName}"`
            : `Room "${c.entityName}"`;
      return `${target} is already scheduled (${c.existingSubject}) on ${c.day.toUpperCase()} during ${c.periodLabel}`;
    })
    .join('; ');
}

async function notifyAffectedUsersForTimetableChange(
  db: AppDatabase,
  entry: TimetableEntryDto,
  action: 'scheduled' | 'updated',
): Promise<void> {
  try {
    const recipientIds = new Set<string>();

    const [teacherRow] = await db
      .select({ userId: teachers.userId })
      .from(teachers)
      .where(eq(teachers.id, entry.teacherId))
      .limit(1);

    if (teacherRow) {
      recipientIds.add(teacherRow.userId);
    }

    const groupStudentRows = await db
      .select({ id: students.id, userId: students.userId })
      .from(students)
      .where(eq(students.groupId, entry.groupId));

    const studentIds: string[] = [];
    for (const s of groupStudentRows) {
      recipientIds.add(s.userId);
      studentIds.push(s.id);
    }

    if (studentIds.length > 0) {
      const parentRows = await db
        .select({ parentUserId: parentStudents.parentUserId })
        .from(parentStudents)
        .where(inArray(parentStudents.studentId, studentIds));
      for (const p of parentRows) {
        recipientIds.add(p.parentUserId);
      }
    }

    if (recipientIds.size === 0) {
      return;
    }

    const title =
      action === 'scheduled'
        ? `New class scheduled: ${entry.subjectName}`
        : `Timetable updated: ${entry.subjectName}`;
    const body = `${entry.groupName} · ${entry.day.toUpperCase()} · ${entry.periodLabel} (${entry.startTime}–${entry.endTime}) · ${entry.roomName}`;

    const rows = Array.from(recipientIds).map((userId) => ({
      userId,
      type: 'timetable',
      title,
      body,
      link: '/timetable',
      isRead: false,
    }));

    const CHUNK_SIZE = 500;
    for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
      await db.insert(notifications).values(rows.slice(i, i + CHUNK_SIZE));
    }
  } catch (err) {
    console.warn('[Timetable] Non-fatal notification dispatch error:', err);
  }
}

timetableRouter.get(
  '/',
  validateRequest({ query: timetableQuerySchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const authUser = req.authUser!;
      const query = timetableQuerySchema.parse(req.query);
      const scopeOnly = query.scopeOnly === 'true';

      const conditions = [];
      let scopedGroups: TimetableScopeGroupSummary[] = [];
      let myTeacherId: string | null = null;

      if (authUser.role === 'student') {
        const [weekDays, studentRows] = await Promise.all([
          fetchActiveWeekDays(db),
          db
            .select({
              groupId: students.groupId,
              groupName: groups.name,
              gradeLevel: groups.gradeLevel,
              academicYear: groups.academicYear,
            })
            .from(students)
            .leftJoin(groups, eq(students.groupId, groups.id))
            .where(eq(students.userId, authUser.id))
            .limit(1),
        ]);
        const studentRow = studentRows[0];

        if (!studentRow?.groupId || !studentRow.groupName) {
          res.json({
            items: [],
            weekDays,
            scopedGroups: [],
            myTeacherId: null,
          } satisfies TimetableResponseDto);
          return;
        }

        if (query.groupId && query.groupId !== studentRow.groupId) {
          res.status(403).json({ error: 'Students may only view their own group timetable' });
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
        if (scopeOnly) {
          res.json({
            items: [],
            weekDays,
            scopedGroups,
            myTeacherId: null,
          } satisfies TimetableResponseDto);
          return;
        }
        conditions.push(eq(timetableEntries.groupId, studentRow.groupId));
        if (query.day) {
          conditions.push(eq(timetableEntries.day, query.day));
        }

        const items = await fetchEnrichedTimetableEntries(db, conditions);
        res.json({
          items,
          weekDays,
          scopedGroups,
          myTeacherId: null,
        } satisfies TimetableResponseDto);
        return;
      }

      if (authUser.role === 'parent') {
        const [weekDays, childRows] = await Promise.all([
          fetchActiveWeekDays(db),
          db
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
            .where(eq(parentStudents.parentUserId, authUser.id)),
        ]);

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
            weekDays,
            scopedGroups: [],
            myTeacherId: null,
          } satisfies TimetableResponseDto);
          return;
        }

        if (query.groupId) {
          if (!allowedGroupIds.has(query.groupId)) {
            res.status(403).json({ error: 'Access denied for this student group timetable' });
            return;
          }
          conditions.push(eq(timetableEntries.groupId, query.groupId));
        } else {
          conditions.push(inArray(timetableEntries.groupId, Array.from(allowedGroupIds)));
        }
        if (scopeOnly) {
          res.json({
            items: [],
            weekDays,
            scopedGroups,
            myTeacherId: null,
          } satisfies TimetableResponseDto);
          return;
        }
        if (query.day) {
          conditions.push(eq(timetableEntries.day, query.day));
        }

        const items = await fetchEnrichedTimetableEntries(db, conditions);
        res.json({
          items,
          weekDays,
          scopedGroups,
          myTeacherId: null,
        } satisfies TimetableResponseDto);
        return;
      }

      // admin or teacher: run independent metadata & entries queries in a single parallel batch
      if (query.groupId) {
        conditions.push(eq(timetableEntries.groupId, query.groupId));
      }
      if (query.teacherId) {
        conditions.push(eq(timetableEntries.teacherId, query.teacherId));
      }
      if (query.roomId) {
        conditions.push(eq(timetableEntries.roomId, query.roomId));
      }
      if (query.day) {
        conditions.push(eq(timetableEntries.day, query.day));
      }

      const [weekDays, teacherRows, allGroups, items] = await Promise.all([
        fetchActiveWeekDays(db),
        authUser.role === 'teacher'
          ? db
              .select({ id: teachers.id })
              .from(teachers)
              .where(eq(teachers.userId, authUser.id))
              .limit(1)
          : Promise.resolve([]),
        db
          .select({
            id: groups.id,
            name: groups.name,
            gradeLevel: groups.gradeLevel,
            academicYear: groups.academicYear,
          })
          .from(groups)
          .orderBy(asc(groups.gradeLevel), asc(groups.name)),
        scopeOnly ? Promise.resolve([]) : fetchEnrichedTimetableEntries(db, conditions),
      ]);

      myTeacherId = teacherRows[0]?.id ?? null;
      scopedGroups = allGroups;

      res.json({
        items,
        weekDays,
        scopedGroups,
        myTeacherId,
      } satisfies TimetableResponseDto);
    } catch (error) {
      next(error);
    }
  },
);

timetableRouter.post(
  '/',
  requireRole('admin'),
  validateRequest({ body: createTimetableEntrySchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const input = createTimetableEntrySchema.parse(req.body);

      const [[groupRow], [periodRow], [subjectRow], [teacherRow], [roomRow]] = await Promise.all([
        db.select({ id: groups.id }).from(groups).where(eq(groups.id, input.groupId)).limit(1),
        db
          .select({ id: periods.id, isBreak: periods.isBreak })
          .from(periods)
          .where(eq(periods.id, input.periodId))
          .limit(1),
        db
          .select({ id: subjects.id })
          .from(subjects)
          .where(eq(subjects.id, input.subjectId))
          .limit(1),
        db
          .select({ id: teachers.id })
          .from(teachers)
          .where(eq(teachers.id, input.teacherId))
          .limit(1),
        db.select({ id: rooms.id }).from(rooms).where(eq(rooms.id, input.roomId)).limit(1),
      ]);

      if (!groupRow || !periodRow || !subjectRow || !teacherRow || !roomRow) {
        res.status(400).json({ error: 'Selected group, period, subject, teacher, or room does not exist' });
        return;
      }

      if (periodRow.isBreak) {
        res.status(400).json({ error: 'Cannot schedule a class during a break period' });
        return;
      }

      const conflicts = await detectSlotConflicts(db, {
        groupId: input.groupId,
        teacherId: input.teacherId,
        roomId: input.roomId,
        day: input.day,
        periodId: input.periodId,
      });

      if (conflicts.length > 0) {
        res.status(409).json({
          error: buildConflictMessage(conflicts),
          conflicts,
        });
        return;
      }

      const [inserted] = await db
        .insert(timetableEntries)
        .values({
          groupId: input.groupId,
          day: input.day,
          periodId: input.periodId,
          subjectId: input.subjectId,
          teacherId: input.teacherId,
          roomId: input.roomId,
        })
        .returning({ id: timetableEntries.id });

      const [entry] = await fetchEnrichedTimetableEntries(db, [
        eq(timetableEntries.id, inserted.id),
      ]);

      if (entry) {
        void notifyAffectedUsersForTimetableChange(db, entry, 'scheduled');
      }

      res.status(201).json({ entry });
    } catch (error) {
      if (getPgErrorCode(error) === '23505') {
        const constraint = getPgConstraintName(error);
        const msg = constraint.includes('teacher')
          ? 'Teacher is already booked in this day and period'
          : constraint.includes('room')
            ? 'Room is already booked in this day and period'
            : 'Group already has a class in this day and period';
        res.status(409).json({ error: msg });
        return;
      }
      next(error);
    }
  },
);

timetableRouter.patch(
  '/:id',
  requireRole('admin'),
  validateRequest({ params: idParamSchema, body: updateTimetableEntrySchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const { id } = idParamSchema.parse(req.params);
      const input = updateTimetableEntrySchema.parse(req.body);

      const [existing] = await db
        .select()
        .from(timetableEntries)
        .where(eq(timetableEntries.id, id))
        .limit(1);

      if (!existing) {
        res.status(404).json({ error: 'Timetable entry not found' });
        return;
      }

      const nextValues = {
        groupId: input.groupId ?? existing.groupId,
        day: (input.day ?? existing.day) as WeekDay,
        periodId: input.periodId ?? existing.periodId,
        subjectId: input.subjectId ?? existing.subjectId,
        teacherId: input.teacherId ?? existing.teacherId,
        roomId: input.roomId ?? existing.roomId,
      };

      const [[groupRow], [periodRow], [subjectRow], [teacherRow], [roomRow]] = await Promise.all([
        db.select({ id: groups.id }).from(groups).where(eq(groups.id, nextValues.groupId)).limit(1),
        db
          .select({ id: periods.id, isBreak: periods.isBreak })
          .from(periods)
          .where(eq(periods.id, nextValues.periodId))
          .limit(1),
        db
          .select({ id: subjects.id })
          .from(subjects)
          .where(eq(subjects.id, nextValues.subjectId))
          .limit(1),
        db
          .select({ id: teachers.id })
          .from(teachers)
          .where(eq(teachers.id, nextValues.teacherId))
          .limit(1),
        db.select({ id: rooms.id }).from(rooms).where(eq(rooms.id, nextValues.roomId)).limit(1),
      ]);

      if (!groupRow || !periodRow || !subjectRow || !teacherRow || !roomRow) {
        res.status(400).json({ error: 'Selected group, period, subject, teacher, or room does not exist' });
        return;
      }

      if (periodRow.isBreak) {
        res.status(400).json({ error: 'Cannot schedule a class during a break period' });
        return;
      }

      const conflicts = await detectSlotConflicts(db, {
        excludeEntryId: id,
        groupId: nextValues.groupId,
        teacherId: nextValues.teacherId,
        roomId: nextValues.roomId,
        day: nextValues.day,
        periodId: nextValues.periodId,
      });

      if (conflicts.length > 0) {
        res.status(409).json({
          error: buildConflictMessage(conflicts),
          conflicts,
        });
        return;
      }

      await db
        .update(timetableEntries)
        .set({
          groupId: nextValues.groupId,
          day: nextValues.day,
          periodId: nextValues.periodId,
          subjectId: nextValues.subjectId,
          teacherId: nextValues.teacherId,
          roomId: nextValues.roomId,
          updatedAt: new Date(),
        })
        .where(eq(timetableEntries.id, id));

      const [entry] = await fetchEnrichedTimetableEntries(db, [eq(timetableEntries.id, id)]);

      if (entry) {
        void notifyAffectedUsersForTimetableChange(db, entry, 'updated');
      }

      res.json({ entry });
    } catch (error) {
      if (getPgErrorCode(error) === '23505') {
        const constraint = getPgConstraintName(error);
        const msg = constraint.includes('teacher')
          ? 'Teacher is already booked in this day and period'
          : constraint.includes('room')
            ? 'Room is already booked in this day and period'
            : 'Group already has a class in this day and period';
        res.status(409).json({ error: msg });
        return;
      }
      next(error);
    }
  },
);

timetableRouter.delete(
  '/:id',
  requireRole('admin'),
  validateRequest({ params: idParamSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const { id } = idParamSchema.parse(req.params);

      const [deleted] = await db
        .delete(timetableEntries)
        .where(eq(timetableEntries.id, id))
        .returning({ id: timetableEntries.id });

      if (!deleted) {
        res.status(404).json({ error: 'Timetable entry not found' });
        return;
      }

      res.json({ ok: true, id: deleted.id });
    } catch (error) {
      next(error);
    }
  },
);
