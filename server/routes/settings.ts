import { Router } from 'express';
import { z } from 'zod';
import {
  paginationQuerySchema,
  updateAccountSettingsSchema,
  type AccountSettingsAuditLogDto,
  type AccountSettingsDto,
  type AccountSettingsResponseDto,
  type UpdateAccountSettingsInput,
} from '../../shared/schemas.ts';
import { getDb, type AppDatabase } from '../db.ts';
import { requireAuth, requireRole } from '../middleware/auth.ts';
import { validateRequest } from '../middleware/validate.ts';
import {
  SettingsMigrationRequiredError,
  getAdminAccountSettings,
  listAccountSettingsAuditLogs,
  updateAdminAccountSettings,
} from '../services/accountSettings.service.ts';

const getSettingsQuerySchema = z.object({
  auditLimit: z.coerce.number().int().min(1).max(100).default(20),
  auditOffset: z.coerce.number().int().min(0).default(0),
});

export interface SettingsServiceAdapter {
  getAdminAccountSettings: (
    db: AppDatabase,
    auditLimit?: number,
    auditOffset?: number,
  ) => Promise<AccountSettingsResponseDto>;
  listAccountSettingsAuditLogs: (
    db: AppDatabase,
    limit?: number,
    offset?: number,
  ) => Promise<{ items: AccountSettingsAuditLogDto[]; total: number; limit: number; offset: number }>;
  updateAdminAccountSettings: (
    db: AppDatabase,
    actorUserId: string,
    input: UpdateAccountSettingsInput,
  ) => Promise<{
    settings: AccountSettingsDto;
    auditEntry: AccountSettingsAuditLogDto | null;
    changed: boolean;
  }>;
}

const defaultService: SettingsServiceAdapter = {
  getAdminAccountSettings,
  listAccountSettingsAuditLogs,
  updateAdminAccountSettings,
};

export function createSettingsRouter(
  dbProvider: () => AppDatabase = getDb,
  service: SettingsServiceAdapter = defaultService,
): Router {
  const router = Router();
  router.use(requireAuth, requireRole('admin'));

  router.get(
    '/',
    validateRequest({ query: getSettingsQuerySchema }),
    async (req, res, next) => {
      try {
        const db = dbProvider();
        const { auditLimit, auditOffset } = getSettingsQuerySchema.parse(req.query);
        const result = await service.getAdminAccountSettings(db, auditLimit, auditOffset);
        res.json(result satisfies AccountSettingsResponseDto);
      } catch (error) {
        if (error instanceof SettingsMigrationRequiredError) {
          res.status(503).json({
            error: error.message,
            code: error.code,
          });
          return;
        }
        next(error);
      }
    },
  );

  router.get(
    '/audit',
    validateRequest({ query: paginationQuerySchema }),
    async (req, res, next) => {
      try {
        const db = dbProvider();
        const { limit, offset } = paginationQuerySchema.parse(req.query);
        const auditLogs = await service.listAccountSettingsAuditLogs(db, limit, offset);
        res.json(auditLogs);
      } catch (error) {
        if (error instanceof SettingsMigrationRequiredError) {
          res.status(503).json({
            error: error.message,
            code: error.code,
          });
          return;
        }
        next(error);
      }
    },
  );

  router.put(
    '/',
    validateRequest({ body: updateAccountSettingsSchema }),
    async (req, res, next) => {
      try {
        const db = dbProvider();
        const authUser = req.authUser!;
        const input = updateAccountSettingsSchema.parse(req.body);
        const updated = await service.updateAdminAccountSettings(db, authUser.id, input);
        res.json(updated);
      } catch (error) {
        if (error instanceof SettingsMigrationRequiredError) {
          res.status(503).json({
            error: error.message,
            code: error.code,
          });
          return;
        }
        next(error);
      }
    },
  );

  return router;
}

export const settingsRouter = createSettingsRouter();
