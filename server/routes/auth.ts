import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { and, eq, isNull, ne, or, sql } from 'drizzle-orm';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import {
  bootstrapAdminSchema,
  changeOwnEmailSchema,
  changeOwnPasswordSchema,
  loginSchema,
  updatePreferencesSchema,
  type AuthUser,
  type StudentAccountProfileDto,
  type SupportedLang,
  type TeacherAccountProfileDto,
  type UserAccountDetailsDto,
  type UserRole,
} from '../../shared/schemas.ts';
import { BOOTSTRAP_ADMIN_LOCK_ID, ensureBaseRoles, getDb, type AppDatabase } from '../db.ts';
import { env } from '../env.ts';
import { getPgErrorCode } from '../lib/pgErrors.ts';
import {
  clearSessionCookie,
  createSessionForUser,
  requireAuth,
  setSessionCookie,
} from '../middleware/auth.ts';
import { validateRequest } from '../middleware/validate.ts';
import { groups, roles, sessions, students, teachers, users } from '../schema.ts';

const loginRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many login attempts. Please try again later.' },
});

function toAuthUser(row: {
  id: string;
  username: string;
  email: string;
  fullName: string;
  roleName: string;
  preferredLang: string;
  isActive: boolean;
  createdAt: Date;
}): AuthUser {
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    fullName: row.fullName,
    role: row.roleName as UserRole,
    preferredLang: (row.preferredLang === 'ar' ? 'ar' : 'en') as SupportedLang,
    isActive: row.isActive,
    createdAt: row.createdAt.toISOString(),
  };
}

export { BOOTSTRAP_ADMIN_LOCK_ID };

export function verifyBootstrapToken(
  expectedToken: string,
  providedToken: string | undefined,
): boolean {
  if (!expectedToken) {
    return true;
  }
  if (!providedToken || typeof providedToken !== 'string') {
    return false;
  }
  const expectedBuf = Buffer.from(expectedToken, 'utf8');
  const providedBuf = Buffer.from(providedToken.trim(), 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

export function evaluateBootstrapTokenAccess(params: {
  isProduction: boolean;
  expectedToken: string;
  providedToken: string | undefined;
}): { allowed: true } | { allowed: false; status: 403 | 503; error: string } {
  const expected = params.expectedToken.trim();
  if (params.isProduction && !expected) {
    return {
      allowed: false,
      status: 503,
      error: 'Bootstrap token is not configured in production',
    };
  }
  if (expected && !verifyBootstrapToken(expected, params.providedToken)) {
    return {
      allowed: false,
      status: 403,
      error: 'Invalid bootstrap token',
    };
  }
  return { allowed: true };
}

export function createAuthRouter(dbProvider: () => AppDatabase = getDb): Router {
  const authRouter = Router();

  authRouter.get('/setup-status', async (_req, res, next) => {
    try {
      const db = dbProvider();
      const existingAdmins = await db
        .select({ id: users.id })
        .from(users)
        .innerJoin(roles, eq(users.roleId, roles.id))
        .where(eq(roles.name, 'admin'))
        .limit(1);

      res.json({ needsSetup: existingAdmins.length === 0 });
    } catch (error) {
      next(error);
    }
  });

authRouter.post(
  '/bootstrap-admin',
  loginRateLimiter,
  validateRequest({ body: bootstrapAdminSchema }),
  async (req, res, next) => {
    try {
      const providedTokenHeader = req.headers['x-bootstrap-token'];
      const providedToken =
        typeof providedTokenHeader === 'string' ? providedTokenHeader : undefined;

      const tokenCheck = evaluateBootstrapTokenAccess({
        isProduction: env.isProduction,
        expectedToken: env.bootstrapAdminToken,
        providedToken,
      });

      if (!tokenCheck.allowed) {
        console.warn(
          `[AUTH] Rejected bootstrap-admin attempt: ${tokenCheck.error} (status=${tokenCheck.status})`,
        );
        res.status(tokenCheck.status).json({ error: tokenCheck.error });
        return;
      }

      const db = dbProvider();
      await ensureBaseRoles();

      const body = req.body as {
        username: string;
        email: string;
        fullName: string;
        password: string;
      };

      const created = await db.transaction(async (tx) => {
        // Serialize concurrent bootstrap attempts using a transaction-scoped advisory lock
        // (zero schema change required; automatically released on commit/rollback).
        await tx.execute(sql`SELECT pg_advisory_xact_lock(${BOOTSTRAP_ADMIN_LOCK_ID})`);

        const existingAdmins = await tx
          .select({ id: users.id })
          .from(users)
          .innerJoin(roles, eq(users.roleId, roles.id))
          .where(eq(roles.name, 'admin'))
          .limit(1);

        if (existingAdmins.length > 0) {
          return null;
        }

        const [adminRole] = await tx
          .select({ id: roles.id, name: roles.name })
          .from(roles)
          .where(eq(roles.name, 'admin'))
          .limit(1);

        if (!adminRole) {
          throw new Error('Admin role record not found');
        }

        const passwordHash = await bcrypt.hash(body.password, 12);

        const [insertedUser] = await tx
          .insert(users)
          .values({
            roleId: adminRole.id,
            username: body.username.toLowerCase(),
            email: body.email.toLowerCase(),
            fullName: body.fullName,
            passwordHash,
            preferredLang: 'en',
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

        return { ...insertedUser, roleName: adminRole.name };
      });

      if (!created) {
        console.warn('[AUTH] Rejected bootstrap-admin attempt: an administrator already exists');
        res.status(409).json({ error: 'Administrator account already configured' });
        return;
      }

      const { rawToken } = await createSessionForUser(req, created.id);
      setSessionCookie(req, res, rawToken);

      res.status(201).json({ user: toAuthUser(created) });
    } catch (error) {
      next(error);
    }
  },
);

authRouter.post(
  '/login',
  loginRateLimiter,
  validateRequest({ body: loginSchema }),
  async (req, res, next) => {
    try {
      const db = dbProvider();
      const { identifier, password } = req.body as {
        identifier: string;
        password: string;
      };
      const normalized = identifier.trim().toLowerCase();

      const rows = await db
        .select({
          id: users.id,
          username: users.username,
          email: users.email,
          fullName: users.fullName,
          passwordHash: users.passwordHash,
          preferredLang: users.preferredLang,
          isActive: users.isActive,
          createdAt: users.createdAt,
          roleName: roles.name,
        })
        .from(users)
        .innerJoin(roles, eq(users.roleId, roles.id))
        .leftJoin(teachers, eq(users.id, teachers.userId))
        .where(
          or(
            sql`lower(${users.email}) = ${normalized}`,
            sql`lower(${users.username}) = ${normalized}`,
            sql`trim(${teachers.phone}) = ${normalized}`,
          ),
        )
        .limit(1);

      const matched = rows[0];
      if (!matched) {
        console.warn(`[AUTH] Failed login: account not found for identifier="${normalized}"`);
        res.status(401).json({ error: 'Invalid credentials' });
        return;
      }

      if (!matched.isActive) {
        console.warn(`[AUTH] Failed login: inactive account userId=${matched.id}`);
        res.status(403).json({ error: 'Account is deactivated' });
        return;
      }

      const passwordValid = await bcrypt.compare(password, matched.passwordHash);
      if (!passwordValid) {
        console.warn(`[AUTH] Failed login: invalid password for userId=${matched.id}`);
        res.status(401).json({ error: 'Invalid credentials' });
        return;
      }

      const { rawToken } = await createSessionForUser(req, matched.id);
      setSessionCookie(req, res, rawToken);

      res.json({ user: toAuthUser(matched) });
    } catch (error) {
      next(error);
    }
  },
);

authRouter.post('/logout', async (req, res, next) => {
  try {
    if (req.sessionId) {
      await dbProvider().delete(sessions).where(eq(sessions.id, req.sessionId));
    }
    clearSessionCookie(req, res);
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

authRouter.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.authUser });
});

authRouter.get('/account', requireAuth, async (req, res, next) => {
  try {
    const db = dbProvider();
    const authUser = req.authUser!;

    const [row] = await db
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
      .where(eq(users.id, authUser.id))
      .limit(1);

    if (!row) {
      res.status(404).json({ error: 'Account not found' });
      return;
    }

    let teacherProfile: TeacherAccountProfileDto | null = null;
    let studentProfile: StudentAccountProfileDto | null = null;

    if (row.roleName === 'teacher') {
      const [teacherRow] = await db
        .select({
          teacherId: teachers.id,
          employeeCode: teachers.employeeCode,
          specialization: teachers.specialization,
          phone: teachers.phone,
        })
        .from(teachers)
        .where(eq(teachers.userId, row.id))
        .limit(1);

      if (teacherRow) {
        teacherProfile = teacherRow;
      }
    } else if (row.roleName === 'student') {
      const [studentRow] = await db
        .select({
          studentId: students.id,
          studentCode: students.studentCode,
          dateOfBirth: students.dateOfBirth,
          groupId: students.groupId,
          groupName: groups.name,
        })
        .from(students)
        .leftJoin(groups, and(eq(students.groupId, groups.id), isNull(groups.deletedAt)))
        .where(eq(students.userId, row.id))
        .limit(1);

      if (studentRow) {
        studentProfile = {
          studentId: studentRow.studentId,
          studentCode: studentRow.studentCode,
          dateOfBirth: studentRow.dateOfBirth,
          groupId: studentRow.groupId ?? null,
          groupName: studentRow.groupName ?? null,
        };
      }
    }

    const account: UserAccountDetailsDto = {
      ...toAuthUser(row),
      teacherProfile,
      studentProfile,
      emailVerificationSupported: false,
    };

    res.json({ account });
  } catch (error) {
    next(error);
  }
});

authRouter.patch(
  '/email',
  requireAuth,
  validateRequest({ body: changeOwnEmailSchema }),
  async (req, res, next) => {
    try {
      const db = dbProvider();
      const authUser = req.authUser!;
      const { email } = changeOwnEmailSchema.parse(req.body);
      const normalizedEmail = email.trim().toLowerCase();

      const [existing] = await db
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
        .where(eq(users.id, authUser.id))
        .limit(1);

      if (!existing) {
        res.status(404).json({ error: 'Account not found' });
        return;
      }

      if (existing.email.toLowerCase() === normalizedEmail) {
        res.json({
          user: toAuthUser(existing),
          changed: false,
          emailVerificationSupported: false,
        });
        return;
      }

      const [duplicate] = await db
        .select({ id: users.id })
        .from(users)
        .where(and(sql`lower(${users.email}) = ${normalizedEmail}`, ne(users.id, authUser.id)))
        .limit(1);

      if (duplicate) {
        res.status(409).json({ error: 'Email address is already in use' });
        return;
      }

      const [updated] = await db
        .update(users)
        .set({
          email: normalizedEmail,
          updatedAt: new Date(),
        })
        .where(eq(users.id, authUser.id))
        .returning({
          id: users.id,
          username: users.username,
          email: users.email,
          fullName: users.fullName,
          preferredLang: users.preferredLang,
          isActive: users.isActive,
          createdAt: users.createdAt,
        });

      res.json({
        user: toAuthUser({ ...updated, roleName: existing.roleName }),
        changed: true,
        emailVerificationSupported: false,
      });
    } catch (error) {
      if (getPgErrorCode(error) === '23505') {
        res.status(409).json({ error: 'Email address is already in use' });
        return;
      }
      next(error);
    }
  },
);

authRouter.patch(
  '/password',
  requireAuth,
  validateRequest({ body: changeOwnPasswordSchema }),
  async (req, res, next) => {
    try {
      const db = dbProvider();
      const authUser = req.authUser!;
      const { currentPassword, newPassword } = changeOwnPasswordSchema.parse(req.body);

      const [existing] = await db
        .select({
          id: users.id,
          passwordHash: users.passwordHash,
          isActive: users.isActive,
        })
        .from(users)
        .where(eq(users.id, authUser.id))
        .limit(1);

      if (!existing || !existing.isActive) {
        res.status(404).json({ error: 'Account not found or inactive' });
        return;
      }

      const validCurrent = await bcrypt.compare(currentPassword, existing.passwordHash);
      if (!validCurrent) {
        res.status(400).json({ error: 'Current password is incorrect' });
        return;
      }

      if (currentPassword === newPassword) {
        res.status(400).json({
          error: 'New password must be different from your current password',
        });
        return;
      }

      const nextPasswordHash = await bcrypt.hash(newPassword, 12);

      await db.transaction(async (tx) => {
        await tx
          .update(users)
          .set({
            passwordHash: nextPasswordHash,
            updatedAt: new Date(),
          })
          .where(eq(users.id, authUser.id));

        if (req.sessionId) {
          await tx
            .delete(sessions)
            .where(and(eq(sessions.userId, authUser.id), ne(sessions.id, req.sessionId)));
        } else {
          await tx.delete(sessions).where(eq(sessions.userId, authUser.id));
        }
      });

      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  },
);

authRouter.patch(
  '/preferences',
  requireAuth,
  validateRequest({ body: updatePreferencesSchema }),
  async (req, res, next) => {
    try {
      const db = dbProvider();
      const { preferredLang } = req.body as { preferredLang: SupportedLang };
      const authUser = req.authUser!;

      await db
        .update(users)
        .set({ preferredLang, updatedAt: new Date() })
        .where(eq(users.id, authUser.id));

      res.json({
        user: {
          ...authUser,
          preferredLang,
        },
      });
    } catch (error) {
      next(error);
    }
  },
);

  return authRouter;
}

export const authRouter = createAuthRouter();

