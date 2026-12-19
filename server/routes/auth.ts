import crypto from 'node:crypto';
import bcrypt from 'bcrypt';
import { and, eq, ne, or, sql } from 'drizzle-orm';
import { Router } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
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
  runWithForcePasswordChangeFallback,
  usersWithoutForcePasswordChange,
} from '../lib/userSchemaCompat.ts';
import {
  clearSessionCookie,
  createSessionForUser,
  requireAuth,
  setSessionCookie,
} from '../middleware/auth.ts';
import { validateRequest } from '../middleware/validate.ts';
import { groups, roles, sessions, students, teachers, users } from '../schema.ts';

// Precomputed asynchronously once at module load (cost 12) to equalize timing on unknown accounts without blocking startup.
const DUMMY_PASSWORD_HASH_PROMISE = bcrypt.hash(crypto.randomBytes(24).toString('hex'), 12);

const loginIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 100,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many login attempts. Please try again later.' },
});

const bootstrapLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? 'unknown'),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many login attempts. Please try again later.' },
});

const loginRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => {
    const rawIdentifier =
      typeof (req.body as { identifier?: unknown } | undefined)?.identifier === 'string'
        ? (req.body as { identifier: string }).identifier.trim().toLowerCase().slice(0, 128)
        : '';
    const ipKey = ipKeyGenerator(req.ip ?? 'unknown');
    return rawIdentifier ? `${ipKey}:${rawIdentifier}` : ipKey;
  },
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
  forcePasswordChange?: boolean;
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
    forcePasswordChange: Boolean(row.forcePasswordChange),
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
  bootstrapLimiter,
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
          .insert(usersWithoutForcePasswordChange)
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
            id: usersWithoutForcePasswordChange.id,
            username: usersWithoutForcePasswordChange.username,
            email: usersWithoutForcePasswordChange.email,
            fullName: usersWithoutForcePasswordChange.fullName,
            preferredLang: usersWithoutForcePasswordChange.preferredLang,
            isActive: usersWithoutForcePasswordChange.isActive,
            createdAt: usersWithoutForcePasswordChange.createdAt,
          });

        return { ...insertedUser, forcePasswordChange: false, roleName: adminRole.name };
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
  loginIpLimiter,
  loginRateLimiter,
  validateRequest({ body: loginSchema }),
  async (req, res, next) => {
    const tStart = performance.now();
    let queryMs = 0;
    let bcryptMs = 0;
    let sessionMs = 0;
    let responseStatus = 500;

    try {
      const db = dbProvider();
      const { identifier, password } = req.body as {
        identifier: string;
        password: string;
      };
      const normalized = identifier.trim().toLowerCase();

      const tQueryStart = performance.now();
      const rows = await runWithForcePasswordChangeFallback(db, (hasForceCol) =>
        hasForceCol
          ? db
              .select({
                id: users.id,
                username: users.username,
                email: users.email,
                fullName: users.fullName,
                passwordHash: users.passwordHash,
                preferredLang: users.preferredLang,
                isActive: users.isActive,
                forcePasswordChange: users.forcePasswordChange,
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
              .limit(1)
          : db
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
              .limit(1)
              .then((resRows) => resRows.map((r) => ({ ...r, forcePasswordChange: false }))),
      );
      queryMs = performance.now() - tQueryStart;

      const matched = rows[0];
      if (!matched) {
        const dummyHash = await DUMMY_PASSWORD_HASH_PROMISE;
        const tBcryptStart = performance.now();
        await bcrypt.compare(password, dummyHash);
        bcryptMs = performance.now() - tBcryptStart;
        responseStatus = 401;
        console.warn('[AUTH] Failed login: account not found');
        res.status(401).json({ error: 'Invalid credentials' });
        return;
      }

      const tBcryptStart = performance.now();
      const passwordValid = await bcrypt.compare(password, matched.passwordHash);
      bcryptMs = performance.now() - tBcryptStart;
      if (!passwordValid) {
        responseStatus = 401;
        console.warn(`[AUTH] Failed login: invalid password for userId=${matched.id}`);
        res.status(401).json({ error: 'Invalid credentials' });
        return;
      }

      if (!matched.isActive) {
        responseStatus = 403;
        console.warn(`[AUTH] Failed login: inactive account userId=${matched.id}`);
        res.status(403).json({ error: 'Account is deactivated' });
        return;
      }

      const tSessionStart = performance.now();
      const { rawToken } = await createSessionForUser(req, matched.id);
      sessionMs = performance.now() - tSessionStart;
      setSessionCookie(req, res, rawToken);

      responseStatus = 200;
      res.json({ user: toAuthUser(matched) });
    } catch (error) {
      next(error);
    } finally {
      if (process.env.PERF_LOG === '1') {
        const totalMs = performance.now() - tStart;
        console.info(
          `[PERF] /auth/login status=${responseStatus} queryMs=${queryMs.toFixed(1)} bcryptMs=${bcryptMs.toFixed(1)} sessionMs=${sessionMs.toFixed(1)} totalMs=${totalMs.toFixed(1)}`,
        );
      }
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

    const [row] = await runWithForcePasswordChangeFallback(db, (hasForceCol) =>
      hasForceCol
        ? db
            .select({
              id: users.id,
              username: users.username,
              email: users.email,
              fullName: users.fullName,
              preferredLang: users.preferredLang,
              isActive: users.isActive,
              forcePasswordChange: users.forcePasswordChange,
              createdAt: users.createdAt,
              roleName: roles.name,
            })
            .from(users)
            .innerJoin(roles, eq(users.roleId, roles.id))
            .where(eq(users.id, authUser.id))
            .limit(1)
        : db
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
            .limit(1)
            .then((resRows) => resRows.map((r) => ({ ...r, forcePasswordChange: false }))),
    );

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
        .leftJoin(groups, eq(students.groupId, groups.id))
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

      const [existing] = await runWithForcePasswordChangeFallback(db, (hasForceCol) =>
        hasForceCol
          ? db
              .select({
                id: users.id,
                username: users.username,
                email: users.email,
                fullName: users.fullName,
                preferredLang: users.preferredLang,
                isActive: users.isActive,
                forcePasswordChange: users.forcePasswordChange,
                createdAt: users.createdAt,
                roleName: roles.name,
              })
              .from(users)
              .innerJoin(roles, eq(users.roleId, roles.id))
              .where(eq(users.id, authUser.id))
              .limit(1)
          : db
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
              .limit(1)
              .then((resRows) => resRows.map((r) => ({ ...r, forcePasswordChange: false }))),
      );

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

      const [updated] = await runWithForcePasswordChangeFallback(db, (hasForceCol) =>
        hasForceCol
          ? db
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
                forcePasswordChange: users.forcePasswordChange,
                createdAt: users.createdAt,
              })
          : db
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
              })
              .then((resRows) => resRows.map((r) => ({ ...r, forcePasswordChange: false }))),
      );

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

      await runWithForcePasswordChangeFallback(db, (includeForceCol) =>
        db.transaction(async (tx) => {
          await tx
            .update(users)
            .set(
              includeForceCol
                ? {
                    passwordHash: nextPasswordHash,
                    forcePasswordChange: false,
                    updatedAt: new Date(),
                  }
                : {
                    passwordHash: nextPasswordHash,
                    updatedAt: new Date(),
                  },
            )
            .where(eq(users.id, authUser.id));

          if (req.sessionId) {
            await tx
              .delete(sessions)
              .where(and(eq(sessions.userId, authUser.id), ne(sessions.id, req.sessionId)));
          } else {
            await tx.delete(sessions).where(eq(sessions.userId, authUser.id));
          }
        }),
      );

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

