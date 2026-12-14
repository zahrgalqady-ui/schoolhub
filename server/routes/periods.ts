import { asc, count, eq } from 'drizzle-orm';
import { Router } from 'express';
import {
  createPeriodSchema,
  idParamSchema,
  paginationQuerySchema,
  updatePeriodSchema,
  type PeriodDto,
} from '../../shared/schemas.ts';
import { getDb } from '../db.ts';
import { getPgErrorCode } from '../lib/pgErrors.ts';
import { requireAuth, requireRole } from '../middleware/auth.ts';
import { requirePermission } from '../middleware/rbac.ts';
import { validateRequest } from '../middleware/validate.ts';
import { periods } from '../schema.ts';

export const periodsRouter = Router();

function toDto(row: typeof periods.$inferSelect): PeriodDto {
  return {
    id: row.id,
    orderIndex: row.orderIndex,
    label: row.label,
    labelAr: row.labelAr,
    startTime: row.startTime,
    endTime: row.endTime,
    isBreak: row.isBreak,
    createdAt: row.createdAt.toISOString(),
  };
}

periodsRouter.use(requireAuth);

periodsRouter.get(
  '/',
  requirePermission('periods.read', { legacyRoles: ['admin', 'teacher', 'student', 'parent'] }),
  validateRequest({ query: paginationQuerySchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const parsed = paginationQuerySchema.parse(req.query);
      const [rows, totalRows] = await Promise.all([
        db
          .select()
          .from(periods)
          .orderBy(asc(periods.orderIndex))
          .limit(parsed.limit)
          .offset(parsed.offset),
        db.select({ total: count() }).from(periods),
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

periodsRouter.post(
  '/',
  requireRole('admin'),
  validateRequest({ body: createPeriodSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const input = createPeriodSchema.parse(req.body);

      const [created] = await db
        .insert(periods)
        .values({
          orderIndex: input.orderIndex,
          label: input.label,
          labelAr: input.labelAr || null,
          startTime: input.startTime,
          endTime: input.endTime,
          isBreak: input.isBreak,
        })
        .returning();

      res.status(201).json({ period: toDto(created) });
    } catch (error) {
      if (getPgErrorCode(error) === '23505') {
        res.status(409).json({ error: 'A period with this order number already exists' });
        return;
      }
      next(error);
    }
  },
);

periodsRouter.patch(
  '/:id',
  requireRole('admin'),
  validateRequest({ params: idParamSchema, body: updatePeriodSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const { id } = idParamSchema.parse(req.params);
      const input = updatePeriodSchema.parse(req.body);

      const [existing] = await db.select().from(periods).where(eq(periods.id, id)).limit(1);
      if (!existing) {
        res.status(404).json({ error: 'Period not found' });
        return;
      }

      const nextStartTime = input.startTime ?? existing.startTime;
      const nextEndTime = input.endTime ?? existing.endTime;
      if (nextEndTime <= nextStartTime) {
        res.status(400).json({ error: 'End time must be after start time' });
        return;
      }

      const [updated] = await db
        .update(periods)
        .set({
          orderIndex: input.orderIndex ?? existing.orderIndex,
          label: input.label ?? existing.label,
          labelAr: input.labelAr !== undefined ? input.labelAr || null : existing.labelAr,
          startTime: nextStartTime,
          endTime: nextEndTime,
          isBreak: input.isBreak ?? existing.isBreak,
        })
        .where(eq(periods.id, id))
        .returning();

      res.json({ period: toDto(updated) });
    } catch (error) {
      if (getPgErrorCode(error) === '23505') {
        res.status(409).json({ error: 'A period with this order number already exists' });
        return;
      }
      next(error);
    }
  },
);

periodsRouter.delete(
  '/:id',
  requireRole('admin'),
  validateRequest({ params: idParamSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const { id } = idParamSchema.parse(req.params);

      const [deleted] = await db
        .delete(periods)
        .where(eq(periods.id, id))
        .returning({ id: periods.id });

      if (!deleted) {
        res.status(404).json({ error: 'Period not found' });
        return;
      }

      res.json({ ok: true, id: deleted.id });
    } catch (error) {
      if (getPgErrorCode(error) === '23503') {
        res.status(409).json({
          error: 'Cannot delete this period while it is referenced by timetable entries',
        });
        return;
      }
      next(error);
    }
  },
);
