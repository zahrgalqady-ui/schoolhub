import { and, asc, count, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';
import {
  assignGroupStudentsSchema,
  createGroupSchema,
  idParamSchema,
  paginationQuerySchema,
  updateGroupSchema,
  type GroupDto,
  type GroupStudentDto,
} from '../../shared/schemas.ts';
import { getDb } from '../db.ts';
import { getPgErrorCode } from '../lib/pgErrors.ts';
import { requireAuth, requireRole } from '../middleware/auth.ts';
import { validateRequest } from '../middleware/validate.ts';
import { academicYears, groups, students, users } from '../schema.ts';

export const groupsRouter = Router();

const listGroupsQuerySchema = paginationQuerySchema.extend({
  academicYear: z.string().trim().max(32).optional(),
});

groupsRouter.use(requireAuth);

groupsRouter.get(
  '/',
  validateRequest({ query: listGroupsQuerySchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const parsed = listGroupsQuerySchema.parse(req.query);
      const whereClause = parsed.academicYear
        ? and(eq(groups.academicYear, parsed.academicYear), isNull(groups.deletedAt))
        : isNull(groups.deletedAt);

      const [groupRows, totalRows] = await Promise.all([
        db
          .select()
          .from(groups)
          .where(whereClause)
          .orderBy(asc(groups.gradeLevel), asc(groups.name))
          .limit(parsed.limit)
          .offset(parsed.offset),
        db.select({ total: count() }).from(groups).where(whereClause),
      ]);

      const groupIds = groupRows.map((g) => g.id);
      const countMap = new Map<string, number>();

      if (groupIds.length > 0) {
        const studentCountRows = await db
          .select({
            groupId: students.groupId,
            studentCount: count(),
          })
          .from(students)
          .where(inArray(students.groupId, groupIds))
          .groupBy(students.groupId);

        for (const row of studentCountRows) {
          if (row.groupId) {
            countMap.set(row.groupId, Number(row.studentCount));
          }
        }
      }

      const items: GroupDto[] = groupRows.map((row) => ({
        id: row.id,
        name: row.name,
        gradeLevel: row.gradeLevel,
        academicYearId: row.academicYearId,
        academicYear: row.academicYear,
        studentCount: countMap.get(row.id) ?? 0,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      }));

      res.json({
        items,
        total: Number(totalRows[0]?.total ?? 0),
        limit: parsed.limit,
        offset: parsed.offset,
      });
    } catch (error) {
      next(error);
    }
  },
);

groupsRouter.post(
  '/',
  requireRole('admin'),
  validateRequest({ body: createGroupSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const input = createGroupSchema.parse(req.body);

      let resolvedYearName = input.academicYear;
      if (input.academicYearId) {
        const [yearRow] = await db
          .select({ id: academicYears.id, name: academicYears.name })
          .from(academicYears)
          .where(eq(academicYears.id, input.academicYearId))
          .limit(1);
        if (!yearRow) {
          res.status(400).json({ error: 'Selected academic year does not exist' });
          return;
        }
        resolvedYearName = yearRow.name;
      }

      const [created] = await db
        .insert(groups)
        .values({
          name: input.name,
          gradeLevel: input.gradeLevel,
          academicYearId: input.academicYearId ?? null,
          academicYear: resolvedYearName,
        })
        .returning();

      const dto: GroupDto = {
        id: created.id,
        name: created.name,
        gradeLevel: created.gradeLevel,
        academicYearId: created.academicYearId,
        academicYear: created.academicYear,
        studentCount: 0,
        createdAt: created.createdAt.toISOString(),
        updatedAt: created.updatedAt.toISOString(),
      };

      res.status(201).json({ group: dto });
    } catch (error) {
      if (getPgErrorCode(error) === '23505') {
        res.status(409).json({ error: 'A group with this name already exists in this academic year' });
        return;
      }
      next(error);
    }
  },
);

groupsRouter.patch(
  '/:id',
  requireRole('admin'),
  validateRequest({ params: idParamSchema, body: updateGroupSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const { id } = idParamSchema.parse(req.params);
      const input = updateGroupSchema.parse(req.body);

      const [existing] = await db
        .select()
        .from(groups)
        .where(and(eq(groups.id, id), isNull(groups.deletedAt)))
        .limit(1);
      if (!existing) {
        res.status(404).json({ error: 'Group not found' });
        return;
      }

      let nextAcademicYearId =
        input.academicYearId !== undefined ? input.academicYearId : existing.academicYearId;
      let nextAcademicYear = input.academicYear ?? existing.academicYear;

      if (input.academicYearId) {
        const [yearRow] = await db
          .select({ id: academicYears.id, name: academicYears.name })
          .from(academicYears)
          .where(eq(academicYears.id, input.academicYearId))
          .limit(1);
        if (!yearRow) {
          res.status(400).json({ error: 'Selected academic year does not exist' });
          return;
        }
        nextAcademicYearId = yearRow.id;
        nextAcademicYear = yearRow.name;
      }

      const [updated] = await db
        .update(groups)
        .set({
          name: input.name ?? existing.name,
          gradeLevel: input.gradeLevel ?? existing.gradeLevel,
          academicYearId: nextAcademicYearId,
          academicYear: nextAcademicYear,
          version: sql`${groups.version} + 1`,
          updatedAt: new Date(),
        })
        .where(and(eq(groups.id, id), isNull(groups.deletedAt)))
        .returning();

      if (!updated) {
        res.status(404).json({ error: 'Group not found' });
        return;
      }

      const [{ studentCount }] = await db
        .select({ studentCount: count() })
        .from(students)
        .where(eq(students.groupId, id));

      res.json({
        group: {
          id: updated.id,
          name: updated.name,
          gradeLevel: updated.gradeLevel,
          academicYearId: updated.academicYearId,
          academicYear: updated.academicYear,
          studentCount: Number(studentCount ?? 0),
          createdAt: updated.createdAt.toISOString(),
          updatedAt: updated.updatedAt.toISOString(),
        } satisfies GroupDto,
      });
    } catch (error) {
      if (getPgErrorCode(error) === '23505') {
        res.status(409).json({ error: 'A group with this name already exists in this academic year' });
        return;
      }
      next(error);
    }
  },
);

groupsRouter.delete(
  '/:id',
  requireRole('admin'),
  validateRequest({ params: idParamSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const { id } = idParamSchema.parse(req.params);

      // Soft-delete tombstone preserves deletion visibility for offline sync clients
      const now = new Date();
      const [deleted] = await db
        .update(groups)
        .set({
          deletedAt: now,
          version: sql`${groups.version} + 1`,
          updatedAt: now,
        })
        .where(and(eq(groups.id, id), isNull(groups.deletedAt)))
        .returning({ id: groups.id });

      if (!deleted) {
        res.status(404).json({ error: 'Group not found' });
        return;
      }

      res.json({ ok: true, id: deleted.id });
    } catch (error) {
      if (getPgErrorCode(error) === '23503') {
        res.status(409).json({
          error: 'Cannot delete this group while it has scheduled timetable entries or lessons',
        });
        return;
      }
      next(error);
    }
  },
);

groupsRouter.get(
  '/:id/students',
  requireRole('admin', 'teacher'),
  validateRequest({ params: idParamSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const { id } = idParamSchema.parse(req.params);

      const [group] = await db
        .select({ id: groups.id, name: groups.name })
        .from(groups)
        .where(and(eq(groups.id, id), isNull(groups.deletedAt)))
        .limit(1);

      if (!group) {
        res.status(404).json({ error: 'Group not found' });
        return;
      }

      const rows = await db
        .select({
          id: students.id,
          userId: students.userId,
          groupId: students.groupId,
          studentCode: students.studentCode,
          dateOfBirth: students.dateOfBirth,
          fullName: users.fullName,
          username: users.username,
          email: users.email,
          isActive: users.isActive,
        })
        .from(students)
        .innerJoin(users, eq(students.userId, users.id))
        .where(eq(students.groupId, id))
        .orderBy(asc(users.fullName));

      const items: GroupStudentDto[] = rows.map((row) => ({
        ...row,
        groupName: group.name,
      }));

      res.json({ items });
    } catch (error) {
      next(error);
    }
  },
);

groupsRouter.put(
  '/:id/students',
  requireRole('admin'),
  validateRequest({ params: idParamSchema, body: assignGroupStudentsSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const { id } = idParamSchema.parse(req.params);
      const { studentIds } = assignGroupStudentsSchema.parse(req.body);
      const uniqueIds = Array.from(new Set(studentIds));

      const [group] = await db
        .select({ id: groups.id })
        .from(groups)
        .where(and(eq(groups.id, id), isNull(groups.deletedAt)))
        .limit(1);

      if (!group) {
        res.status(404).json({ error: 'Group not found' });
        return;
      }

      if (uniqueIds.length > 0) {
        const foundStudents = await db
          .select({ id: students.id })
          .from(students)
          .where(inArray(students.id, uniqueIds));
        if (foundStudents.length !== uniqueIds.length) {
          res.status(400).json({ error: 'One or more student IDs were not found' });
          return;
        }
      }

      await db.transaction(async (tx) => {
        if (uniqueIds.length === 0) {
          await tx.update(students).set({ groupId: null }).where(eq(students.groupId, id));
        } else {
          await tx
            .update(students)
            .set({ groupId: null })
            .where(and(eq(students.groupId, id), notInArray(students.id, uniqueIds)));

          await tx
            .update(students)
            .set({ groupId: id })
            .where(inArray(students.id, uniqueIds));
        }
      });

      res.json({ ok: true, groupId: id, studentCount: uniqueIds.length });
    } catch (error) {
      next(error);
    }
  },
);
