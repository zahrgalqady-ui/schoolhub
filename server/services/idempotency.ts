import { and, eq } from 'drizzle-orm';
import { getDb, type AppDatabase } from '../db.ts';
import { computePayloadHash } from '../lib/canonicalHash.ts';
import { syncOperations } from '../schema.ts';

export type SyncOperationStatus =
  | 'processing'
  | 'completed'
  | 'failed'
  | 'expired'
  | 'needs_reconciliation';

export interface SyncOperationRecord {
  id: string;
  userId: string;
  operationId: string;
  entityType: string;
  entityId: string | null;
  operationType: string;
  payloadHash: string;
  status: SyncOperationStatus;
  httpStatus: number;
  responseBody: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date | null;
  compactedAt: Date | null;
}

export interface IdempotentMutationResult {
  httpStatus: number;
  body: Record<string, unknown>;
  entityId?: string | null;
}

export interface ExecuteIdempotentInput<TTx = unknown> {
  /** Authoritative user ID derived strictly from verified server session. */
  userId: string;
  /** Client-generated stable operation identifier (scoped per user). */
  operationId: string;
  entityType: string;
  operationType: string;
  payload: unknown;
  /** Business mutation executed inside the same PostgreSQL transaction. */
  execute: (tx: TTx) => Promise<IdempotentMutationResult>;
}

export interface ExecuteIdempotentOutput {
  replayed: boolean;
  httpStatus: number;
  body: Record<string, unknown>;
  operation: SyncOperationRecord;
}

export class IdempotencyValidationError extends Error {
  public readonly statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = 'IdempotencyValidationError';
  }
}

export class IdempotencyConflictError extends Error {
  public readonly statusCode = 409;
  public readonly code = 'IDEMPOTENCY_CONFLICT';
  constructor(message = 'Operation ID has already been used with a different payload') {
    super(message);
    this.name = 'IdempotencyConflictError';
  }
}

export class IdempotencyInProgressError extends Error {
  public readonly statusCode = 409;
  public readonly code = 'OPERATION_IN_PROGRESS';
  constructor(message = 'An identical operation is currently being processed') {
    super(message);
    this.name = 'IdempotencyInProgressError';
  }
}

export class IdempotencyExpiredError extends Error {
  public readonly statusCode = 409;
  public readonly code = 'OPERATION_EXPIRED';
  public readonly entityId: string | null;
  constructor(
    entityId: string | null = null,
    message = 'This operation already completed and its cached response has expired; do not re-execute blindly',
  ) {
    super(message);
    this.name = 'IdempotencyExpiredError';
    this.entityId = entityId;
  }
}

export class IdempotencyReconciliationRequiredError extends Error {
  public readonly statusCode = 409;
  public readonly code = 'OPERATION_NEEDS_RECONCILIATION';
  public readonly entityId: string | null;
  constructor(
    entityId: string | null = null,
    message = 'Operation processing stalled and requires reconciliation before retrying',
  ) {
    super(message);
    this.name = 'IdempotencyReconciliationRequiredError';
    this.entityId = entityId;
  }
}

const DEFAULT_OPERATION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const OPERATION_ID_REGEX = /^[a-zA-Z0-9._:-]{1,128}$/;

export function validateOperationId(operationId: string): string {
  const trimmed = operationId.trim();
  if (!OPERATION_ID_REGEX.test(trimmed)) {
    throw new IdempotencyValidationError(
      'Invalid operation ID format. Must be 1-128 characters (alphanumeric, dot, underscore, colon, or hyphen).',
    );
  }
  return trimmed;
}

function toOperationRecord(row: typeof syncOperations.$inferSelect): SyncOperationRecord {
  const validStatus: SyncOperationStatus =
    row.status === 'completed' ||
    row.status === 'failed' ||
    row.status === 'expired' ||
    row.status === 'needs_reconciliation'
      ? row.status
      : 'processing';

  return {
    id: row.id,
    userId: row.userId,
    operationId: row.operationId,
    entityType: row.entityType,
    entityId: row.entityId ?? null,
    operationType: row.operationType,
    payloadHash: row.payloadHash,
    status: validStatus,
    httpStatus: row.httpStatus,
    responseBody: (row.responseBody ?? {}) as Record<string, unknown>,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    expiresAt: row.expiresAt ?? null,
    compactedAt: row.compactedAt ?? null,
  };
}

/**
 * Executes a business mutation and records its idempotency entry atomically
 * inside a single PostgreSQL transaction using Drizzle ORM.
 *
 * Concurrency safety:
 * - Attempts `INSERT ... ON CONFLICT (user_id, operation_id) DO NOTHING`.
 * - If another concurrent transaction holds the unique slot, PostgreSQL blocks
 *   the conflicting insert until the first transaction commits or rolls back.
 * - If the first transaction commits, the second reads the committed row via
 *   `SELECT ... FOR UPDATE`, verifies the canonical SHA-256 payload hash, and
 *   either replays the stored response or throws `IdempotencyConflictError`.
 * - If the business mutation throws, the entire transaction rolls back so no
 *   partial mutation or misleading `completed` record persists.
 */
export async function executeIdempotentOperation(
  input: ExecuteIdempotentInput<Parameters<Parameters<AppDatabase['transaction']>[0]>[0]>,
  dbOverride?: AppDatabase,
): Promise<ExecuteIdempotentOutput> {
  const userId = input.userId.trim();
  if (!userId) {
    throw new IdempotencyValidationError('Authenticated user ID is required');
  }

  const operationId = validateOperationId(input.operationId);
  const entityType = input.entityType.trim();
  const operationType = input.operationType.trim().toUpperCase();
  if (!entityType || !operationType) {
    throw new IdempotencyValidationError('entityType and operationType are required');
  }

  const payloadHash = computePayloadHash({
    entityType,
    operationType,
    payload: input.payload,
  });

  const db = dbOverride ?? getDb();
  const expiresAt = new Date(Date.now() + DEFAULT_OPERATION_TTL_MS);

  return db.transaction(async (tx) => {
    const insertedRows = await tx
      .insert(syncOperations)
      .values({
        userId,
        operationId,
        entityType,
        operationType,
        payloadHash,
        status: 'processing',
        httpStatus: 200,
        responseBody: {},
        expiresAt,
      })
      .onConflictDoNothing({
        target: [syncOperations.userId, syncOperations.operationId],
      })
      .returning();

    const claimed = insertedRows[0];

    if (!claimed) {
      // Lock the existing row so concurrent requests observe the final committed state.
      const existingRows = await tx
        .select()
        .from(syncOperations)
        .where(
          and(
            eq(syncOperations.userId, userId),
            eq(syncOperations.operationId, operationId),
          ),
        )
        .for('update')
        .limit(1);

      const existing = existingRows[0];
      if (!existing) {
        // Rare race where the winning row was removed mid-flight.
        throw new IdempotencyInProgressError();
      }

      if (existing.payloadHash !== payloadHash) {
        throw new IdempotencyConflictError();
      }

      if (existing.status === 'processing') {
        throw new IdempotencyInProgressError();
      }

      if (existing.status === 'needs_reconciliation') {
        throw new IdempotencyReconciliationRequiredError(existing.entityId ?? null);
      }

      if (existing.status === 'expired') {
        throw new IdempotencyExpiredError(existing.entityId ?? null);
      }

      const record = toOperationRecord(existing);
      return {
        replayed: true,
        httpStatus: record.httpStatus,
        body: record.responseBody,
        operation: record,
      };
    }

    // Winner executes the business mutation inside the exact same transaction.
    const mutationResult = await input.execute(tx);

    const [updated] = await tx
      .update(syncOperations)
      .set({
        status: 'completed',
        httpStatus: mutationResult.httpStatus,
        responseBody: mutationResult.body,
        entityId: mutationResult.entityId ?? null,
        updatedAt: new Date(),
      })
      .where(eq(syncOperations.id, claimed.id))
      .returning();

    const record = toOperationRecord(updated);
    return {
      replayed: false,
      httpStatus: record.httpStatus,
      body: record.responseBody,
      operation: record,
    };
  });
}

/**
 * Fetches an idempotency operation record strictly scoped to the authenticated user.
 * Returns `null` if the operation does not exist OR belongs to a different user,
 * preventing cross-user result disclosure and enumeration.
 */
export async function getSyncOperationForUser(
  userId: string,
  operationId: string,
  dbOverride?: AppDatabase,
): Promise<SyncOperationRecord | null> {
  const normalizedOpId = validateOperationId(operationId);
  const db = dbOverride ?? getDb();

  const rows = await db
    .select()
    .from(syncOperations)
    .where(
      and(
        eq(syncOperations.userId, userId),
        eq(syncOperations.operationId, normalizedOpId),
      ),
    )
    .limit(1);

  return rows[0] ? toOperationRecord(rows[0]) : null;
}

/**
 * Compacts expired response bodies while RETAINING the durable operation identity
 * row (`user_id`, `operation_id`, `payload_hash`, `entity_id`, `http_status`) so
 * old operation IDs can NEVER accidentally re-execute a duplicate mutation.
 */
export async function compactExpiredSyncOperations(
  now: Date = new Date(),
  dbOverride?: AppDatabase,
): Promise<number> {
  const { inArray, lt } = await import('drizzle-orm');
  const db = dbOverride ?? getDb();
  const rows = await db
    .update(syncOperations)
    .set({
      status: 'expired',
      responseBody: { compacted: true },
      compactedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        inArray(syncOperations.status, ['completed', 'failed']),
        lt(syncOperations.expiresAt, now),
      ),
    )
    .returning({ id: syncOperations.id });
  return rows.length;
}

/**
 * Transitions stale `processing` records older than `maxAgeMs` to
 * `needs_reconciliation`. Never deletes them or allows blind re-execution.
 */
export async function recoverStaleProcessingOperations(
  maxAgeMs: number = 5 * 60 * 1000,
  now: Date = new Date(),
  dbOverride?: AppDatabase,
): Promise<number> {
  const { lt } = await import('drizzle-orm');
  const cutoff = new Date(now.getTime() - maxAgeMs);
  const db = dbOverride ?? getDb();
  const rows = await db
    .update(syncOperations)
    .set({
      status: 'needs_reconciliation',
      updatedAt: now,
    })
    .where(and(eq(syncOperations.status, 'processing'), lt(syncOperations.updatedAt, cutoff)))
    .returning({ id: syncOperations.id });
  return rows.length;
}

