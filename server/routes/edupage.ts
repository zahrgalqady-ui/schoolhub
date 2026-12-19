import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { Router } from 'express';
import {
  createCanteenItemSchema,
  createSchoolInvoiceSchema,
  createStudentPickupSchema,
  createSubstitutionSchema,
  idParamSchema,
  studentAnalyticsQuerySchema,
  updateInvoiceStatusSchema,
  updatePickupStatusSchema,
  updateSubstitutionStatusSchema,
  upsertStudentGradeSchema,
  type AnalyticsGroupOptionDto,
  type CanteenItemDto,
  type EduPageLiveBarResponseDto,
  type EduPageLivePeriodSlotDto,
  type InvoiceStatus,
  type PickupStatus,
  type SchoolInvoiceDto,
  type StudentGradeDto,
  type StudentPickupDto,
  type SubstitutionStatus,
  type TeacherSubstitutionDto,
  type WeekDay,
} from '../../shared/schemas.ts';
import { computeStudentAnalytics } from '../../shared/studentAnalytics.ts';
import { getDb, type AppDatabase } from '../db.ts';
import { getPgErrorCode } from '../lib/pgErrors.ts';
import { requireAuth, requireRole } from '../middleware/auth.ts';
import { validateRequest } from '../middleware/validate.ts';
import {
  academicYears,
  canteenItems,
  groups,
  parentStudents,
  periods,
  rooms,
  schoolInvoices,
  studentGrades,
  studentPickups,
  students,
  subjects,
  teachers,
  teacherSubstitutions,
  timetableEntries,
  users,
} from '../schema.ts';

const JS_DAY_TO_WEEK_DAY: readonly WeekDay[] = [
  'sun',
  'mon',
  'tue',
  'wed',
  'thu',
  'fri',
  'sat',
];

async function getScopedStudentIds(
  db: AppDatabase,
  userId: string,
  role: string,
): Promise<{ studentIds: string[]; groupIds: string[] }> {
  if (role === 'student') {
    const [row] = await db
      .select({ id: students.id, groupId: students.groupId })
      .from(students)
      .where(eq(students.userId, userId))
      .limit(1);
    return {
      studentIds: row ? [row.id] : [],
      groupIds: row?.groupId ? [row.groupId] : [],
    };
  }
  if (role === 'parent') {
    const rows = await db
      .select({ id: students.id, groupId: students.groupId })
      .from(parentStudents)
      .innerJoin(students, eq(parentStudents.studentId, students.id))
      .where(eq(parentStudents.parentUserId, userId));
    return {
      studentIds: rows.map((r) => r.id),
      groupIds: Array.from(
        new Set(rows.map((r) => r.groupId).filter((g): g is string => Boolean(g))),
      ),
    };
  }
  return { studentIds: [], groupIds: [] };
}

export function createEdupageRouter(dbProvider: () => AppDatabase = getDb): Router {
  const edupageRouter = Router();

  edupageRouter.use(requireAuth);

  // 1. Live Timetable Bar & Alerts Summary
  edupageRouter.get('/live-bar', async (req, res, next) => {
    try {
      const db = dbProvider();
    const authUser = req.authUser!;
    const todayDay: WeekDay = JS_DAY_TO_WEEK_DAY[new Date().getDay()] ?? 'mon';

    const { studentIds, groupIds } = await getScopedStudentIds(db, authUser.id, authUser.role);

    const timetableScope = (() => {
      if (authUser.role === 'admin') return undefined;
      if (authUser.role === 'teacher') return eq(teachers.userId, authUser.id);
      if (authUser.role === 'student' || authUser.role === 'parent') {
        return groupIds.length > 0 ? inArray(timetableEntries.groupId, groupIds) : sql`false`;
      }
      return sql`false`;
    })();

    const invoiceScope = (() => {
      if (authUser.role === 'admin') {
        return inArray(schoolInvoices.status, ['unpaid', 'overdue']);
      }
      if (studentIds.length > 0) {
        return and(
          inArray(schoolInvoices.status, ['unpaid', 'overdue']),
          inArray(schoolInvoices.studentId, studentIds),
        );
      }
      return sql`false`;
    })();

    const [
      yearRows,
      periodRows,
      todayEntryRows,
      unpaidInvoiceRows,
      setupCountRows,
    ] = await Promise.all([
      db
        .select({
          id: academicYears.id,
          name: academicYears.name,
          isCurrent: academicYears.isCurrent,
        })
        .from(academicYears)
        .orderBy(desc(academicYears.isCurrent), desc(academicYears.startDate))
        .limit(10),
      db
        .select()
        .from(periods)
        .orderBy(asc(periods.orderIndex)),
      db
        .select({
          id: timetableEntries.id,
          periodId: timetableEntries.periodId,
          subjectName: subjects.name,
          subjectNameAr: subjects.nameAr,
          subjectColor: subjects.color,
          groupName: groups.name,
          teacherName: users.fullName,
          roomName: rooms.name,
        })
        .from(timetableEntries)
        .innerJoin(subjects, eq(timetableEntries.subjectId, subjects.id))
        .innerJoin(groups, eq(timetableEntries.groupId, groups.id))
        .innerJoin(teachers, eq(timetableEntries.teacherId, teachers.id))
        .innerJoin(users, eq(teachers.userId, users.id))
        .innerJoin(rooms, eq(timetableEntries.roomId, rooms.id))
        .where(and(eq(timetableEntries.day, todayDay), timetableScope))
        .orderBy(asc(groups.name)),
      db
        .select({
          id: schoolInvoices.id,
          invoiceNumber: schoolInvoices.invoiceNumber,
          title: schoolInvoices.title,
          titleAr: schoolInvoices.titleAr,
          amountCents: schoolInvoices.amountCents,
          currency: schoolInvoices.currency,
        })
        .from(schoolInvoices)
        .where(invoiceScope)
        .orderBy(asc(schoolInvoices.dueDate), desc(schoolInvoices.createdAt)),
      db.execute<{
        groups_count: number;
        subjects_count: number;
        students_count: number;
        periods_count: number;
      }>(sql`
        SELECT
          (SELECT count(*)::int FROM schoolhub.groups) AS groups_count,
          (SELECT count(*)::int FROM schoolhub.subjects) AS subjects_count,
          (SELECT count(*)::int FROM schoolhub.students) AS students_count,
          (SELECT count(*)::int FROM schoolhub.periods) AS periods_count
      `),
    ]);

    const currentYear = yearRows.find((y) => y.isCurrent) ?? yearRows[0] ?? null;

    // Map first matching timetable entry per periodId for the live slot bar
    const entryByPeriodId = new Map<string, EduPageLivePeriodSlotDto['entry']>();
    for (const row of todayEntryRows) {
      if (!entryByPeriodId.has(row.periodId)) {
        entryByPeriodId.set(row.periodId, {
          id: row.id,
          subjectName: row.subjectName,
          subjectNameAr: row.subjectNameAr,
          subjectColor: row.subjectColor,
          groupName: row.groupName,
          teacherName: row.teacherName,
          roomName: row.roomName,
        });
      }
    }

    const slots: EduPageLivePeriodSlotDto[] = periodRows.map((p) => ({
      periodId: p.id,
      orderIndex: p.orderIndex,
      label: p.label,
      labelAr: p.labelAr,
      startTime: p.startTime,
      endTime: p.endTime,
      isBreak: p.isBreak,
      entry: entryByPeriodId.get(p.id) ?? null,
    }));

    const setupCounts = setupCountRows[0];
    const groupsCount = Number(setupCounts?.groups_count ?? 0);
    const subjectsCount = Number(setupCounts?.subjects_count ?? 0);
    const studentsCount = Number(setupCounts?.students_count ?? 0);
    const periodsCount = Number(setupCounts?.periods_count ?? 0);
    const needsSetup =
      !currentYear ||
      groupsCount === 0 ||
      subjectsCount === 0 ||
      studentsCount === 0 ||
      periodsCount === 0;

    res.json({
      academicYearName: currentYear?.name ?? null,
      academicYears: yearRows,
      todayDay,
      slots,
      unpaidInvoicesCount: unpaidInvoiceRows.length,
      latestUnpaidInvoice: unpaidInvoiceRows[0] ?? null,
      setupStatus: {
        groupsCount,
        subjectsCount,
        studentsCount,
        periodsCount,
        needsSetup,
      },
    } satisfies EduPageLiveBarResponseDto);
  } catch (error) {
    next(error);
  }
});

// 2. Teacher Substitutions (الحصص البديلة)
edupageRouter.get('/substitutions', async (req, res, next) => {
  try {
    const db = dbProvider();
    const authUser = req.authUser!;
    const { groupIds } = await getScopedStudentIds(db, authUser.id, authUser.role);
    const scopeWhere =
      authUser.role === 'student' || authUser.role === 'parent'
        ? groupIds.length > 0
          ? inArray(teacherSubstitutions.groupId, groupIds)
          : sql`false`
        : undefined;

    const absentTeachers = alias(teachers, 'absent_teachers');
    const subTeachers = alias(teachers, 'sub_teachers');
    const absentUsers = alias(users, 'absent_users');
    const subUsers = alias(users, 'sub_users');

    const rows = await db
      .select({
        id: teacherSubstitutions.id,
        substitutionDate: teacherSubstitutions.substitutionDate,
        periodId: teacherSubstitutions.periodId,
        periodLabel: periods.label,
        periodLabelAr: periods.labelAr,
        startTime: periods.startTime,
        endTime: periods.endTime,
        groupId: teacherSubstitutions.groupId,
        groupName: groups.name,
        subjectId: teacherSubstitutions.subjectId,
        subjectName: subjects.name,
        subjectNameAr: subjects.nameAr,
        absentTeacherId: teacherSubstitutions.absentTeacherId,
        absentTeacherName: absentUsers.fullName,
        substituteTeacherId: teacherSubstitutions.substituteTeacherId,
        substituteTeacherName: subUsers.fullName,
        roomId: teacherSubstitutions.roomId,
        roomName: rooms.name,
        reason: teacherSubstitutions.reason,
        status: teacherSubstitutions.status,
        createdAt: teacherSubstitutions.createdAt,
      })
      .from(teacherSubstitutions)
      .innerJoin(periods, eq(teacherSubstitutions.periodId, periods.id))
      .innerJoin(groups, eq(teacherSubstitutions.groupId, groups.id))
      .innerJoin(subjects, eq(teacherSubstitutions.subjectId, subjects.id))
      .innerJoin(absentTeachers, eq(teacherSubstitutions.absentTeacherId, absentTeachers.id))
      .innerJoin(absentUsers, eq(absentTeachers.userId, absentUsers.id))
      .innerJoin(subTeachers, eq(teacherSubstitutions.substituteTeacherId, subTeachers.id))
      .innerJoin(subUsers, eq(subTeachers.userId, subUsers.id))
      .leftJoin(rooms, eq(teacherSubstitutions.roomId, rooms.id))
      .where(scopeWhere)
      .orderBy(desc(teacherSubstitutions.substitutionDate), asc(periods.orderIndex))
      .limit(100);

    const items: TeacherSubstitutionDto[] = rows.map((r) => ({
      id: r.id,
      substitutionDate: r.substitutionDate,
      periodId: r.periodId,
      periodLabel: r.periodLabel,
      periodLabelAr: r.periodLabelAr,
      startTime: r.startTime,
      endTime: r.endTime,
      groupId: r.groupId,
      groupName: r.groupName,
      subjectId: r.subjectId,
      subjectName: r.subjectName,
      subjectNameAr: r.subjectNameAr,
      absentTeacherId: r.absentTeacherId,
      absentTeacherName: r.absentTeacherName,
      substituteTeacherId: r.substituteTeacherId,
      substituteTeacherName: r.substituteTeacherName,
      roomId: r.roomId,
      roomName: r.roomName,
      reason: r.reason,
      status: r.status as SubstitutionStatus,
      createdAt: r.createdAt.toISOString(),
    }));

    res.json({ items });
  } catch (error) {
    next(error);
  }
});

edupageRouter.post(
  '/substitutions',
  requireRole('admin'),
  validateRequest({ body: createSubstitutionSchema }),
  async (req, res, next) => {
    try {
      const db = dbProvider();
      const input = createSubstitutionSchema.parse(req.body);
      const [created] = await db
        .insert(teacherSubstitutions)
        .values({
          substitutionDate: input.substitutionDate,
          periodId: input.periodId,
          groupId: input.groupId,
          subjectId: input.subjectId,
          absentTeacherId: input.absentTeacherId,
          substituteTeacherId: input.substituteTeacherId,
          roomId: input.roomId ?? null,
          reason: input.reason ?? null,
          status: input.status,
          createdBy: req.authUser!.id,
        })
        .returning({ id: teacherSubstitutions.id });

      res.status(201).json({ id: created.id, ok: true });
    } catch (error) {
      if (getPgErrorCode(error) === '23503') {
        res.status(400).json({ error: 'Referenced teacher, group, period, or subject does not exist' });
        return;
      }
      next(error);
    }
  },
);

edupageRouter.patch(
  '/substitutions/:id',
  requireRole('admin'),
  validateRequest({ params: idParamSchema, body: updateSubstitutionStatusSchema }),
  async (req, res, next) => {
    try {
      const db = dbProvider();
      const { id } = idParamSchema.parse(req.params);
      const { status } = updateSubstitutionStatusSchema.parse(req.body);

      const [updated] = await db
        .update(teacherSubstitutions)
        .set({ status })
        .where(eq(teacherSubstitutions.id, id))
        .returning({ id: teacherSubstitutions.id, status: teacherSubstitutions.status });

      if (!updated) {
        res.status(404).json({ error: 'Substitution record not found' });
        return;
      }
      res.json({ ok: true, id: updated.id, status: updated.status });
    } catch (error) {
      next(error);
    }
  },
);

// 3. Student Grades (دفتر الدرجات)
edupageRouter.get('/grades', async (req, res, next) => {
  try {
    const db = dbProvider();
    const authUser = req.authUser!;
    const { studentIds } = await getScopedStudentIds(db, authUser.id, authUser.role);

    const scopeWhere = (() => {
      if (authUser.role === 'admin' || authUser.role === 'teacher') return undefined;
      return studentIds.length > 0 ? inArray(studentGrades.studentId, studentIds) : sql`false`;
    })();

    const rows = await db
      .select({
        id: studentGrades.id,
        studentId: studentGrades.studentId,
        studentName: users.fullName,
        studentCode: students.studentCode,
        groupId: students.groupId,
        groupName: groups.name,
        gradeLevel: groups.gradeLevel,
        subjectId: studentGrades.subjectId,
        subjectName: subjects.name,
        subjectNameAr: subjects.nameAr,
        term: studentGrades.term,
        courseworkScore: studentGrades.courseworkScore,
        midtermScore: studentGrades.midtermScore,
        oralLabScore: studentGrades.oralLabScore,
        finalScore: studentGrades.finalScore,
        remarks: studentGrades.remarks,
        updatedAt: studentGrades.updatedAt,
      })
      .from(studentGrades)
      .innerJoin(students, eq(studentGrades.studentId, students.id))
      .innerJoin(users, eq(students.userId, users.id))
      .leftJoin(groups, eq(students.groupId, groups.id))
      .innerJoin(subjects, eq(studentGrades.subjectId, subjects.id))
      .where(scopeWhere)
      .orderBy(asc(users.fullName), asc(subjects.name))
      .limit(200);

    const items: StudentGradeDto[] = rows.map((r) => ({
      id: r.id,
      studentId: r.studentId,
      studentName: r.studentName,
      studentCode: r.studentCode,
      groupId: r.groupId,
      groupName: r.groupName,
      gradeLevel: r.gradeLevel ?? null,
      subjectId: r.subjectId,
      subjectName: r.subjectName,
      subjectNameAr: r.subjectNameAr,
      term: r.term,
      courseworkScore: r.courseworkScore,
      midtermScore: r.midtermScore,
      oralLabScore: r.oralLabScore,
      finalScore: r.finalScore,
      totalScore: r.courseworkScore + r.midtermScore + r.oralLabScore + r.finalScore,
      remarks: r.remarks,
      updatedAt: r.updatedAt.toISOString(),
    }));

    res.json({ items });
  } catch (error) {
    next(error);
  }
});

edupageRouter.get(
  '/grades/analytics',
  validateRequest({ query: studentAnalyticsQuerySchema }),
  async (req, res, next) => {
    try {
      const db = dbProvider();
      const authUser = req.authUser!;
      const filters = studentAnalyticsQuerySchema.parse(req.query);
      const { studentIds, groupIds } = await getScopedStudentIds(db, authUser.id, authUser.role);
      const isStaff = authUser.role === 'admin' || authUser.role === 'teacher';

      const gradeScopeWhere = (() => {
        if (isStaff) return undefined;
        return studentIds.length > 0 ? inArray(studentGrades.studentId, studentIds) : sql`false`;
      })();

      const groupScopeWhere = (() => {
        if (isStaff) return isNull(groups.deletedAt);
        return groupIds.length > 0
          ? and(isNull(groups.deletedAt), inArray(groups.id, groupIds))
          : sql`false`;
      })();

      const studentCountScopeWhere = (() => {
        if (isStaff) return undefined;
        return studentIds.length > 0 ? inArray(students.id, studentIds) : sql`false`;
      })();

      const [groupRows, studentCountRows, gradeRows] = await Promise.all([
        db
          .select({
            id: groups.id,
            name: groups.name,
            gradeLevel: groups.gradeLevel,
          })
          .from(groups)
          .where(groupScopeWhere)
          .orderBy(asc(groups.gradeLevel), asc(groups.name)),
        db
          .select({
            groupId: students.groupId,
            cnt: sql<number>`count(*)::int`,
          })
          .from(students)
          .where(studentCountScopeWhere)
          .groupBy(students.groupId),
        db
          .select({
            studentId: studentGrades.studentId,
            studentName: users.fullName,
            studentCode: students.studentCode,
            groupId: students.groupId,
            groupName: groups.name,
            gradeLevel: groups.gradeLevel,
            term: studentGrades.term,
            courseworkScore: studentGrades.courseworkScore,
            midtermScore: studentGrades.midtermScore,
            oralLabScore: studentGrades.oralLabScore,
            finalScore: studentGrades.finalScore,
          })
          .from(studentGrades)
          .innerJoin(students, eq(studentGrades.studentId, students.id))
          .innerJoin(users, eq(students.userId, users.id))
          .leftJoin(groups, eq(students.groupId, groups.id))
          .where(gradeScopeWhere),
      ]);

      const countByGroupId = new Map<string, number>();
      let unassignedEnrolledCount = 0;
      for (const row of studentCountRows) {
        if (row.groupId) {
          countByGroupId.set(row.groupId, Number(row.cnt ?? 0));
        } else {
          unassignedEnrolledCount = Number(row.cnt ?? 0);
        }
      }

      const analyticsGroups: AnalyticsGroupOptionDto[] = groupRows.map((g) => ({
        id: g.id,
        name: g.name,
        gradeLevel: g.gradeLevel,
        enrolledStudentsCount: countByGroupId.get(g.id) ?? 0,
      }));

      const analytics = computeStudentAnalytics({
        groups: analyticsGroups,
        unassignedEnrolledCount,
        gradeRows: gradeRows.map((r) => ({
          studentId: r.studentId,
          studentName: r.studentName,
          studentCode: r.studentCode,
          groupId: r.groupId,
          groupName: r.groupName,
          gradeLevel: r.gradeLevel,
          term: r.term,
          totalScore: r.courseworkScore + r.midtermScore + r.oralLabScore + r.finalScore,
        })),
        filters: {
          gradeLevel: filters.gradeLevel ?? null,
          groupId: filters.groupId ?? null,
          term: filters.term ?? null,
        },
      });

      res.json(analytics);
    } catch (error) {
      next(error);
    }
  },
);

edupageRouter.post(
  '/grades',
  requireRole('admin', 'teacher'),
  validateRequest({ body: upsertStudentGradeSchema }),
  async (req, res, next) => {
    try {
      const db = dbProvider();
      const input = upsertStudentGradeSchema.parse(req.body);

      const [existing] = await db
        .select({ id: studentGrades.id })
        .from(studentGrades)
        .where(
          and(
            eq(studentGrades.studentId, input.studentId),
            eq(studentGrades.subjectId, input.subjectId),
            eq(studentGrades.term, input.term),
          ),
        )
        .limit(1);

      if (existing) {
        await db
          .update(studentGrades)
          .set({
            courseworkScore: input.courseworkScore,
            midtermScore: input.midtermScore,
            oralLabScore: input.oralLabScore,
            finalScore: input.finalScore,
            remarks: input.remarks ?? null,
            gradedBy: req.authUser!.id,
            updatedAt: new Date(),
          })
          .where(eq(studentGrades.id, existing.id));
        res.json({ ok: true, id: existing.id });
        return;
      }

      const [created] = await db
        .insert(studentGrades)
        .values({
          studentId: input.studentId,
          subjectId: input.subjectId,
          term: input.term,
          courseworkScore: input.courseworkScore,
          midtermScore: input.midtermScore,
          oralLabScore: input.oralLabScore,
          finalScore: input.finalScore,
          remarks: input.remarks ?? null,
          gradedBy: req.authUser!.id,
        })
        .returning({ id: studentGrades.id });

      res.status(201).json({ ok: true, id: created.id });
    } catch (error) {
      if (getPgErrorCode(error) === '23503') {
        res.status(400).json({ error: 'Student or subject not found' });
        return;
      }
      next(error);
    }
  },
);

// 4. School Invoices & Payments (الرسوم والفواتير)
edupageRouter.get('/invoices', async (req, res, next) => {
  try {
    const db = dbProvider();
    const authUser = req.authUser!;
    const { studentIds } = await getScopedStudentIds(db, authUser.id, authUser.role);

    const scopeWhere = (() => {
      if (authUser.role === 'admin') return undefined;
      if (authUser.role === 'teacher') return sql`false`;
      return studentIds.length > 0 ? inArray(schoolInvoices.studentId, studentIds) : sql`false`;
    })();

    const rows = await db
      .select({
        id: schoolInvoices.id,
        invoiceNumber: schoolInvoices.invoiceNumber,
        studentId: schoolInvoices.studentId,
        studentName: users.fullName,
        title: schoolInvoices.title,
        titleAr: schoolInvoices.titleAr,
        amountCents: schoolInvoices.amountCents,
        currency: schoolInvoices.currency,
        dueDate: schoolInvoices.dueDate,
        status: schoolInvoices.status,
        paidAt: schoolInvoices.paidAt,
        createdAt: schoolInvoices.createdAt,
      })
      .from(schoolInvoices)
      .leftJoin(students, eq(schoolInvoices.studentId, students.id))
      .leftJoin(users, eq(students.userId, users.id))
      .where(scopeWhere)
      .orderBy(desc(schoolInvoices.createdAt))
      .limit(100);

    const items: SchoolInvoiceDto[] = rows.map((r) => ({
      id: r.id,
      invoiceNumber: r.invoiceNumber,
      studentId: r.studentId,
      studentName: r.studentName ?? null,
      title: r.title,
      titleAr: r.titleAr,
      amountCents: r.amountCents,
      currency: r.currency,
      dueDate: r.dueDate,
      status: r.status as InvoiceStatus,
      paidAt: r.paidAt ? r.paidAt.toISOString() : null,
      createdAt: r.createdAt.toISOString(),
    }));

    res.json({ items });
  } catch (error) {
    next(error);
  }
});

edupageRouter.post(
  '/invoices',
  requireRole('admin'),
  validateRequest({ body: createSchoolInvoiceSchema }),
  async (req, res, next) => {
    try {
      const db = dbProvider();
      const input = createSchoolInvoiceSchema.parse(req.body);
      const [created] = await db
        .insert(schoolInvoices)
        .values({
          invoiceNumber: input.invoiceNumber,
          studentId: input.studentId ?? null,
          title: input.title,
          titleAr: input.titleAr ?? null,
          amountCents: input.amountCents,
          currency: input.currency,
          dueDate: input.dueDate,
          status: 'unpaid',
        })
        .returning({ id: schoolInvoices.id });

      res.status(201).json({ ok: true, id: created.id });
    } catch (error) {
      if (getPgErrorCode(error) === '23505') {
        res.status(409).json({ error: 'Invoice number already exists' });
        return;
      }
      next(error);
    }
  },
);

edupageRouter.patch(
  '/invoices/:id',
  requireRole('admin'),
  validateRequest({ params: idParamSchema, body: updateInvoiceStatusSchema }),
  async (req, res, next) => {
    try {
      const db = dbProvider();
      const { id } = idParamSchema.parse(req.params);
      const { status } = updateInvoiceStatusSchema.parse(req.body);

      const [updated] = await db
        .update(schoolInvoices)
        .set({
          status,
          paidAt: status === 'paid' ? new Date() : null,
        })
        .where(eq(schoolInvoices.id, id))
        .returning({ id: schoolInvoices.id, status: schoolInvoices.status });

      if (!updated) {
        res.status(404).json({ error: 'Invoice not found' });
        return;
      }
      res.json({ ok: true, id: updated.id, status: updated.status });
    } catch (error) {
      next(error);
    }
  },
);

// 5. Canteen Menu (المقصف المدرسي)
edupageRouter.get('/canteen', async (_req, res, next) => {
  try {
    const db = dbProvider();
    const rows = await db
      .select()
      .from(canteenItems)
      .where(eq(canteenItems.isAvailable, true))
      .orderBy(desc(canteenItems.isDailySpecial), asc(canteenItems.name))
      .limit(100);

    const items: CanteenItemDto[] = rows.map((r) => ({
      id: r.id,
      name: r.name,
      nameAr: r.nameAr,
      description: r.description,
      descriptionAr: r.descriptionAr,
      calories: r.calories,
      priceCents: r.priceCents,
      currency: r.currency,
      isDailySpecial: r.isDailySpecial,
      isAvailable: r.isAvailable,
      createdAt: r.createdAt.toISOString(),
    }));

    res.json({ items });
  } catch (error) {
    next(error);
  }
});

edupageRouter.post(
  '/canteen',
  requireRole('admin'),
  validateRequest({ body: createCanteenItemSchema }),
  async (req, res, next) => {
    try {
      const db = dbProvider();
      const input = createCanteenItemSchema.parse(req.body);
      const [created] = await db
        .insert(canteenItems)
        .values({
          name: input.name,
          nameAr: input.nameAr ?? null,
          description: input.description ?? null,
          descriptionAr: input.descriptionAr ?? null,
          calories: input.calories ?? null,
          priceCents: input.priceCents,
          currency: input.currency,
          isDailySpecial: input.isDailySpecial,
          isAvailable: input.isAvailable,
        })
        .returning({ id: canteenItems.id });

      res.status(201).json({ ok: true, id: created.id });
    } catch (error) {
      next(error);
    }
  },
);

// 6. Student Pick-up Queue (استلام وانصراف الطلاب)
edupageRouter.get('/pickups', async (req, res, next) => {
  try {
    const db = dbProvider();
    const authUser = req.authUser!;
    const { studentIds } = await getScopedStudentIds(db, authUser.id, authUser.role);

    const scopeWhere = (() => {
      if (authUser.role === 'admin' || authUser.role === 'teacher') return undefined;
      return studentIds.length > 0 ? inArray(studentPickups.studentId, studentIds) : sql`false`;
    })();

    const rows = await db
      .select({
        id: studentPickups.id,
        studentId: studentPickups.studentId,
        studentName: users.fullName,
        studentCode: students.studentCode,
        groupName: groups.name,
        pickupDate: studentPickups.pickupDate,
        guardianName: studentPickups.guardianName,
        gateName: studentPickups.gateName,
        status: studentPickups.status,
        updatedAt: studentPickups.updatedAt,
      })
      .from(studentPickups)
      .innerJoin(students, eq(studentPickups.studentId, students.id))
      .innerJoin(users, eq(students.userId, users.id))
      .leftJoin(groups, eq(students.groupId, groups.id))
      .where(scopeWhere)
      .orderBy(desc(studentPickups.pickupDate), desc(studentPickups.updatedAt))
      .limit(100);

    const items: StudentPickupDto[] = rows.map((r) => ({
      id: r.id,
      studentId: r.studentId,
      studentName: r.studentName,
      studentCode: r.studentCode,
      groupName: r.groupName,
      pickupDate: r.pickupDate,
      guardianName: r.guardianName,
      gateName: r.gateName,
      status: r.status as PickupStatus,
      updatedAt: r.updatedAt.toISOString(),
    }));

    res.json({ items });
  } catch (error) {
    next(error);
  }
});

edupageRouter.post(
  '/pickups',
  validateRequest({ body: createStudentPickupSchema }),
  async (req, res, next) => {
    try {
      const db = dbProvider();
      const authUser = req.authUser!;
      const input = createStudentPickupSchema.parse(req.body);

      if (authUser.role === 'student') {
        res.status(403).json({ error: 'Students cannot register pickup entries' });
        return;
      }

      if (authUser.role === 'parent') {
        const { studentIds } = await getScopedStudentIds(db, authUser.id, authUser.role);
        if (!studentIds.includes(input.studentId)) {
          res.status(403).json({ error: 'You may only register pickup for your linked children' });
          return;
        }
      }

      const [created] = await db
        .insert(studentPickups)
        .values({
          studentId: input.studentId,
          pickupDate: input.pickupDate,
          guardianName: input.guardianName,
          gateName: input.gateName,
          status: authUser.role === 'parent' ? 'arrived' : input.status,
          updatedBy: authUser.id,
        })
        .returning({ id: studentPickups.id });

      res.status(201).json({ ok: true, id: created.id });
    } catch (error) {
      if (getPgErrorCode(error) === '23503') {
        res.status(400).json({ error: 'Student not found' });
        return;
      }
      next(error);
    }
  },
);

edupageRouter.patch(
  '/pickups/:id',
  validateRequest({ params: idParamSchema, body: updatePickupStatusSchema }),
  async (req, res, next) => {
    try {
      const db = dbProvider();
      const authUser = req.authUser!;
      const { id } = idParamSchema.parse(req.params);
      const { status } = updatePickupStatusSchema.parse(req.body);

      if (authUser.role === 'student') {
        res.status(403).json({ error: 'Insufficient permissions' });
        return;
      }

      if (authUser.role === 'parent') {
        const { studentIds } = await getScopedStudentIds(db, authUser.id, authUser.role);
        const [existing] = await db
          .select({ studentId: studentPickups.studentId })
          .from(studentPickups)
          .where(eq(studentPickups.id, id))
          .limit(1);
        if (!existing || !studentIds.includes(existing.studentId) || status !== 'arrived') {
          res.status(403).json({ error: 'Parents can only mark their own child pickup as arrived' });
          return;
        }
      }

      const [updated] = await db
        .update(studentPickups)
        .set({
          status,
          updatedBy: authUser.id,
          updatedAt: new Date(),
        })
        .where(eq(studentPickups.id, id))
        .returning({ id: studentPickups.id, status: studentPickups.status });

      if (!updated) {
        res.status(404).json({ error: 'Pickup record not found' });
        return;
      }
      res.json({ ok: true, id: updated.id, status: updated.status });
    } catch (error) {
      next(error);
    }
  },
);

// 7. Reference options for Admin/Teacher modal forms (students, teachers, subjects, groups, periods, rooms)
edupageRouter.get(
  '/options',
  requireRole('admin', 'teacher'),
  async (_req, res, next) => {
    try {
      const db = dbProvider();
      const [studentRows, teacherRows, subjectRows, groupRows, periodRows, roomRows] =
        await Promise.all([
          db
            .select({
              id: students.id,
              studentCode: students.studentCode,
              fullName: users.fullName,
            })
            .from(students)
            .innerJoin(users, eq(students.userId, users.id))
            .orderBy(asc(users.fullName))
            .limit(200),
          db
            .select({
              id: teachers.id,
              fullName: users.fullName,
              specialization: teachers.specialization,
            })
            .from(teachers)
            .innerJoin(users, eq(teachers.userId, users.id))
            .orderBy(asc(users.fullName))
            .limit(200),
          db
            .select({
              id: subjects.id,
              name: subjects.name,
              nameAr: subjects.nameAr,
            })
            .from(subjects)
            .orderBy(asc(subjects.name))
            .limit(100),
          db
            .select({
              id: groups.id,
              name: groups.name,
            })
            .from(groups)
            .orderBy(asc(groups.name))
            .limit(100),
          db
            .select({
              id: periods.id,
              orderIndex: periods.orderIndex,
              label: periods.label,
              labelAr: periods.labelAr,
              startTime: periods.startTime,
              endTime: periods.endTime,
            })
            .from(periods)
            .orderBy(asc(periods.orderIndex)),
          db
            .select({
              id: rooms.id,
              name: rooms.name,
            })
            .from(rooms)
            .orderBy(asc(rooms.name)),
        ]);

      res.json({
        students: studentRows,
        teachers: teacherRows,
        subjects: subjectRows,
        groups: groupRows,
        periods: periodRows,
        rooms: roomRows,
      });
    } catch (error) {
      next(error);
    }
  },
);

  return edupageRouter;
}

export const edupageRouter = createEdupageRouter();
