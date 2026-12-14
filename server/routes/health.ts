import { sql } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';
import {
  ensureBaseRoles,
  ensureInitialAdminFromEnv,
  ensureSchemaApplied,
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

export const healthRouter = Router();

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

healthRouter.get('/db', async (_req, res) => {
  if (isDbDetached()) {
    res.status(200).json({
      ok: false,
      db: 'disconnected',
      detached: true,
      latencyMs: 0,
      reason: getLastStartupDbReason() ?? 'Database connection is detached for UI preview.',
      timestamp: new Date().toISOString(),
    });
    return;
  }

  if (!isDatabaseConfigured()) {
    res.status(503).json({
      ok: false,
      db: 'disconnected',
      detached: false,
      latencyMs: 0,
      reason: 'DATABASE_URL is not configured.',
      timestamp: new Date().toISOString(),
    });
    return;
  }

  const startedAt = performance.now();
  try {
    await getDb().execute(sql`SELECT 1`);
    const latencyMs = Number((performance.now() - startedAt).toFixed(2));
    res.status(200).json({
      ok: true,
      db: 'connected',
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
      detached: false,
      latencyMs,
      reason: toSafeHealthReason(detailed),
      timestamp: new Date().toISOString(),
    });
  }
});

const toggleConnectionSchema = z.object({
  detached: z.boolean(),
});

export function isDbToggleAllowed(nodeEnv: string): boolean {
  return nodeEnv === 'development';
}

healthRouter.post(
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
      res.json({ ok: false, detached: true });
      return;
    }

    await setDbDetached(false);
    if (!isDatabaseConfigured()) {
      await setDbDetached(true);
      res.json({
        ok: false,
        detached: true,
        reason: 'DATABASE_URL is not configured.',
      });
      return;
    }

    try {
      await getDb().execute(sql`SELECT 1`);
      await ensureSchemaApplied();
      await ensureBaseRoles();
      await ensureInitialAdminFromEnv();
      setLastStartupDbReason(null);
      res.json({ ok: true, detached: false });
    } catch (error) {
      const safeReason = toSafeHealthReason(formatDbError(error));
      await setDbDetached(true);
      setLastStartupDbReason(safeReason);
      res.json({
        ok: false,
        detached: true,
        reason: safeReason,
      });
    }
  },
);
