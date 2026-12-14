import { asc, count, eq } from 'drizzle-orm';
import { Router } from 'express';
import {
  createSubjectSchema,
  idParamSchema,
  paginationQuerySchema,
  updateSubjectSchema,
  type SubjectDto,
} from '../../shared/schemas.ts';
import { getDb } from '../db.ts';
import { getPgErrorCode } from '../lib/pgErrors.ts';
import { requireAuth, requireRole } from '../middleware/auth.ts';
import { requirePermission } from '../middleware/rbac.ts';
import { validateRequest } from '../middleware/validate.ts';
import { subjects } from '../schema.ts';

export const subjectsRouter = Router();

function toDto(row: typeof subjects.$inferSelect): SubjectDto {
  return {
    id: row.id,
    name: row.name,
    nameAr: row.nameAr,
    code: row.code,
    color: row.color,
    createdAt: row.createdAt.toISOString(),
  };
}

subjectsRouter.use(requireAuth);

subjectsRouter.get(
  '/',
  requirePermission('subjects.read', { legacyRoles: ['admin', 'teacher', 'student', 'parent'] }),
  validateRequest({ query: paginationQuerySchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const parsed = paginationQuerySchema.parse(req.query);
      const [rows, totalRows] = await Promise.all([
        db
          .select()
          .from(subjects)
          .orderBy(asc(subjects.name))
          .limit(parsed.limit)
          .offset(parsed.offset),
        db.select({ total: count() }).from(subjects),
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

subjectsRouter.post(
  '/',
  requireRole('admin'),
  validateRequest({ body: createSubjectSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const input = createSubjectSchema.parse(req.body);

      const [created] = await db
        .insert(subjects)
        .values({
          name: input.name,
          nameAr: input.nameAr || null,
          code: input.code.toUpperCase(),
          color: input.color,
        })
        .returning();

      res.status(201).json({ subject: toDto(created) });
    } catch (error) {
      if (getPgErrorCode(error) === '23505') {
        res.status(409).json({ error: 'Subject code already exists' });
        return;
      }
      next(error);
    }
  },
);

subjectsRouter.patch(
  '/:id',
  requireRole('admin'),
  validateRequest({ params: idParamSchema, body: updateSubjectSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const { id } = idParamSchema.parse(req.params);
      const input = updateSubjectSchema.parse(req.body);

      const [existing] = await db.select().from(subjects).where(eq(subjects.id, id)).limit(1);
      if (!existing) {
        res.status(404).json({ error: 'Subject not found' });
        return;
      }

      const [updated] = await db
        .update(subjects)
        .set({
          name: input.name ?? existing.name,
          nameAr: input.nameAr !== undefined ? input.nameAr || null : existing.nameAr,
          code: input.code ? input.code.toUpperCase() : existing.code,
          color: input.color ?? existing.color,
        })
        .where(eq(subjects.id, id))
        .returning();

      res.json({ subject: toDto(updated) });
    } catch (error) {
      if (getPgErrorCode(error) === '23505') {
        res.status(409).json({ error: 'Subject code already exists' });
        return;
      }
      next(error);
    }
  },
);

subjectsRouter.delete(
  '/:id',
  requireRole('admin'),
  validateRequest({ params: idParamSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const { id } = idParamSchema.parse(req.params);

      const [deleted] = await db
        .delete(subjects)
        .where(eq(subjects.id, id))
        .returning({ id: subjects.id });

      if (!deleted) {
        res.status(404).json({ error: 'Subject not found' });
        return;
      }

      res.json({ ok: true, id: deleted.id });
    } catch (error) {
      if (getPgErrorCode(error) === '23503') {
        res.status(409).json({
          error: 'Cannot delete this subject while it is used in timetable entries or lessons',
        });
        return;
      }
      next(error);
    }
  },
);
