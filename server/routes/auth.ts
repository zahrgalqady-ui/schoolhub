import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { eq, or, sql } from 'drizzle-orm';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import {
  bootstrapAdminSchema,
  loginSchema,
  updatePreferencesSchema,
  type AuthUser,
  type SupportedLang,
  type UserRole,
} from '../../shared/schemas.ts';
import { BOOTSTRAP_ADMIN_LOCK_ID, ensureBaseRoles, getDb } from '../db.ts';
import { env } from '../env.ts';
import {
  clearSessionCookie,
  createSessionForUser,
  requireAuth,
  setSessionCookie,
} from '../middleware/auth.ts';
import { validateRequest } from '../middleware/validate.ts';
import { roles, sessions, users } from '../schema.ts';

export const authRouter = Router();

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

authRouter.get('/setup-status', async (_req, res, next) => {
  try {
    const db = getDb();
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

      const db = getDb();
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
      const db = getDb();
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
        .where(
          or(
            sql`lower(${users.email}) = ${normalized}`,
            sql`lower(${users.username}) = ${normalized}`,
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
      await getDb().delete(sessions).where(eq(sessions.id, req.sessionId));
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

authRouter.patch(
  '/preferences',
  requireAuth,
  validateRequest({ body: updatePreferencesSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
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
