import { and, count, desc, eq } from 'drizzle-orm';
import { Router } from 'express';
import {
  idParamSchema,
  listNotificationsQuerySchema,
  type NotificationDto,
  type NotificationsResponseDto,
} from '../../shared/schemas.ts';
import { getDb } from '../db.ts';
import { requireAuth } from '../middleware/auth.ts';
import { validateRequest } from '../middleware/validate.ts';
import { notifications } from '../schema.ts';

export const notificationsRouter = Router();

notificationsRouter.use(requireAuth);

notificationsRouter.get(
  '/',
  validateRequest({ query: listNotificationsQuerySchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const authUser = req.authUser!;
      const query = listNotificationsQuerySchema.parse(req.query);

      const conditions = [eq(notifications.userId, authUser.id)];
      if (query.unreadOnly === 'true') {
        conditions.push(eq(notifications.isRead, false));
      }
      const whereClause = and(...conditions);

      const [rows, totalRows, unreadRows] = await Promise.all([
        db
          .select()
          .from(notifications)
          .where(whereClause)
          .orderBy(desc(notifications.createdAt))
          .limit(query.limit)
          .offset(query.offset),
        db.select({ total: count() }).from(notifications).where(whereClause),
        db
          .select({ total: count() })
          .from(notifications)
          .where(and(eq(notifications.userId, authUser.id), eq(notifications.isRead, false))),
      ]);

      const items: NotificationDto[] = rows.map((row) => ({
        id: row.id,
        type: row.type,
        title: row.title,
        body: row.body,
        link: row.link,
        isRead: row.isRead,
        createdAt: row.createdAt.toISOString(),
      }));

      res.json({
        items,
        total: Number(totalRows[0]?.total ?? 0),
        unreadCount: Number(unreadRows[0]?.total ?? 0),
      } satisfies NotificationsResponseDto);
    } catch (error) {
      next(error);
    }
  },
);

notificationsRouter.post('/read-all', async (req, res, next) => {
  try {
    const db = getDb();
    const authUser = req.authUser!;

    await db
      .update(notifications)
      .set({ isRead: true })
      .where(and(eq(notifications.userId, authUser.id), eq(notifications.isRead, false)));

    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

notificationsRouter.patch(
  '/:id/read',
  validateRequest({ params: idParamSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const authUser = req.authUser!;
      const { id } = idParamSchema.parse(req.params);

      const [existing] = await db
        .select({ id: notifications.id, userId: notifications.userId, isRead: notifications.isRead })
        .from(notifications)
        .where(eq(notifications.id, id))
        .limit(1);

      if (!existing) {
        res.status(404).json({ error: 'Notification not found' });
        return;
      }

      if (existing.userId !== authUser.id) {
        res.status(403).json({ error: 'Access denied for this notification' });
        return;
      }

      if (!existing.isRead) {
        await db.update(notifications).set({ isRead: true }).where(eq(notifications.id, id));
      }

      res.json({ ok: true, id });
    } catch (error) {
      next(error);
    }
  },
);
