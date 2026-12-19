import { and, asc, count, desc, eq, inArray, ne } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { Router } from 'express';
import {
  idParamSchema,
  listMessagesQuerySchema,
  sendBroadcastMessageSchema,
  sendMessageSchema,
  type BroadcastMessageResponseDto,
  type MessageBroadcastAudience,
  type MessageDto,
  type MessageRecipientDto,
  type MessagesListResponseDto,
  type UserRole,
} from '../../shared/schemas.ts';
import { getDb, type AppDatabase } from '../db.ts';
import { requireAuth, requireRole } from '../middleware/auth.ts';
import { validateRequest } from '../middleware/validate.ts';
import { messages, notifications, roles, users } from '../schema.ts';

export const messagesRouter = Router();

messagesRouter.use(requireAuth);

async function fetchEnrichedMessage(
  db: AppDatabase,
  messageId: string,
): Promise<MessageDto | null> {
  const senderUser = alias(users, 'sender_user');
  const senderRole = alias(roles, 'sender_role');
  const recipientUser = alias(users, 'recipient_user');
  const recipientRole = alias(roles, 'recipient_role');

  const [row] = await db
    .select({
      id: messages.id,
      senderId: messages.senderId,
      senderName: senderUser.fullName,
      senderRole: senderRole.name,
      recipientId: messages.recipientId,
      recipientName: recipientUser.fullName,
      recipientRole: recipientRole.name,
      subject: messages.subject,
      body: messages.body,
      isRead: messages.isRead,
      readAt: messages.readAt,
      createdAt: messages.createdAt,
    })
    .from(messages)
    .innerJoin(senderUser, eq(messages.senderId, senderUser.id))
    .innerJoin(senderRole, eq(senderUser.roleId, senderRole.id))
    .innerJoin(recipientUser, eq(messages.recipientId, recipientUser.id))
    .innerJoin(recipientRole, eq(recipientUser.roleId, recipientRole.id))
    .where(eq(messages.id, messageId))
    .limit(1);

  if (!row) return null;

  return {
    id: row.id,
    senderId: row.senderId,
    senderName: row.senderName,
    senderRole: row.senderRole as UserRole,
    recipientId: row.recipientId,
    recipientName: row.recipientName,
    recipientRole: row.recipientRole as UserRole,
    subject: row.subject,
    body: row.body,
    isRead: row.isRead,
    readAt: row.readAt ? row.readAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

messagesRouter.get('/recipients', async (req, res, next) => {
  try {
    const db = getDb();
    const authUser = req.authUser!;

    const allowedTargetRoles: UserRole[] =
      authUser.role === 'admin' || authUser.role === 'teacher'
        ? ['admin', 'teacher', 'student', 'parent']
        : ['admin', 'teacher'];

    const rows = await db
      .select({
        id: users.id,
        fullName: users.fullName,
        username: users.username,
        email: users.email,
        role: roles.name,
      })
      .from(users)
      .innerJoin(roles, eq(users.roleId, roles.id))
      .where(
        and(
          eq(users.isActive, true),
          ne(users.id, authUser.id),
          inArray(roles.name, allowedTargetRoles),
        ),
      )
      .orderBy(asc(roles.name), asc(users.fullName))
      .limit(1000);

    const items: MessageRecipientDto[] = rows.map((row) => ({
      id: row.id,
      fullName: row.fullName,
      username: row.username,
      email: row.email,
      role: row.role as UserRole,
    }));

    res.json({ items });
  } catch (error) {
    next(error);
  }
});

messagesRouter.get(
  '/',
  validateRequest({ query: listMessagesQuerySchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const authUser = req.authUser!;
      const query = listMessagesQuerySchema.parse(req.query);

      const senderUser = alias(users, 'sender_user');
      const senderRole = alias(roles, 'sender_role');
      const recipientUser = alias(users, 'recipient_user');
      const recipientRole = alias(roles, 'recipient_role');

      const folderCondition =
        query.folder === 'sent'
          ? eq(messages.senderId, authUser.id)
          : eq(messages.recipientId, authUser.id);

      const [rows, totalRows, unreadRows] = await Promise.all([
        db
          .select({
            id: messages.id,
            senderId: messages.senderId,
            senderName: senderUser.fullName,
            senderRole: senderRole.name,
            recipientId: messages.recipientId,
            recipientName: recipientUser.fullName,
            recipientRole: recipientRole.name,
            subject: messages.subject,
            body: messages.body,
            isRead: messages.isRead,
            readAt: messages.readAt,
            createdAt: messages.createdAt,
          })
          .from(messages)
          .innerJoin(senderUser, eq(messages.senderId, senderUser.id))
          .innerJoin(senderRole, eq(senderUser.roleId, senderRole.id))
          .innerJoin(recipientUser, eq(messages.recipientId, recipientUser.id))
          .innerJoin(recipientRole, eq(recipientUser.roleId, recipientRole.id))
          .where(folderCondition)
          .orderBy(desc(messages.createdAt))
          .limit(query.limit)
          .offset(query.offset),
        db.select({ total: count() }).from(messages).where(folderCondition),
        db
          .select({ total: count() })
          .from(messages)
          .where(and(eq(messages.recipientId, authUser.id), eq(messages.isRead, false))),
      ]);

      const items: MessageDto[] = rows.map((row) => ({
        id: row.id,
        senderId: row.senderId,
        senderName: row.senderName,
        senderRole: row.senderRole as UserRole,
        recipientId: row.recipientId,
        recipientName: row.recipientName,
        recipientRole: row.recipientRole as UserRole,
        subject: row.subject,
        body: row.body,
        isRead: row.isRead,
        readAt: row.readAt ? row.readAt.toISOString() : null,
        createdAt: row.createdAt.toISOString(),
      }));

      res.json({
        items,
        total: Number(totalRows[0]?.total ?? 0),
        unreadCount: Number(unreadRows[0]?.total ?? 0),
        limit: query.limit,
        offset: query.offset,
      } satisfies MessagesListResponseDto);
    } catch (error) {
      next(error);
    }
  },
);

messagesRouter.post(
  '/',
  validateRequest({ body: sendMessageSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const authUser = req.authUser!;
      const input = sendMessageSchema.parse(req.body);

      if (input.recipientId === authUser.id) {
        res.status(400).json({ error: 'Cannot send a message to yourself' });
        return;
      }

      const [recipientRow] = await db
        .select({
          id: users.id,
          isActive: users.isActive,
          roleName: roles.name,
        })
        .from(users)
        .innerJoin(roles, eq(users.roleId, roles.id))
        .where(eq(users.id, input.recipientId))
        .limit(1);

      if (!recipientRow || !recipientRow.isActive) {
        res.status(404).json({ error: 'Recipient user not found or inactive' });
        return;
      }

      if (
        (authUser.role === 'student' || authUser.role === 'parent') &&
        recipientRow.roleName !== 'admin' &&
        recipientRow.roleName !== 'teacher'
      ) {
        res.status(403).json({
          error: 'Students and parents may only message teachers or administrators',
        });
        return;
      }

      const createdId = await db.transaction(async (tx) => {
        const [inserted] = await tx
          .insert(messages)
          .values({
            senderId: authUser.id,
            recipientId: input.recipientId,
            subject: input.subject,
            body: input.body,
            isRead: false,
          })
          .returning({ id: messages.id });

        await tx.insert(notifications).values({
          userId: input.recipientId,
          type: 'message',
          title: input.subject,
          body: `${authUser.fullName}: ${input.body.slice(0, 120)}`,
          link: '/messages',
          isRead: false,
        });

        return inserted.id;
      });

      const enriched = await fetchEnrichedMessage(db, createdId);
      res.status(201).json({ message: enriched });
    } catch (error) {
      next(error);
    }
  },
);

messagesRouter.post(
  '/broadcast',
  requireRole('admin', 'teacher'),
  validateRequest({ body: sendBroadcastMessageSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const authUser = req.authUser!;
      const input = sendBroadcastMessageSchema.parse(req.body);

      const audienceRolesMap: Record<MessageBroadcastAudience, UserRole[]> = {
        all: ['admin', 'teacher', 'student', 'parent'],
        student: ['student'],
        teacher: ['teacher'],
        parent: ['parent'],
      };
      const targetRoles = audienceRolesMap[input.audience];

      const recipientRows = await db
        .select({ id: users.id })
        .from(users)
        .innerJoin(roles, eq(users.roleId, roles.id))
        .where(
          and(
            eq(users.isActive, true),
            ne(users.id, authUser.id),
            inArray(roles.name, targetRoles),
          ),
        );

      if (recipientRows.length === 0) {
        res.status(400).json({ error: 'No active recipients found for the selected audience' });
        return;
      }

      const recipientIds = recipientRows.map((row) => row.id);
      const CHUNK_SIZE = 500;

      await db.transaction(async (tx) => {
        for (let i = 0; i < recipientIds.length; i += CHUNK_SIZE) {
          const chunk = recipientIds.slice(i, i + CHUNK_SIZE);
          await tx.insert(messages).values(
            chunk.map((recipientId) => ({
              senderId: authUser.id,
              recipientId,
              subject: input.subject,
              body: input.body,
              isRead: false,
            })),
          );
          await tx.insert(notifications).values(
            chunk.map((userId) => ({
              userId,
              type: 'message',
              title: input.subject,
              body: `${authUser.fullName}: ${input.body.slice(0, 120)}`,
              link: '/messages',
              isRead: false,
            })),
          );
        }
      });

      res.status(201).json({
        ok: true,
        audience: input.audience,
        sentCount: recipientIds.length,
      } satisfies BroadcastMessageResponseDto);
    } catch (error) {
      next(error);
    }
  },
);

messagesRouter.patch(
  '/:id/read',
  validateRequest({ params: idParamSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const authUser = req.authUser!;
      const { id } = idParamSchema.parse(req.params);

      const [existing] = await db
        .select({ id: messages.id, recipientId: messages.recipientId, isRead: messages.isRead })
        .from(messages)
        .where(eq(messages.id, id))
        .limit(1);

      if (!existing) {
        res.status(404).json({ error: 'Message not found' });
        return;
      }

      if (existing.recipientId !== authUser.id) {
        res.status(403).json({ error: 'Only the recipient may mark a message as read' });
        return;
      }

      if (!existing.isRead) {
        await db
          .update(messages)
          .set({ isRead: true, readAt: new Date() })
          .where(eq(messages.id, id));
      }

      res.json({ ok: true, id });
    } catch (error) {
      next(error);
    }
  },
);
