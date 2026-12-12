import { eq, sql as drizzleSql } from 'drizzle-orm';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import type { AuthUser } from '../../shared/schemas.ts';
import { getRawSqlClient } from '../db.ts';
import { getPgErrorCode } from '../lib/pgErrors.ts';
import { decodeSyncCursor, encodeSyncCursor } from '../lib/syncCursor.ts';
import { requireAuth } from '../middleware/auth.ts';
import { validateRequest } from '../middleware/validate.ts';
import { groups } from '../schema.ts';
import {
  executeIdempotentOperation,
  getSyncOperationForUser,
  IdempotencyConflictError,
  IdempotencyExpiredError,
  IdempotencyInProgressError,
  IdempotencyReconciliationRequiredError,
  IdempotencyValidationError,
} from '../services/idempotency.ts';

const operationIdParamsSchema = z.object({
  operationId: z
    .string()
    .trim()
    .min(1, 'Operation ID is required')
    .max(128, 'Operation ID is too long')
    .regex(/^[a-zA-Z0-9._:-]+$/, 'Invalid operation ID format'),
});

export const syncPushBodySchema = z.object({
  operationId: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9._:-]+$/),
  entityType: z.string().trim().min(1).max(64),
  entityId: z.string().uuid(),
  operationType: z.enum(['INSERT', 'UPDATE', 'DELETE']),
  payload: z.record(z.string(), z.unknown()),
  baseVersion: z.number().int().nonnegative().nullable().optional(),
  clientSchemaVersion: z.number().int().positive().optional(),
});

export const syncPullQuerySchema = z.object({
  entityType: z.string().trim().min(1).max(64),
  cursor: z.string().trim().max(256).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export interface SyncPushOutcome {
  httpStatus: number;
  body: Record<string, unknown>;
  entityId: string | null;
}

export interface SyncPullOutcome {
  items: Array<Record<string, unknown> & { id: string; updated_at: string; version?: number; deleted_at?: string | null }>;
  nextCursor: string | null;
  hasMore: boolean;
  serverTime: string;
}

export interface SyncRouterDependencies {
  authMiddleware?: RequestHandler;
  /** Optional override for isolated PostgreSQL schema testing. */
  executePush?: (
    authUser: AuthUser,
    input: z.infer<typeof syncPushBodySchema>,
  ) => Promise<{ replayed: boolean; httpStatus: number; body: Record<string, unknown> }>;
  executePull?: (
    authUser: AuthUser,
    entityType: string,
    cursor: string | null,
    limit: number,
  ) => Promise<SyncPullOutcome>;
  lookupOperation?: (userId: string, operationId: string) => Promise<{
    operationId: string;
    entityType: string;
    entityId: string | null;
    operationType: string;
    status: string;
    httpStatus: number;
    responseBody: Record<string, unknown>;
    createdAt: Date;
    updatedAt: Date;
  } | null>;
}

const ADMIN_MUTATION_ENTITIES = new Set([
  'academic_year',
  'group',
  'subject',
  'room',
  'period',
]);

function toServerGroupRecord(row: typeof groups.$inferSelect): Record<string, unknown> {
  return {
    id: row.id,
    name: row.name,
    grade_level: row.gradeLevel,
    academic_year_id: row.academicYearId ?? null,
    academic_year: row.academicYear,
    version: row.version,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
    deleted_at: row.deletedAt ? row.deletedAt.toISOString() : null,
  };
}

async function defaultExecutePush(
  authUser: AuthUser,
  input: z.infer<typeof syncPushBodySchema>,
): Promise<{ replayed: boolean; httpStatus: number; body: Record<string, unknown> }> {
  if (ADMIN_MUTATION_ENTITIES.has(input.entityType) && authUser.role !== 'admin') {
    return {
      replayed: false,
      httpStatus: 403,
      body: {
        status: 'rejected',
        code: 'FORBIDDEN',
        errorMessage: 'Insufficient permissions to modify this entity',
      },
    };
  }

  if (input.entityType !== 'group') {
    return {
      replayed: false,
      httpStatus: 422,
      body: {
        status: 'rejected',
        code: 'SYNC_ENTITY_NOT_ENABLED',
        errorMessage: `Server sync handler not yet enabled for "${input.entityType}"`,
      },
    };
  }

  // Preflight check outside transaction so missing migrations fail cleanly with 503
  const rawSql = getRawSqlClient();
  if (!rawSql) {
    throw new Error('Database not configured');
  }
  const [tableCheck] = await rawSql<Array<{ ops_tbl: string | null; log_tbl: string | null }>>`
    SELECT
      to_regclass('schoolhub.sync_operations')::text AS ops_tbl,
      to_regclass('schoolhub.sync_change_log')::text AS log_tbl
  `;
  if (!tableCheck?.ops_tbl || !tableCheck?.log_tbl) {
    const err = new Error('Sync migrations have not been applied to this database yet');
    (err as Error & { code?: string }).code = 'SYNC_SCHEMA_NOT_MIGRATED';
    throw err;
  }

  // Authoritative userId comes strictly from verified session (`authUser.id`),
  // never from client-supplied payload fields.
  const result = await executeIdempotentOperation({
    userId: authUser.id,
    operationId: input.operationId,
    entityType: input.entityType,
    operationType: input.operationType,
    payload: {
      entityId: input.entityId,
      baseVersion: input.baseVersion ?? null,
      data: input.payload,
    },
    // ALL reads, locks, business mutations, and trigger-driven change_log writes
    // execute on the exact same Drizzle transaction `tx` as `sync_operations`.
    execute: async (tx) => {
      const now = new Date();

      if (input.operationType === 'INSERT') {
        const name = String(input.payload.name ?? '').trim();
        const gradeLevel = String(input.payload.grade_level ?? input.payload.gradeLevel ?? '').trim();
        const academicYear = String(
          input.payload.academic_year ?? input.payload.academicYear ?? '',
        ).trim();
        const academicYearId =
          typeof input.payload.academic_year_id === 'string'
            ? input.payload.academic_year_id
            : null;
        if (!name || !gradeLevel || !academicYear) {
          return {
            httpStatus: 422,
            entityId: input.entityId,
            body: {
              status: 'rejected',
              code: 'VALIDATION_ERROR',
              errorMessage: 'name, grade_level, and academic_year are required',
            },
          };
        }

        const [inserted] = await tx
          .insert(groups)
          .values({
            id: input.entityId,
            name,
            gradeLevel,
            academicYearId,
            academicYear,
            version: 1,
            createdAt: now,
            updatedAt: now,
            deletedAt: null,
          })
          .returning();

        return {
          httpStatus: 201,
          entityId: input.entityId,
          body: { status: 'ok', serverRecord: toServerGroupRecord(inserted) },
        };
      }

      const [existing] = await tx
        .select()
        .from(groups)
        .where(eq(groups.id, input.entityId))
        .for('update')
        .limit(1);

      if (!existing) {
        return {
          httpStatus: 404,
          entityId: input.entityId,
          body: {
            status: 'rejected',
            code: 'NOT_FOUND',
            errorMessage: 'Group not found',
          },
        };
      }

      // Delete-vs-edit conflict handling
      if (existing.deletedAt !== null) {
        if (input.operationType === 'DELETE') {
          return {
            httpStatus: 200,
            entityId: input.entityId,
            body: { status: 'ok', serverRecord: toServerGroupRecord(existing) },
          };
        }
        return {
          httpStatus: 409,
          entityId: input.entityId,
          body: {
            status: 'conflict',
            code: 'RECORD_DELETED',
            reason: 'server_deleted',
            serverRecord: toServerGroupRecord(existing),
            errorMessage: 'Cannot update a group that was deleted on the server',
          },
        };
      }

      const currentVersion = existing.version;
      if (typeof input.baseVersion === 'number' && input.baseVersion !== currentVersion) {
        return {
          httpStatus: 409,
          entityId: input.entityId,
          body: {
            status: 'conflict',
            code: 'VERSION_MISMATCH',
            reason: 'version_mismatch',
            serverRecord: toServerGroupRecord(existing),
            errorMessage: `Version mismatch: expected ${input.baseVersion}, server has ${currentVersion}`,
          },
        };
      }

      if (input.operationType === 'DELETE') {
        const [deleted] = await tx
          .update(groups)
          .set({
            deletedAt: now,
            version: drizzleSql`${groups.version} + 1`,
            updatedAt: now,
          })
          .where(eq(groups.id, input.entityId))
          .returning();

        return {
          httpStatus: 200,
          entityId: input.entityId,
          body: { status: 'ok', serverRecord: toServerGroupRecord(deleted) },
        };
      }

      const name = String(input.payload.name ?? existing.name);
      const gradeLevel = String(
        input.payload.grade_level ?? input.payload.gradeLevel ?? existing.gradeLevel,
      );
      const academicYear = String(
        input.payload.academic_year ?? input.payload.academicYear ?? existing.academicYear,
      );

      const [updated] = await tx
        .update(groups)
        .set({
          name,
          gradeLevel,
          academicYear,
          version: drizzleSql`${groups.version} + 1`,
          updatedAt: now,
        })
        .where(eq(groups.id, input.entityId))
        .returning();

      return {
        httpStatus: 200,
        entityId: input.entityId,
        body: { status: 'ok', serverRecord: toServerGroupRecord(updated) },
      };
    },
  });

  return {
    replayed: result.replayed,
    httpStatus: result.httpStatus,
    body: result.body,
  };
}

async function defaultExecutePull(
  _authUser: AuthUser,
  entityType: string,
  rawCursor: string | null,
  limit: number,
): Promise<SyncPullOutcome> {
  if (entityType !== 'group') {
    const err = new Error(`Incremental pull not yet enabled for "${entityType}"`);
    (err as Error & { statusCode?: number; code?: string }).statusCode = 422;
    (err as Error & { statusCode?: number; code?: string }).code = 'SYNC_ENTITY_NOT_ENABLED';
    throw err;
  }

  const sql = getRawSqlClient();
  if (!sql) {
    throw new Error('Database not configured');
  }

  const decoded = decodeSyncCursor(rawCursor);
  const fetchLimit = limit + 1;

  // Gap-free watermark: only emit rows whose xid8 is STRICTLY below
  // pg_snapshot_xmin(pg_current_snapshot()), guaranteeing no uncommitted
  // or delayed transaction can ever be permanently skipped.
  const rows = decoded
    ? await sql<
        Array<{
          change_id: string;
          txid: string;
          entity_id: string;
          operation_type: string;
          version: number;
          record_snapshot: Record<string, unknown>;
          changed_at: Date | string;
        }>
      >`
        WITH wm AS (
          SELECT pg_snapshot_xmin(pg_current_snapshot()) AS safe_xmin
        )
        SELECT c.change_id::text, c.txid::text, c.entity_id, c.operation_type,
               c.version, c.record_snapshot, c.changed_at
        FROM schoolhub.sync_change_log c
        CROSS JOIN wm
        WHERE c.entity_type = ${entityType}
          AND c.txid < wm.safe_xmin
          AND (c.txid, c.change_id) > (${decoded.txid}::xid8, ${decoded.changeId}::bigint)
        ORDER BY c.txid ASC, c.change_id ASC
        LIMIT ${fetchLimit}
      `
    : await sql<
        Array<{
          change_id: string;
          txid: string;
          entity_id: string;
          operation_type: string;
          version: number;
          record_snapshot: Record<string, unknown>;
          changed_at: Date | string;
        }>
      >`
        WITH wm AS (
          SELECT pg_snapshot_xmin(pg_current_snapshot()) AS safe_xmin
        )
        SELECT c.change_id::text, c.txid::text, c.entity_id, c.operation_type,
               c.version, c.record_snapshot, c.changed_at
        FROM schoolhub.sync_change_log c
        CROSS JOIN wm
        WHERE c.entity_type = ${entityType}
          AND c.txid < wm.safe_xmin
        ORDER BY c.txid ASC, c.change_id ASC
        LIMIT ${fetchLimit}
      `;

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const lastRow = pageRows[pageRows.length - 1];
  const nextCursor = lastRow ? encodeSyncCursor(lastRow.txid, lastRow.change_id) : rawCursor;

  const items = pageRows.map((row) => {
    const snap = row.record_snapshot ?? {};
    const changedAtIso =
      row.changed_at instanceof Date ? row.changed_at.toISOString() : String(row.changed_at);
    return {
      ...snap,
      id: String(snap.id ?? row.entity_id),
      version: typeof snap.version === 'number' ? snap.version : row.version,
      updated_at: typeof snap.updated_at === 'string' ? snap.updated_at : changedAtIso,
      deleted_at:
        snap.deleted_at === null || snap.deleted_at === undefined
          ? row.operation_type === 'DELETE'
            ? changedAtIso
            : null
          : String(snap.deleted_at),
    };
  });

  return {
    items,
    nextCursor,
    hasMore,
    serverTime: new Date().toISOString(),
  };
}

export function createSyncRouter(deps?: SyncRouterDependencies): Router {
  const router = Router();
  const auth = deps?.authMiddleware ?? requireAuth;
  const lookupOp = deps?.lookupOperation ?? getSyncOperationForUser;
  const pushHandler = deps?.executePush ?? defaultExecutePush;
  const pullHandler = deps?.executePull ?? defaultExecutePull;

  // All sync routes require a validated server session.
  router.use(auth);

  /**
   * GET /api/sync/operations/:operationId
   * Strictly scoped to `req.authUser.id`; returns 404 for other users.
   */
  router.get(
    '/operations/:operationId',
    validateRequest({ params: operationIdParamsSchema }),
    async (req, res, next) => {
      try {
        const authUser = req.authUser!;
        const { operationId } = operationIdParamsSchema.parse(req.params);

        const operation = await lookupOp(authUser.id, operationId);
        if (!operation) {
          res.status(404).json({ error: 'Operation not found' });
          return;
        }

        res.status(200).json({
          operation: {
            operationId: operation.operationId,
            entityType: operation.entityType,
            entityId: operation.entityId,
            operationType: operation.operationType,
            status: operation.status,
            httpStatus: operation.httpStatus,
            responseBody: operation.responseBody,
            createdAt: operation.createdAt.toISOString(),
            updatedAt: operation.updatedAt.toISOString(),
          },
        });
      } catch (error) {
        if (error instanceof IdempotencyValidationError) {
          res.status(error.statusCode).json({ error: error.message });
          return;
        }
        next(error);
      }
    },
  );

  /**
   * POST /api/sync/push
   * Executes one Outbox mutation atomically with the server-side `sync_operations`
   * idempotency registry. Never trusts any client-supplied `user_id`.
   */
  router.post(
    '/push',
    validateRequest({ body: syncPushBodySchema }),
    async (req, res, next) => {
      try {
        const authUser = req.authUser!;
        const input = syncPushBodySchema.parse(req.body);
        const outcome = await pushHandler(authUser, input);

        if (outcome.replayed) {
          res.setHeader('X-Idempotent-Replay', 'true');
        }
        res.status(outcome.httpStatus).json({
          ...outcome.body,
          replayed: outcome.replayed,
        });
      } catch (error) {
        if (error instanceof IdempotencyConflictError) {
          res.status(409).json({
            status: 'conflict',
            code: error.code,
            reason: 'idempotency_conflict',
            errorMessage: error.message,
          });
          return;
        }
        if (error instanceof IdempotencyInProgressError) {
          res.status(409).json({
            status: 'retryable_error',
            code: error.code,
            errorMessage: error.message,
          });
          return;
        }
        if (error instanceof IdempotencyExpiredError) {
          res.status(409).json({
            status: 'rejected',
            code: error.code,
            entityId: error.entityId,
            errorMessage: error.message,
          });
          return;
        }
        if (error instanceof IdempotencyReconciliationRequiredError) {
          res.status(409).json({
            status: 'rejected',
            code: error.code,
            entityId: error.entityId,
            errorMessage: error.message,
          });
          return;
        }
        if (error instanceof IdempotencyValidationError) {
          res.status(400).json({
            status: 'rejected',
            code: 'INVALID_OPERATION',
            errorMessage: error.message,
          });
          return;
        }
        const pgCode = getPgErrorCode(error);
        if (pgCode === '23505') {
          res.status(409).json({
            status: 'rejected',
            code: 'UNIQUE_VIOLATION',
            errorMessage: 'A record with this unique value already exists',
          });
          return;
        }
        const customCode =
          typeof error === 'object' && error !== null && 'code' in error
            ? String((error as { code?: unknown }).code)
            : '';
        if (customCode === 'SYNC_SCHEMA_NOT_MIGRATED') {
          res.status(503).json({
            status: 'retryable_error',
            code: 'SYNC_SCHEMA_NOT_MIGRATED',
            errorMessage: 'Sync schema migration has not been applied yet',
          });
          return;
        }
        next(error);
      }
    },
  );

  /**
   * GET /api/sync/pull?entityType=group&cursor=<opaque>&limit=50
   * Returns paginated incremental changes ordered by `(updated_at, id)`.
   */
  router.get(
    '/pull',
    validateRequest({ query: syncPullQuerySchema }),
    async (req, res, next) => {
      try {
        const authUser = req.authUser!;
        const query = syncPullQuerySchema.parse(req.query);
        const result = await pullHandler(
          authUser,
          query.entityType,
          query.cursor ?? null,
          query.limit,
        );
        res.status(200).json(result);
      } catch (error) {
        if (error instanceof Error && error.message.startsWith('Malformed sync cursor')) {
          res.status(400).json({ error: error.message });
          return;
        }
        const statusCode =
          typeof error === 'object' && error !== null && 'statusCode' in error
            ? Number((error as { statusCode?: unknown }).statusCode)
            : NaN;
        if (Number.isFinite(statusCode) && statusCode >= 400 && statusCode < 500) {
          res.status(statusCode).json({ error: error instanceof Error ? error.message : 'Request rejected' });
          return;
        }
        next(error);
      }
    },
  );

  return router;
}

export const syncOperationsRouter = createSyncRouter();
