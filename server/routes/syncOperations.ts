import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.ts';
import { validateRequest } from '../middleware/validate.ts';
import {
  getSyncOperationForUser,
  IdempotencyValidationError,
} from '../services/idempotency.ts';

export const syncOperationsRouter = Router();

const operationIdParamsSchema = z.object({
  operationId: z
    .string()
    .trim()
    .min(1, 'Operation ID is required')
    .max(128, 'Operation ID is too long')
    .regex(/^[a-zA-Z0-9._:-]+$/, 'Invalid operation ID format'),
});

// All sync operation lookups require a validated server session.
syncOperationsRouter.use(requireAuth);

/**
 * GET /api/sync/operations/:operationId
 * Returns the recorded execution status and original response strictly for the
 * authenticated session owner (`req.authUser.id`). Operations owned by other
 * users return 404 to prevent cross-account disclosure.
 */
syncOperationsRouter.get(
  '/operations/:operationId',
  validateRequest({ params: operationIdParamsSchema }),
  async (req, res, next) => {
    try {
      const authUser = req.authUser!;
      const { operationId } = operationIdParamsSchema.parse(req.params);

      const operation = await getSyncOperationForUser(authUser.id, operationId);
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
