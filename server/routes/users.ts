import bcrypt from 'bcryptjs';
import { count, desc, eq } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';
import {
  createUserSchema,
  paginationQuerySchema,
  userRoleSchema,
  type AuthUser,
  type SupportedLang,
  type UserRole,
} from '../../shared/schemas.ts';
import { ensureBaseRoles, getDb } from '../db.ts';
import { requireAuth, requireRole } from '../middleware/auth.ts';
import { validateRequest } from '../middleware/validate.ts';
import { roles, students, teachers, users } from '../schema.ts';

export const usersRouter = Router();

const listUsersQuerySchema = paginationQuerySchema.extend({
  role: userRoleSchema.optional(),
});

const toggleActiveBodySchema = z.object({
  isActive: z.boolean(),
});

const userIdParamSchema = z.object({
  id: z.string().uuid('Invalid user ID'),
});

usersRouter.use(requireAuth, requireRole('admin'));

usersRouter.get(
  '/',
  validateRequest({ query: listUsersQuerySchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const parsed = listUsersQuerySchema.parse(req.query);
      const whereClause = parsed.role ? eq(roles.name, parsed.role) : undefined;

      const [rows, totalRows] = await Promise.all([
        db
          .select({
            id: users.id,
            username: users.username,
            email: users.email,
            fullName: users.fullName,
            preferredLang: users.preferredLang,
            isActive: users.isActive,
            createdAt: users.createdAt,
            roleName: roles.name,
          })
          .from(users)
          .innerJoin(roles, eq(users.roleId, roles.id))
          .where(whereClause)
          .orderBy(desc(users.createdAt))
          .limit(parsed.limit)
          .offset(parsed.offset),
        db
          .select({ total: count() })
          .from(users)
          .innerJoin(roles, eq(users.roleId, roles.id))
          .where(whereClause),
      ]);

      const items: AuthUser[] = rows.map((row) => ({
        id: row.id,
        username: row.username,
        email: row.email,
        fullName: row.fullName,
        role: row.roleName as UserRole,
        preferredLang: (row.preferredLang === 'ar' ? 'ar' : 'en') as SupportedLang,
        isActive: row.isActive,
        createdAt: row.createdAt.toISOString(),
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

usersRouter.post(
  '/',
  validateRequest({ body: createUserSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      await ensureBaseRoles();

      const input = req.body as {
        username: string;
        email: string;
        fullName: string;
        password: string;
        role: UserRole;
        preferredLang: SupportedLang;
      };

      const [targetRole] = await db
        .select({ id: roles.id, name: roles.name })
        .from(roles)
        .where(eq(roles.name, input.role))
        .limit(1);

      if (!targetRole) {
        res.status(400).json({ error: 'Invalid role' });
        return;
      }

      const passwordHash = await bcrypt.hash(input.password, 12);

      const created = await db.transaction(async (tx) => {
        const [insertedUser] = await tx
          .insert(users)
          .values({
            roleId: targetRole.id,
            username: input.username.toLowerCase(),
            email: input.email.toLowerCase(),
            fullName: input.fullName,
            passwordHash,
            preferredLang: input.preferredLang,
            isActive: true,
          })
          .returning({
            id: users.id,
            username: users.username,
            email: users.email,
            fullName: users.fullName,
            preferredLang: users.preferredLang,
            isActive: users.isActive,
            createdAt: users.createdAt,
          });

        if (input.role === 'teacher') {
          await tx.insert(teachers).values({
            userId: insertedUser.id,
            employeeCode: `TCH-${insertedUser.id.slice(0, 8).toUpperCase()}`,
          });
        } else if (input.role === 'student') {
          await tx.insert(students).values({
            userId: insertedUser.id,
            studentCode: `STD-${insertedUser.id.slice(0, 8).toUpperCase()}`,
          });
        }

        return insertedUser;
      });

      res.status(201).json({
        user: {
          id: created.id,
          username: created.username,
          email: created.email,
          fullName: created.fullName,
          role: targetRole.name as UserRole,
          preferredLang: (created.preferredLang === 'ar' ? 'ar' : 'en') as SupportedLang,
          isActive: created.isActive,
          createdAt: created.createdAt.toISOString(),
        } satisfies AuthUser,
      });
    } catch (error: unknown) {
      const pgCode =
        typeof error === 'object' && error !== null && 'code' in error
          ? String((error as { code: unknown }).code)
          : '';
      if (pgCode === '23505') {
        res.status(409).json({ error: 'Username or email already exists' });
        return;
      }
      next(error);
    }
  },
);

usersRouter.patch(
  '/:id/status',
  validateRequest({ params: userIdParamSchema, body: toggleActiveBodySchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const { id } = req.params as { id: string };
      const { isActive } = req.body as { isActive: boolean };

      if (id === req.authUser?.id && !isActive) {
        res.status(400).json({ error: 'Cannot deactivate your own account' });
        return;
      }

      const [updated] = await db
        .update(users)
        .set({ isActive, updatedAt: new Date() })
        .where(eq(users.id, id))
        .returning({ id: users.id, isActive: users.isActive });

      if (!updated) {
        res.status(404).json({ error: 'User not found' });
        return;
      }

      res.json({ user: updated });
    } catch (error) {
      next(error);
    }
  },
);
