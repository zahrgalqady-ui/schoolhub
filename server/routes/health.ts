import { sql } from 'drizzle-orm';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import {
  ensureBaseRoles,
  ensureInitialAdminFromEnv,
  formatDbError,
  getDb,
  getLastStartupDbReason,
  getSafeDatabaseUrlHint,
  isDatabaseConfigured,
  isDbDetached,
  setDbDetached,
  setLastStartupDbReason,
} from '../db.ts';
import { env } from '../env.ts';
import { validateRequest } from '../middleware/validate.ts';

export type StartupInitStatus = 'pending' | 'ready' | 'failed';

export interface StartupReadinessState {
  status: StartupInitStatus;
  reason: string | null;
  updatedAt: string;
}

let startupReadiness: StartupReadinessState = {
  status: 'pending',
  reason: null,
  updatedAt: new Date().toISOString(),
};

export function setStartupReadiness(status: StartupInitStatus, reason: string | null = null): void {
  startupReadiness = {
    status,
    reason,
    updatedAt: new Date().toISOString(),
  };
}

export function getStartupReadiness(): StartupReadinessState {
  return startupReadiness;
}

export function createReadinessMiddleware(options?: {
  getState?: () => StartupReadinessState;
}): RequestHandler {
  const readState = options?.getState ?? getStartupReadiness;

  return (req, res, next) => {
    // Always allow liveness and readiness health probes through.
    if (req.path === '/health' || req.path.startsWith('/health/')) {
      next();
      return;
    }

    const state = readState();
    if (state.status === 'ready') {
      next();
      return;
    }

    if (state.status === 'pending') {
      res.status(503).json({
        error: 'Service temporarily unavailable while server initialization completes.',
        readiness: 'pending',
      });
      return;
    }

    res.status(503).json({
      error: 'Service unavailable because database initialization failed.',
      readiness: 'failed',
      reason: state.reason ?? 'Database initialization failed.',
    });
  };
}

export function toSafeHealthReason(rawMessage: string): string {
  if (
    rawMessage.includes('[28P01]') ||
    rawMessage.toLowerCase().includes('password authentication failed')
  ) {
    const hint = getSafeDatabaseUrlHint();
    return hint
      ? `Database authentication failed (28P01). ${hint}`
      : 'Database authentication failed (28P01). Verify your Supabase Session pooler username (postgres.<project-ref>) and password in DATABASE_URL.';
  }
  if (rawMessage.includes('ENOTFOUND') || rawMessage.includes('EAI_AGAIN')) {
    return 'Database host could not be resolved. Check the hostname in DATABASE_URL.';
  }
  if (
    rawMessage.includes('CONNECT_TIMEOUT') ||
    rawMessage.includes('ETIMEDOUT') ||
    rawMessage.includes('ECONNREFUSED')
  ) {
    return 'Database connection timed out or was refused. Verify your Supabase Session pooler host and port (5432).';
  }
  if (rawMessage.includes('Tenant or user not found')) {
    return 'Supabase pooler tenant or user not found. Verify the project reference in your Session pooler username.';
  }
  return 'Database connection failed. Check DATABASE_URL configuration.';
}

const toggleConnectionSchema = z.object({
  detached: z.boolean(),
});

export function isDbToggleAllowed(nodeEnv: string): boolean {
  return nodeEnv === 'development';
}

export interface HealthRouterDeps {
  getReadiness?: () => StartupReadinessState;
  checkDbDetached?: () => boolean;
  checkDbConfigured?: () => boolean;
  pingDb?: () => Promise<void>;
  getLastReason?: () => string | null;
}

export function createHealthRouter(deps?: HealthRouterDeps): Router {
  const router = Router();
  const readReadiness = deps?.getReadiness ?? getStartupReadiness;
  const checkDetached = deps?.checkDbDetached ?? isDbDetached;
  const checkConfigured = deps?.checkDbConfigured ?? isDatabaseConfigured;
  const pingDb =
    deps?.pingDb ??
    (async () => {
      await getDb().execute(sql`SELECT 1`);
    });
  const readLastReason = deps?.getLastReason ?? getLastStartupDbReason;

  // Liveness probe only — never touches the database.
  router.get('/', (_req, res) => {
    res.status(200).json({
      ok: true,
      timestamp: new Date().toISOString(),
    });
  });

  // Readiness probe — returns 200 ONLY when initialization succeeded AND DB ping succeeds.
  router.get('/db', async (_req, res) => {
    const state = readReadiness();
    const detached = checkDetached();

    if (state.status === 'pending') {
      res.status(503).json({
        ok: false,
        db: 'initializing',
        readiness: 'pending',
        detached,
        latencyMs: 0,
        reason: state.reason ?? 'Database initialization is still in progress.',
        timestamp: new Date().toISOString(),
      });
      return;
    }

    if (state.status === 'failed') {
      res.status(503).json({
        ok: false,
        db: 'unavailable',
        readiness: 'failed',
        detached,
        latencyMs: 0,
        reason: state.reason ?? readLastReason() ?? 'Database initialization failed.',
        timestamp: new Date().toISOString(),
      });
      return;
    }

    if (detached) {
      res.status(503).json({
        ok: false,
        db: 'disconnected',
        readiness: state.status,
        detached: true,
        latencyMs: 0,
        reason: readLastReason() ?? 'Database connection is detached for UI preview.',
        timestamp: new Date().toISOString(),
      });
      return;
    }

    if (!checkConfigured()) {
      res.status(503).json({
        ok: false,
        db: 'disconnected',
        readiness: state.status,
        detached: false,
        latencyMs: 0,
        reason: 'DATABASE_URL is not configured.',
        timestamp: new Date().toISOString(),
      });
      return;
    }

    const startedAt = performance.now();
    try {
      await pingDb();
      const latencyMs = Number((performance.now() - startedAt).toFixed(2));
      res.status(200).json({
        ok: true,
        db: 'connected',
        readiness: 'ready',
        detached: false,
        latencyMs,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      const latencyMs = Number((performance.now() - startedAt).toFixed(2));
      const detailed = formatDbError(error);
      console.warn('[Health] Database/schema check failed:', detailed);
      res.status(503).json({
        ok: false,
        db: 'disconnected',
        readiness: state.status,
        detached: false,
        latencyMs,
        reason: toSafeHealthReason(detailed),
        timestamp: new Date().toISOString(),
      });
    }
  });

  router.post(
    '/db/connection',
    validateRequest({ body: toggleConnectionSchema }),
    async (req, res) => {
      if (!isDbToggleAllowed(env.nodeEnv)) {
        res.status(403).json({ error: 'Not allowed outside development mode' });
        return;
      }

      const { detached } = req.body as { detached: boolean };
      if (detached) {
        await setDbDetached(true);
        setStartupReadiness('failed', 'Database connection is detached for UI preview.');
        res.json({ ok: false, detached: true });
        return;
      }

      setStartupReadiness('pending', null);
      await setDbDetached(false);
      if (!isDatabaseConfigured()) {
        await setDbDetached(true);
        setStartupReadiness('failed', 'DATABASE_URL is not configured.');
        res.json({
          ok: false,
          detached: true,
          reason: 'DATABASE_URL is not configured.',
        });
        return;
      }

      try {
        await getDb().execute(sql`SELECT 1`);
        // R0-A: Never execute DDL/schema migrations during HTTP reconnect handlers.
        await ensureBaseRoles();
        await ensureInitialAdminFromEnv();
        setLastStartupDbReason(null);
        setStartupReadiness('ready', null);
        res.json({ ok: true, detached: false });
      } catch (error) {
        const safeReason = toSafeHealthReason(formatDbError(error));
        await setDbDetached(true);
        setLastStartupDbReason(safeReason);
        setStartupReadiness('failed', safeReason);
        res.json({
          ok: false,
          detached: true,
          reason: safeReason,
        });
      }
    },
  );

  return router;
}

export const healthRouter = createHealthRouter();
