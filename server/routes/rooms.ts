import { asc, count, eq } from 'drizzle-orm';
import { Router } from 'express';
import {
  createRoomSchema,
  idParamSchema,
  paginationQuerySchema,
  updateRoomSchema,
  type RoomDto,
} from '../../shared/schemas.ts';
import { getDb } from '../db.ts';
import { getPgErrorCode } from '../lib/pgErrors.ts';
import { requireAuth, requireRole } from '../middleware/auth.ts';
import { requirePermission } from '../middleware/rbac.ts';
import { validateRequest } from '../middleware/validate.ts';
import { rooms } from '../schema.ts';

export const roomsRouter = Router();

function toDto(row: typeof rooms.$inferSelect): RoomDto {
  return {
    id: row.id,
    name: row.name,
    building: row.building,
    capacity: row.capacity,
    createdAt: row.createdAt.toISOString(),
  };
}

roomsRouter.use(requireAuth);

roomsRouter.get(
  '/',
  requirePermission('rooms.read', { legacyRoles: ['admin', 'teacher'] }),
  requireRole('admin', 'teacher'),
  validateRequest({ query: paginationQuerySchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const parsed = paginationQuerySchema.parse(req.query);
      const [rows, totalRows] = await Promise.all([
        db
          .select()
          .from(rooms)
          .orderBy(asc(rooms.name))
          .limit(parsed.limit)
          .offset(parsed.offset),
        db.select({ total: count() }).from(rooms),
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

roomsRouter.post(
  '/',
  requireRole('admin'),
  validateRequest({ body: createRoomSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const input = createRoomSchema.parse(req.body);

      const [created] = await db
        .insert(rooms)
        .values({
          name: input.name,
          building: input.building || null,
          capacity: input.capacity,
        })
        .returning();

      res.status(201).json({ room: toDto(created) });
    } catch (error) {
      if (getPgErrorCode(error) === '23505') {
        res.status(409).json({ error: 'Room name already exists' });
        return;
      }
      next(error);
    }
  },
);

roomsRouter.patch(
  '/:id',
  requireRole('admin'),
  validateRequest({ params: idParamSchema, body: updateRoomSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const { id } = idParamSchema.parse(req.params);
      const input = updateRoomSchema.parse(req.body);

      const [existing] = await db.select().from(rooms).where(eq(rooms.id, id)).limit(1);
      if (!existing) {
        res.status(404).json({ error: 'Room not found' });
        return;
      }

      const [updated] = await db
        .update(rooms)
        .set({
          name: input.name ?? existing.name,
          building: input.building !== undefined ? input.building || null : existing.building,
          capacity: input.capacity ?? existing.capacity,
        })
        .where(eq(rooms.id, id))
        .returning();

      res.json({ room: toDto(updated) });
    } catch (error) {
      if (getPgErrorCode(error) === '23505') {
        res.status(409).json({ error: 'Room name already exists' });
        return;
      }
      next(error);
    }
  },
);

roomsRouter.delete(
  '/:id',
  requireRole('admin'),
  validateRequest({ params: idParamSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const { id } = idParamSchema.parse(req.params);

      const [deleted] = await db
        .delete(rooms)
        .where(eq(rooms.id, id))
        .returning({ id: rooms.id });

      if (!deleted) {
        res.status(404).json({ error: 'Room not found' });
        return;
      }

      res.json({ ok: true, id: deleted.id });
    } catch (error) {
      if (getPgErrorCode(error) === '23503') {
        res.status(409).json({
          error: 'Cannot delete this room while it is scheduled in the timetable',
        });
        return;
      }
      next(error);
    }
  },
);
