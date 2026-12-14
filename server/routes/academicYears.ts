import { asc, count, desc, eq } from 'drizzle-orm';
import { Router } from 'express';
import {
  createAcademicYearSchema,
  idParamSchema,
  paginationQuerySchema,
  updateAcademicYearSchema,
  WEEK_DAYS,
  type AcademicYearDto,
  type WeekDay,
} from '../../shared/schemas.ts';
import { getDb } from '../db.ts';
import { getPgErrorCode } from '../lib/pgErrors.ts';
import { requireAuth, requireRole } from '../middleware/auth.ts';
import { requirePermission } from '../middleware/rbac.ts';
import { validateRequest } from '../middleware/validate.ts';
import { academicYears } from '../schema.ts';

export const academicYearsRouter = Router();

function toWeekDays(raw: unknown): WeekDay[] {
  if (!Array.isArray(raw)) {
    return ['sun', 'mon', 'tue', 'wed', 'thu'];
  }
  return raw.filter((day): day is WeekDay =>
    typeof day === 'string' && (WEEK_DAYS as readonly string[]).includes(day),
  );
}

function toDto(row: typeof academicYears.$inferSelect): AcademicYearDto {
  return {
    id: row.id,
    name: row.name,
    startDate: row.startDate,
    endDate: row.endDate,
    isCurrent: row.isCurrent,
    weekDays: toWeekDays(row.weekDays),
    createdAt: row.createdAt.toISOString(),
  };
}

academicYearsRouter.use(requireAuth);

academicYearsRouter.get(
  '/',
  requirePermission('academic_years.read', {
    legacyRoles: ['admin', 'teacher', 'student', 'parent'],
  }),
  validateRequest({ query: paginationQuerySchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const parsed = paginationQuerySchema.parse(req.query);
      const [rows, totalRows] = await Promise.all([
        db
          .select()
          .from(academicYears)
          .orderBy(desc(academicYears.isCurrent), asc(academicYears.startDate))
          .limit(parsed.limit)
          .offset(parsed.offset),
        db.select({ total: count() }).from(academicYears),
      ]);

      res.json({
        items: rows.map(toDto),
        total: Number(totalRows[0]?.total ?? 0),
        limit: parsed.limit,
        offset: parsed.offset,
      });
    } catch (error) {
      next(error);
    }
  },
);

academicYearsRouter.post(
  '/',
  requireRole('admin'),
  validateRequest({ body: createAcademicYearSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const input = createAcademicYearSchema.parse(req.body);

      const created = await db.transaction(async (tx) => {
        if (input.isCurrent) {
          await tx.update(academicYears).set({ isCurrent: false }).where(eq(academicYears.isCurrent, true));
        }

        const [inserted] = await tx
          .insert(academicYears)
          .values({
            name: input.name,
            startDate: input.startDate,
            endDate: input.endDate,
            isCurrent: input.isCurrent,
            weekDays: input.weekDays,
          })
          .returning();

        return inserted;
      });

      res.status(201).json({ academicYear: toDto(created) });
    } catch (error) {
      if (getPgErrorCode(error) === '23505') {
        res.status(409).json({ error: 'An academic year with this name already exists' });
        return;
      }
      next(error);
    }
  },
);

academicYearsRouter.patch(
  '/:id',
  requireRole('admin'),
  validateRequest({ params: idParamSchema, body: updateAcademicYearSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const { id } = idParamSchema.parse(req.params);
      const input = updateAcademicYearSchema.parse(req.body);

      const [existing] = await db
        .select()
        .from(academicYears)
        .where(eq(academicYears.id, id))
        .limit(1);

      if (!existing) {
        res.status(404).json({ error: 'Academic year not found' });
        return;
      }

      const nextStartDate = input.startDate ?? existing.startDate;
      const nextEndDate = input.endDate ?? existing.endDate;
      if (nextEndDate <= nextStartDate) {
        res.status(400).json({ error: 'End date must be after start date' });
        return;
      }

      const updated = await db.transaction(async (tx) => {
        if (input.isCurrent === true) {
          await tx.update(academicYears).set({ isCurrent: false }).where(eq(academicYears.isCurrent, true));
        }

        const [row] = await tx
          .update(academicYears)
          .set({
            name: input.name ?? existing.name,
            startDate: nextStartDate,
            endDate: nextEndDate,
            isCurrent: input.isCurrent ?? existing.isCurrent,
            weekDays: input.weekDays ?? toWeekDays(existing.weekDays),
          })
          .where(eq(academicYears.id, id))
          .returning();

        return row;
      });

      res.json({ academicYear: toDto(updated) });
    } catch (error) {
      if (getPgErrorCode(error) === '23505') {
        res.status(409).json({ error: 'An academic year with this name already exists' });
        return;
      }
      next(error);
    }
  },
);

academicYearsRouter.delete(
  '/:id',
  requireRole('admin'),
  validateRequest({ params: idParamSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const { id } = idParamSchema.parse(req.params);

      const [deleted] = await db
        .delete(academicYears)
        .where(eq(academicYears.id, id))
        .returning({ id: academicYears.id });

      if (!deleted) {
        res.status(404).json({ error: 'Academic year not found' });
        return;
      }

      res.json({ ok: true, id: deleted.id });
    } catch (error) {
      if (getPgErrorCode(error) === '23503') {
        res.status(409).json({ error: 'Academic year is referenced by existing groups' });
        return;
      }
      next(error);
    }
  },
);
