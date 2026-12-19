import crypto from 'node:crypto';
import { and, eq, gt } from 'drizzle-orm';
import type { NextFunction, Request, Response } from 'express';
import {
  SUPPORTED_LANGS,
  USER_ROLES,
  type AuthUser,
  type SupportedLang,
  type UserRole,
} from '../../shared/schemas.ts';
import { getDb, isDatabaseConfigured, isDbConnectivityError } from '../db.ts';
import { env } from '../env.ts';
import { runWithForcePasswordChangeFallback } from '../lib/userSchemaCompat.ts';
import { roles, sessions, users } from '../schema.ts';

export const SESSION_COOKIE_NAME = 'schoolhub_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthUser;
      sessionId?: string;
    }
  }
}

export function hashSessionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

function signCookieToken(rawToken: string): string {
  if (!env.sessionSecret) {
    return rawToken;
  }
  const sig = crypto
    .createHmac('sha256', env.sessionSecret)
    .update(rawToken)
    .digest('base64url');
  return `${rawToken}.${sig}`;
}

function verifySignedCookieToken(cookieValue: string): string | null {
  if (!cookieValue || cookieValue.length > 256) {
    return null;
  }
  if (!env.sessionSecret) {
    if (cookieValue.includes('.')) {
      return null;
    }
    return cookieValue;
  }
  const parts = cookieValue.split('.');
  if (parts.length !== 2) {
    return null;
  }
  const [rawToken, providedSig] = parts;
  if (!rawToken || !providedSig) {
    return null;
  }
  const expectedSig = crypto
    .createHmac('sha256', env.sessionSecret)
    .update(rawToken)
    .digest('base64url');
  const a = Buffer.from(providedSig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }
  return rawToken;
}

function isHttpsRequest(req: Request): boolean {
  if (req.secure) {
    return true;
  }
  const forwardedProto = req.headers['x-forwarded-proto'];
  if (typeof forwardedProto === 'string') {
    return forwardedProto.split(',')[0]?.trim().toLowerCase() === 'https';
  }
  return false;
}

export function setSessionCookie(req: Request, res: Response, rawToken: string): void {
  const value = signCookieToken(rawToken);
  const secure = isHttpsRequest(req);
  const maxAgeSeconds = Math.floor(SESSION_TTL_MS / 1000);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(value)}`,
    'Path=/',
    `Max-Age=${maxAgeSeconds}`,
    'HttpOnly',
  ];
  if (secure) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.append('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const secure = isHttpsRequest(req);
  const parts = [`${SESSION_COOKIE_NAME}=`, 'Path=/', 'Max-Age=0', 'HttpOnly'];
  if (secure) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.append('Set-Cookie', parts.join('; '));
}

export async function createSessionForUser(
  req: Request,
  userId: string,
): Promise<{ rawToken: string; expiresAt: Date }> {
  const db = getDb();
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  const ipAddress = req.ip?.slice(0, 64) ?? null;
  const userAgent =
    typeof req.headers['user-agent'] === 'string'
      ? req.headers['user-agent'].slice(0, 512)
      : null;

  await db.insert(sessions).values({
    userId,
    tokenHash,
    ipAddress,
    userAgent,
    expiresAt,
  });

  return { rawToken, expiresAt };
}

function isValidRole(value: string): value is UserRole {
  return (USER_ROLES as readonly string[]).includes(value);
}

function isValidLang(value: string): value is SupportedLang {
  return (SUPPORTED_LANGS as readonly string[]).includes(value);
}

export function verifyCsrfOnMutation(req: Request, res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    next();
    return;
  }

  const hasCookie = Boolean(req.cookies?.[SESSION_COOKIE_NAME]);
  if (!hasCookie) {
    next();
    return;
  }

  const xRequestedWith = req.headers['x-requested-with'];
  if (xRequestedWith === 'XMLHttpRequest') {
    next();
    return;
  }

  const origin = req.headers.origin;
  const forwardedHost = req.headers['x-forwarded-host'];
  const expectedHost =
    typeof forwardedHost === 'string'
      ? forwardedHost.split(',')[0]?.trim()
      : req.headers.host;

  if (origin && expectedHost) {
    try {
      const parsedOrigin = new URL(origin);
      if (parsedOrigin.host === expectedHost) {
        next();
        return;
      }
    } catch {
      // Invalid origin header falls through to 403
    }
  }

  console.warn(`[AUTH] CSRF check blocked ${method} ${req.originalUrl} from IP ${req.ip ?? 'unknown'}`);
  res.status(403).json({ error: 'Forbidden' });
}

export async function attachSession(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    if (!isDatabaseConfigured()) {
      next();
      return;
    }

    const db = getDb();
    const rawCookie = req.cookies?.[SESSION_COOKIE_NAME];
    if (typeof rawCookie !== 'string' || !rawCookie) {
      next();
      return;
    }

    const rawToken = verifySignedCookieToken(rawCookie);
    if (!rawToken) {
      console.warn(`[AUTH] Invalid session cookie signature on ${req.originalUrl}`);
      next();
      return;
    }

    const tokenHash = hashSessionToken(rawToken);
    const now = new Date();

    const tQueryStart = performance.now();
    const rows = await runWithForcePasswordChangeFallback(db, (hasForceCol) =>
      hasForceCol
        ? db
            .select({
              sessionId: sessions.id,
              userId: users.id,
              username: users.username,
              email: users.email,
              fullName: users.fullName,
              preferredLang: users.preferredLang,
              isActive: users.isActive,
              forcePasswordChange: users.forcePasswordChange,
              createdAt: users.createdAt,
              roleName: roles.name,
            })
            .from(sessions)
            .innerJoin(users, eq(sessions.userId, users.id))
            .innerJoin(roles, eq(users.roleId, roles.id))
            .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, now)))
            .limit(1)
        : db
            .select({
              sessionId: sessions.id,
              userId: users.id,
              username: users.username,
              email: users.email,
              fullName: users.fullName,
              preferredLang: users.preferredLang,
              isActive: users.isActive,
              createdAt: users.createdAt,
              roleName: roles.name,
            })
            .from(sessions)
            .innerJoin(users, eq(sessions.userId, users.id))
            .innerJoin(roles, eq(users.roleId, roles.id))
            .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, now)))
            .limit(1)
            .then((result) => result.map((r) => ({ ...r, forcePasswordChange: false }))),
    );
    if (process.env.PERF_LOG === '1') {
      console.info(`[PERF] attachSession queryMs=${(performance.now() - tQueryStart).toFixed(1)}`);
    }

    const match = rows[0];
    if (!match) {
      next();
      return;
    }

    if (!match.isActive) {
      console.warn(`[AUTH] Inactive user ${match.userId} attempted access to ${req.originalUrl}`);
      next();
      return;
    }

    if (!isValidRole(match.roleName)) {
      console.warn(`[AUTH] Unknown role "${match.roleName}" for user ${match.userId}`);
      next();
      return;
    }

    req.sessionId = match.sessionId;
    req.authUser = {
      id: match.userId,
      username: match.username,
      email: match.email,
      fullName: match.fullName,
      role: match.roleName,
      preferredLang: isValidLang(match.preferredLang) ? match.preferredLang : 'en',
      isActive: match.isActive,
      createdAt: match.createdAt.toISOString(),
      forcePasswordChange: match.forcePasswordChange,
    };

    next();
  } catch (error) {
    if (isDbConnectivityError(error)) {
      next();
      return;
    }
    next(error);
  }
}

const ALLOWED_PATHS_WHEN_FORCE_PASSWORD_CHANGE = new Set([
  '/auth/me',
  '/auth/password',
  '/auth/logout',
]);

export function requirePasswordChanged(req: Request, res: Response, next: NextFunction): void {
  if (req.authUser?.forcePasswordChange) {
    const normalizedPath = req.path.replace(/\/+$/, '') || '/';
    if (!ALLOWED_PATHS_WHEN_FORCE_PASSWORD_CHANGE.has(normalizedPath)) {
      res.status(403).json({ error: 'Password change required', forcePasswordChange: true });
      return;
    }
  }
  next();
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (!req.authUser) {
    console.warn(`[AUTH] 401 Unauthenticated request to ${req.method} ${req.originalUrl}`);
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  next();
}

export function requireRole(...allowedRoles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.authUser) {
      console.warn(`[AUTH] 401 Unauthenticated request to ${req.method} ${req.originalUrl}`);
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    if (!allowedRoles.includes(req.authUser.role)) {
      console.warn(
        `[AUTH] 403 Forbidden: user ${req.authUser.id} (role=${req.authUser.role}) attempted ${req.method} ${req.originalUrl}; required=[${allowedRoles.join(',')}]`,
      );
      res.status(403).json({ error: 'Insufficient permissions' });
      return;
    }

    next();
  };
}
