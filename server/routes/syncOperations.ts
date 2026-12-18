import { eq } from 'drizzle-orm';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import type { AuthUser, UserRole } from '../../shared/schemas.ts';
import { getRawSqlClient } from '../db.ts';
import { getPgErrorCode } from '../lib/pgErrors.ts';
import {
  decodePublishSeqCursor,
  encodePublishSeqCursor,
  isCursorExpired,
} from '../lib/syncCursor.ts';
import { requireAuth } from '../middleware/auth.ts';
import { requirePermission } from '../middleware/rbac.ts';
import { validateRequest } from '../middleware/validate.ts';
import { groups } from '../schema.ts';
import {
  archiveGroupInTx,
  GroupConflictError,
  GroupNotFoundError,
  GroupVersionConflictError,
  restoreGroupInTx,
  setLifecycleContext,
  softDeleteGroupInTx,
  type GroupLifecycleResult,
} from '../services/groupLifecycleService.ts';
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
  operationType: z.enum(['INSERT', 'UPDATE', 'DELETE', 'ARCHIVE', 'RESTORE']),
  payload: z.record(z.string(), z.unknown()),
  baseVersion: z.number().int().nonnegative().nullable().optional(),
  clientSchemaVersion: z.number().int().positive().optional(),
});

export const syncPullQuerySchema = z.object({
  entityType: z.string().trim().min(1).max(64),
  cursor: z.string().trim().max(256).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export interface SyncEventEnvelopeItem {
  // Approved Gate E2 / E5-B event envelope fields (exact snake_case contract)
  event_id: string;
  publish_seq: string;
  entity_type: string;
  entity_id: string;
  event_type: string;
  envelope_version: number;
  event_schema_version: number;
  ignorable: boolean;
  entity_version: number;
  actor_user_id: string | null;
  correlation_id: string | null;
  occurred_at: string;
  payload: Record<string, unknown>;
  // Flat compatibility fields matching existing InboundPullPage consumers
  id: string;
  updated_at: string;
  version: number;
  deleted_at: string | null;
}

export interface SyncPushOutcome {
  httpStatus: number;
  body: Record<string, unknown>;
  entityId: string | null;
}

export interface SyncPullOutcome {
  items: SyncEventEnvelopeItem[];
  nextCursor: string | null;
  pageEndSeq: string | null;
  minRetainedSeq: string;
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
  ) => Promise<
    | SyncPullOutcome
    | {
        items: Array<
          Record<string, unknown> & {
            id: string;
            updated_at: string;
            version?: number;
            deleted_at?: string | null;
          }
        >;
        nextCursor: string | null;
        hasMore: boolean;
        serverTime: string;
      }
  >;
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

const GROUP_STREAM_KEY = 'schoolhub_groups';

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

export function mapLifecycleGroupRecord(group: GroupLifecycleResult['group']): Record<string, unknown> {
  return {
    id: group.id,
    name: group.name,
    grade_level: group.gradeLevel,
    academic_year_id: group.academicYearId ?? null,
    academic_year: group.academicYear,
    version: group.version,
    created_at: group.createdAt,
    updated_at: group.updatedAt,
    deleted_at: group.deletedAt,
  };
}

async function assertGateE2SyncSchemaReady(rawSql: NonNullable<ReturnType<typeof getRawSqlClient>>): Promise<void> {
  const [tableCheck] = await rawSql<
    Array<{
      ops_tbl: string | null;
      log_tbl: string | null;
      state_tbl: string | null;
      reg_tbl: string | null;
      audit_tbl: string | null;
      has_publish_seq: boolean;
    }>
  >`
    SELECT
      to_regclass('schoolhub.sync_operations')::text AS ops_tbl,
      to_regclass('schoolhub.sync_change_log')::text AS log_tbl,
      to_regclass('schoolhub.sync_publish_state')::text AS state_tbl,
      to_regclass('schoolhub.sync_event_registry')::text AS reg_tbl,
      to_regclass('schoolhub.group_lifecycle_audit_logs')::text AS audit_tbl,
      EXISTS (
        SELECT 1
          FROM information_schema.columns
         WHERE table_schema = 'schoolhub'
           AND table_name = 'sync_change_log'
           AND column_name = 'publish_seq'
      ) AS has_publish_seq
  `;

  if (
    !tableCheck?.ops_tbl ||
    !tableCheck?.log_tbl ||
    !tableCheck?.state_tbl ||
    !tableCheck?.reg_tbl ||
    !tableCheck?.audit_tbl ||
    !tableCheck.has_publish_seq
  ) {
    const err = new Error('Gate E2 sync migrations have not been applied to this database yet');
    (err as Error & { code?: string }).code = 'SYNC_SCHEMA_NOT_MIGRATED';
    throw err;
  }
}

export async function defaultExecutePush(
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
  await assertGateE2SyncSchemaReady(rawSql);

  // Authoritative userId and lifecycle source come strictly from verified server session;
  // client payload fields are NEVER trusted for identity, role, or audit source.
  const lifecycleContext = {
    actorUserId: authUser.id,
    correlationId: input.operationId,
    source: 'api' as const,
  };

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
    // ALL reads, locks, SET LOCAL GUC attribution, business mutations, and
    // trigger-driven outbox/audit writes execute on the exact same Drizzle tx.
    execute: async (tx) => {
      await setLifecycleContext(tx, lifecycleContext);

      if (input.operationType === 'INSERT') {
        const name = String(input.payload.name ?? '').trim();
        const gradeLevel = String(input.payload.grade_level ?? input.payload.gradeLevel ?? '').trim();
        const academicYear = String(
          input.payload.academic_year ?? input.payload.academicYear ?? '',
        ).trim();
        const academicYearId =
          typeof input.payload.academic_year_id === 'string'
            ? input.payload.academic_year_id
            : typeof input.payload.academicYearId === 'string'
              ? input.payload.academicYearId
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

        // Let groups_before_write_trg enforce version = 1, deleted_at = NULL, updated_at = clock_timestamp().
        const [inserted] = await tx
          .insert(groups)
          .values({
            id: input.entityId,
            name,
            gradeLevel,
            academicYearId,
            academicYear,
            deletedAt: null,
          })
          .returning();

        return {
          httpStatus: 201,
          entityId: input.entityId,
          body: {
            status: 'ok',
            eventType: 'GROUP_CREATED',
            serverRecord: toServerGroupRecord(inserted),
          },
        };
      }

      if (input.operationType === 'ARCHIVE' || input.operationType === 'DELETE') {
        try {
          const outcome =
            typeof input.baseVersion === 'number'
              ? await archiveGroupInTx(tx, input.entityId, input.baseVersion, lifecycleContext)
              : await softDeleteGroupInTx(tx, input.entityId, undefined, lifecycleContext);

          return {
            httpStatus: 200,
            entityId: input.entityId,
            body: {
              status: 'ok',
              action: outcome.action,
              eventType: outcome.action === 'NO_OP' ? null : 'GROUP_ARCHIVED',
              serverRecord: mapLifecycleGroupRecord(outcome.group),
            },
          };
        } catch (err) {
          if (err instanceof GroupNotFoundError) {
            return {
              httpStatus: 404,
              entityId: input.entityId,
              body: {
                status: 'rejected',
                code: 'NOT_FOUND',
                errorMessage: err.message,
              },
            };
          }
          if (err instanceof GroupVersionConflictError) {
            return {
              httpStatus: 409,
              entityId: input.entityId,
              body: {
                status: 'conflict',
                code: err.code,
                reason: 'version_mismatch',
                errorMessage: err.message,
              },
            };
          }
          if (err instanceof GroupConflictError) {
            return {
              httpStatus: 409,
              entityId: input.entityId,
              body: {
                status: 'conflict',
                code: err.code,
                reason: 'concurrent_edit',
                errorMessage: err.message,
              },
            };
          }
          throw err;
        }
      }

      if (input.operationType === 'RESTORE') {
        if (typeof input.baseVersion !== 'number' || input.baseVersion < 1) {
          return {
            httpStatus: 422,
            entityId: input.entityId,
            body: {
              status: 'rejected',
              code: 'VALIDATION_ERROR',
              errorMessage: 'baseVersion (>= 1) is required to restore an archived group',
            },
          };
        }

        try {
          const outcome = await restoreGroupInTx(
            tx,
            input.entityId,
            input.baseVersion,
            lifecycleContext,
          );
          return {
            httpStatus: 200,
            entityId: input.entityId,
            body: {
              status: 'ok',
              action: outcome.action,
              eventType: outcome.action === 'NO_OP' ? null : 'GROUP_RESTORED',
              serverRecord: mapLifecycleGroupRecord(outcome.group),
            },
          };
        } catch (err) {
          if (err instanceof GroupNotFoundError) {
            return {
              httpStatus: 404,
              entityId: input.entityId,
              body: {
                status: 'rejected',
                code: 'NOT_FOUND',
                errorMessage: err.message,
              },
            };
          }
          if (err instanceof GroupVersionConflictError) {
            return {
              httpStatus: 409,
              entityId: input.entityId,
              body: {
                status: 'conflict',
                code: err.code,
                reason: 'version_mismatch',
                errorMessage: err.message,
              },
            };
          }
          if (err instanceof GroupConflictError) {
            return {
              httpStatus: 409,
              entityId: input.entityId,
              body: {
                status: 'conflict',
                code: err.code,
                reason: 'concurrent_edit',
                errorMessage: err.message,
              },
            };
          }
          throw err;
        }
      }

      // UPDATE -> GROUP_UPDATED (never manually bumps version/updated_at; trigger handles it)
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

      // Delete/archive-vs-edit conflict handling
      if (existing.deletedAt !== null) {
        return {
          httpStatus: 409,
          entityId: input.entityId,
          body: {
            status: 'conflict',
            code: 'RECORD_DELETED',
            reason: 'server_deleted',
            serverRecord: toServerGroupRecord(existing),
            errorMessage: 'Cannot update a group that is archived on the server',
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

      const name = String(input.payload.name ?? existing.name);
      const gradeLevel = String(
        input.payload.grade_level ?? input.payload.gradeLevel ?? existing.gradeLevel,
      );
      const academicYear = String(
        input.payload.academic_year ?? input.payload.academicYear ?? existing.academicYear,
      );
      const academicYearId =
        input.payload.academic_year_id !== undefined
          ? (input.payload.academic_year_id as string | null)
          : input.payload.academicYearId !== undefined
            ? (input.payload.academicYearId as string | null)
            : existing.academicYearId;

      const [updated] = await tx
        .update(groups)
        .set({
          name,
          gradeLevel,
          academicYearId,
          academicYear,
          // Do NOT set version or updatedAt here — groups_before_write_trg owns both
          // and skips version bump + outbox event emission on no-op updates.
        })
        .where(eq(groups.id, input.entityId))
        .returning();

      const versionChanged = updated.version !== currentVersion;
      return {
        httpStatus: 200,
        entityId: input.entityId,
        body: {
          status: 'ok',
          action: versionChanged ? 'UPDATED' : 'NO_OP',
          eventType: versionChanged ? 'GROUP_UPDATED' : null,
          serverRecord: toServerGroupRecord(updated),
        },
      };
    },
  });

  return {
    replayed: result.replayed,
    httpStatus: result.httpStatus,
    body: result.body,
  };
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_SYNC_PULL_ROLES = new Set<UserRole>(['admin', 'teacher', 'student', 'parent']);

export type RawSyncSqlClient = NonNullable<ReturnType<typeof getRawSqlClient>>;

interface SyncChangeLogRow {
  event_id: string;
  publish_seq: string;
  entity_type: string;
  entity_id: string;
  event_type: string;
  envelope_version: number;
  event_schema_version: number;
  ignorable: boolean;
  entity_version: number;
  actor_user_id: string | null;
  correlation_id: string | null;
  occurred_at: Date | string;
  payload: Record<string, unknown>;
}

function createPullHttpError(message: string, statusCode: number, code: string): Error {
  const err = new Error(message) as Error & { statusCode?: number; code?: string };
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

export async function defaultExecutePull(
  authUser: AuthUser,
  entityType: string,
  rawCursor: string | null,
  limit: number,
  sqlClient?: RawSyncSqlClient,
): Promise<SyncPullOutcome> {
  // Fail-closed authentication & role check derived strictly from trusted server session (`authUser`).
  if (!authUser || typeof authUser.id !== 'string' || !authUser.id.trim()) {
    throw createPullHttpError('Authentication required', 401, 'UNAUTHORIZED');
  }

  const trustedUserId = authUser.id.trim();
  if (!UUID_PATTERN.test(trustedUserId)) {
    throw createPullHttpError('Invalid authenticated user context', 403, 'FORBIDDEN');
  }

  if (authUser.isActive !== true) {
    throw createPullHttpError('Inactive user cannot pull sync events', 403, 'FORBIDDEN');
  }

  if (
    typeof authUser.role !== 'string' ||
    !ALLOWED_SYNC_PULL_ROLES.has(authUser.role as UserRole)
  ) {
    throw createPullHttpError('Insufficient permissions', 403, 'FORBIDDEN');
  }

  const trustedRole = authUser.role as UserRole;

  if (entityType !== 'group') {
    throw createPullHttpError(
      `Incremental pull not yet enabled for "${entityType}"`,
      422,
      'SYNC_ENTITY_NOT_ENABLED',
    );
  }

  const sql = sqlClient ?? getRawSqlClient();
  if (!sql) {
    throw new Error('Database not configured');
  }

  await assertGateE2SyncSchemaReady(sql);

  const cursorSeq = decodePublishSeqCursor(rawCursor);

  // Read authoritative retention watermark for the serialized group stream.
  const [streamState] = await sql<
    Array<{ last_seq: string; min_retained_seq: string }>
  >`
    SELECT last_seq::text, min_retained_seq::text
      FROM schoolhub.sync_publish_state
     WHERE stream_key = ${GROUP_STREAM_KEY}
     LIMIT 1
  `;

  const minRetainedSeq = BigInt(streamState?.min_retained_seq ?? '0');
  const effectiveCursor = cursorSeq ?? 0n;

  if (isCursorExpired(effectiveCursor, minRetainedSeq)) {
    throw createPullHttpError(
      `Sync cursor ${effectiveCursor.toString()} has expired before retained window starting at ${minRetainedSeq.toString()}; full resync required`,
      410,
      'CURSOR_EXPIRED',
    );
  }

  const fetchLimit = limit + 1;
  const cursorParam = effectiveCursor.toString();

  // Enforce authorization and data scope strictly inside the PostgreSQL query (zero unfiltered fetch,
  // zero N+1 queries). Never trusts any client-supplied role/groupId/userId.
  let rows: SyncChangeLogRow[];
  switch (trustedRole) {
    case 'admin': {
      rows = await sql<SyncChangeLogRow[]>`
        SELECT
          c.event_id::text,
          c.publish_seq::text,
          c.entity_type,
          c.entity_id::text,
          c.event_type,
          c.envelope_version,
          c.event_schema_version,
          c.ignorable,
          c.entity_version,
          c.actor_user_id::text,
          c.correlation_id,
          c.occurred_at,
          c.payload
        FROM schoolhub.sync_change_log c
        WHERE c.entity_type = ${entityType}
          AND c.publish_seq > ${cursorParam}::bigint
          AND EXISTS (
            SELECT 1
              FROM schoolhub.users u
              INNER JOIN schoolhub.roles r ON r.id = u.role_id
             WHERE u.id = ${trustedUserId}::uuid
               AND u.is_active = TRUE
               AND r.name = 'admin'
          )
        ORDER BY c.publish_seq ASC
        LIMIT ${fetchLimit}
      `;
      break;
    }

    case 'teacher': {
      rows = await sql<SyncChangeLogRow[]>`
        SELECT
          c.event_id::text,
          c.publish_seq::text,
          c.entity_type,
          c.entity_id::text,
          c.event_type,
          c.envelope_version,
          c.event_schema_version,
          c.ignorable,
          c.entity_version,
          c.actor_user_id::text,
          c.correlation_id,
          c.occurred_at,
          c.payload
        FROM schoolhub.sync_change_log c
        WHERE c.entity_type = ${entityType}
          AND c.entity_id IS NOT NULL
          AND (NOT (c.payload ? 'id') OR c.payload->>'id' = c.entity_id::text)
          AND c.publish_seq > ${cursorParam}::bigint
          AND EXISTS (
            SELECT 1
              FROM schoolhub.teachers t
              INNER JOIN schoolhub.users u ON u.id = t.user_id
              INNER JOIN schoolhub.roles r ON r.id = u.role_id
              INNER JOIN schoolhub.timetable_entries te ON te.teacher_id = t.id
              INNER JOIN schoolhub.groups g ON g.id = te.group_id
              INNER JOIN schoolhub.academic_years ay ON ay.is_current = TRUE
             WHERE t.user_id = ${trustedUserId}::uuid
               AND u.is_active = TRUE
               AND r.name = 'teacher'
               AND te.group_id = c.entity_id
               AND (
                 g.academic_year_id = ay.id
                 OR (g.academic_year_id IS NULL AND g.academic_year = ay.name)
               )
          )
        ORDER BY c.publish_seq ASC
        LIMIT ${fetchLimit}
      `;
      break;
    }

    case 'student': {
      rows = await sql<SyncChangeLogRow[]>`
        SELECT
          c.event_id::text,
          c.publish_seq::text,
          c.entity_type,
          c.entity_id::text,
          c.event_type,
          c.envelope_version,
          c.event_schema_version,
          c.ignorable,
          c.entity_version,
          c.actor_user_id::text,
          c.correlation_id,
          c.occurred_at,
          c.payload
        FROM schoolhub.sync_change_log c
        WHERE c.entity_type = ${entityType}
          AND c.entity_id IS NOT NULL
          AND (NOT (c.payload ? 'id') OR c.payload->>'id' = c.entity_id::text)
          AND c.publish_seq > ${cursorParam}::bigint
          AND EXISTS (
            SELECT 1
              FROM schoolhub.students s
              INNER JOIN schoolhub.users u ON u.id = s.user_id
              INNER JOIN schoolhub.roles r ON r.id = u.role_id
              INNER JOIN schoolhub.groups g ON g.id = s.group_id
             WHERE s.user_id = ${trustedUserId}::uuid
               AND u.is_active = TRUE
               AND r.name = 'student'
               AND s.group_id = c.entity_id
          )
        ORDER BY c.publish_seq ASC
        LIMIT ${fetchLimit}
      `;
      break;
    }

    case 'parent': {
      rows = await sql<SyncChangeLogRow[]>`
        SELECT
          c.event_id::text,
          c.publish_seq::text,
          c.entity_type,
          c.entity_id::text,
          c.event_type,
          c.envelope_version,
          c.event_schema_version,
          c.ignorable,
          c.entity_version,
          c.actor_user_id::text,
          c.correlation_id,
          c.occurred_at,
          c.payload
        FROM schoolhub.sync_change_log c
        WHERE c.entity_type = ${entityType}
          AND c.entity_id IS NOT NULL
          AND (NOT (c.payload ? 'id') OR c.payload->>'id' = c.entity_id::text)
          AND c.publish_seq > ${cursorParam}::bigint
          AND EXISTS (
            SELECT 1
              FROM schoolhub.parent_students ps
              INNER JOIN schoolhub.users pu ON pu.id = ps.parent_user_id
              INNER JOIN schoolhub.roles pr ON pr.id = pu.role_id
              INNER JOIN schoolhub.students s ON s.id = ps.student_id
              INNER JOIN schoolhub.users su ON su.id = s.user_id
              INNER JOIN schoolhub.groups g ON g.id = s.group_id
             WHERE ps.parent_user_id = ${trustedUserId}::uuid
               AND pu.is_active = TRUE
               AND pr.name = 'parent'
               AND su.is_active = TRUE
               AND s.group_id = c.entity_id
          )
        ORDER BY c.publish_seq ASC
        LIMIT ${fetchLimit}
      `;
      break;
    }

    default: {
      throw createPullHttpError('Insufficient permissions', 403, 'FORBIDDEN');
    }
  }

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const lastRow = pageRows[pageRows.length - 1];
  const nextCursor = lastRow
    ? encodePublishSeqCursor(lastRow.publish_seq)
    : rawCursor;
  const pageEndSeq = lastRow ? lastRow.publish_seq : (cursorSeq !== null ? cursorSeq.toString() : null);

  const items: SyncEventEnvelopeItem[] = pageRows.map((row) => {
    const payload = row.payload ?? {};
    const occurredAtIso =
      row.occurred_at instanceof Date ? row.occurred_at.toISOString() : String(row.occurred_at);
    const updatedAtIso =
      typeof payload.updated_at === 'string' ? payload.updated_at : occurredAtIso;
    const deletedAtValue =
      payload.deleted_at === null || payload.deleted_at === undefined
        ? row.event_type === 'GROUP_ARCHIVED'
          ? occurredAtIso
          : null
        : String(payload.deleted_at);

    return {
      event_id: row.event_id,
      publish_seq: row.publish_seq,
      entity_type: row.entity_type,
      entity_id: row.entity_id,
      event_type: row.event_type,
      envelope_version: Number(row.envelope_version),
      event_schema_version: Number(row.event_schema_version),
      ignorable: Boolean(row.ignorable),
      entity_version: Number(row.entity_version),
      actor_user_id: row.actor_user_id ?? null,
      correlation_id: row.correlation_id ?? null,
      occurred_at: occurredAtIso,
      payload,
      // Flat compatibility fields
      id: String(payload.id ?? row.entity_id),
      updated_at: updatedAtIso,
      version: typeof payload.version === 'number' ? payload.version : Number(row.entity_version),
      deleted_at: deletedAtValue,
    };
  });

  return {
    items,
    nextCursor,
    pageEndSeq,
    minRetainedSeq: minRetainedSeq.toString(),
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
   * idempotency registry. Never trusts any client-supplied `user_id` or `source`.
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
            errorMessage: 'Gate E2 sync schema migration has not been applied yet',
          });
          return;
        }
        next(error);
      }
    },
  );

  /**
   * GET /api/sync/pull?entityType=group&cursor=seq:<bigint>&limit=50
   * Returns paginated Gate E2 event envelopes ordered strictly by `publish_seq ASC`.
   */
  router.get(
    '/pull',
    validateRequest({ query: syncPullQuerySchema }),
    (req, res, next) => {
      const entityType =
        typeof req.query.entityType === 'string' ? req.query.entityType.trim() : '';
      if (entityType === 'group') {
        void requirePermission('groups.read', {
          legacyRoles: ['admin', 'teacher', 'student', 'parent'],
        })(req, res, next);
        return;
      }
      next();
    },
    async (req, res, next) => {
      try {
        const authUser = req.authUser;
        if (!authUser) {
          res.status(401).json({ error: 'Authentication required' });
          return;
        }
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
        const customCode =
          typeof error === 'object' && error !== null && 'code' in error
            ? String((error as { code?: unknown }).code)
            : '';
        if (customCode === 'CURSOR_EXPIRED') {
          res.status(410).json({
            status: 'resync_required',
            code: 'CURSOR_EXPIRED',
            error: error instanceof Error ? error.message : 'Sync cursor expired',
          });
          return;
        }
        if (customCode === 'SYNC_SCHEMA_NOT_MIGRATED') {
          res.status(503).json({
            status: 'retryable_error',
            code: 'SYNC_SCHEMA_NOT_MIGRATED',
            error: 'Gate E2 sync schema migration has not been applied yet',
          });
          return;
        }
        const statusCode =
          typeof error === 'object' && error !== null && 'statusCode' in error
            ? Number((error as { statusCode?: unknown }).statusCode)
            : NaN;
        if (Number.isFinite(statusCode) && statusCode >= 400 && statusCode < 500) {
          res.status(statusCode).json({
            error: error instanceof Error ? error.message : 'Request rejected',
            ...(customCode ? { code: customCode } : {}),
          });
          return;
        }
        next(error);
      }
    },
  );

  return router;
}

export const syncOperationsRouter = createSyncRouter();
