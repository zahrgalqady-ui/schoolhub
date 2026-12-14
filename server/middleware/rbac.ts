import type { NextFunction, Request, Response } from 'express';
import type { UserRole } from '../../shared/schemas.ts';
import { env, type RbacMode } from '../env.ts';
import {
  permissionService,
  type PermissionEvaluationResult,
} from '../services/permission.service.ts';

/**
 * Valid permission code format: non-empty lowercase/alphanumeric segments separated by '.'
 * Example: 'students.read', 'users.manage', 'attendance.reports.read'
 */
const PERMISSION_CODE_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

export function isValidPermissionCode(code: unknown): code is string {
  if (typeof code !== 'string') {
    return false;
  }
  const trimmed = code.trim();
  if (!trimmed || trimmed.length > 64) {
    return false;
  }
  return PERMISSION_CODE_PATTERN.test(trimmed);
}

export interface PermissionEvaluator {
  evaluatePermission(userId: string, permissionCode: string): Promise<PermissionEvaluationResult>;
}

export interface ShadowMismatchEvent {
  permissionCode: string;
  legacyDecision: 'allow' | 'deny' | 'unknown';
  dynamicDecision: 'allow' | 'deny';
  dynamicReason: string;
  method: string;
  path: string;
}

export interface RequirePermissionOptions {
  /**
   * Optional list of roles allowed by the existing legacy `requireRole(...)` check.
   * Required in `shadow` mode to compute a true side-by-side comparison without
   * altering the HTTP response or invoking legacy middleware twice.
   */
  legacyRoles?: readonly UserRole[];
  /**
   * Optional mode override (defaults to `env.rbacMode`). Primarily used for isolated testing.
   */
  mode?: RbacMode;
  /**
   * Optional permission evaluator override (defaults to `permissionService`).
   * Primarily used for isolated unit/mock testing without touching PostgreSQL.
   */
  evaluator?: PermissionEvaluator;
  /**
   * Optional non-sensitive mismatch observer callback for `shadow` mode.
   */
  onShadowMismatch?: (event: ShadowMismatchEvent) => void;
}

function defaultLogShadowMismatch(event: ShadowMismatchEvent): void {
  console.warn(
    `[RBAC:SHADOW] mismatch permission=${event.permissionCode} legacy=${event.legacyDecision} dynamic=${event.dynamicDecision} reason=${event.dynamicReason} method=${event.method} path=${event.path}`,
  );
}

export function safeRoutePath(req: Request): string {
  const routePath =
    typeof req.route?.path === 'string' && req.route.path.trim().length > 0
      ? req.route.path.trim()
      : null;

  if (routePath) {
    const base =
      typeof req.baseUrl === 'string' && req.baseUrl.trim().length > 0
        ? req.baseUrl.trim().replace(/\/+$/, '')
        : '';
    return `${base}${routePath.startsWith('/') ? routePath : `/${routePath}`}`;
  }

  return '[unmatched-route]';
}

/**
 * Reusable Dynamic RBAC middleware supporting three strictly separated modes:
 * - `legacy` (default): No-op pass-through; never queries the permission service.
 * - `shadow`: Observational only; evaluates dynamic permission safely without
 *   altering the request outcome. Never grants or denies access. Mismatches are
 *   recorded only when the legacy decision is known ('allow' or 'deny').
 * - `enforced`: Authoritative fail-closed dynamic check:
 *     - 401: Missing server-side `req.authUser` context
 *     - 403: Malformed/unknown permission code or denied decision
 *     - 503: Permission service / database evaluation error
 *
 * IMPORTANT SECURITY LIMITATIONS (R3.1):
 * - Does NOT implement data scope checks (school/sector/grade/group/assigned students).
 * - Does NOT implement resource ownership checks.
 * - A granted permission decision MUST NOT be treated as proof of resource ownership.
 * - Does NOT introduce caching or implicit administrator bypass.
 * - Identity is read exclusively from server-created `req.authUser.id`.
 */
export function requirePermission(
  permissionCode: string,
  options: RequirePermissionOptions = {},
) {
  const normalizedCode = typeof permissionCode === 'string' ? permissionCode.trim() : '';
  const codeIsValid = isValidPermissionCode(normalizedCode);

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const mode: RbacMode = options.mode ?? env.rbacMode;

    // 1. LEGACY (Mandatory Default): Strictly pass-through, zero DB calls.
    if (mode === 'legacy') {
      next();
      return;
    }

    const evaluator = options.evaluator ?? permissionService;
    const authUser = req.authUser;

    // 2. SHADOW: Observational only; never blocks, never grants, never throws.
    //    Single next() invocation is strictly outside all try/catch blocks.
    if (mode === 'shadow') {
      if (authUser && typeof authUser.id === 'string' && authUser.id.trim().length > 0) {
        const legacyDecision: 'allow' | 'deny' | 'unknown' = Array.isArray(options.legacyRoles)
          ? options.legacyRoles.includes(authUser.role)
            ? 'allow'
            : 'deny'
          : 'unknown';
        const isKnownLegacyDecision = legacyDecision === 'allow' || legacyDecision === 'deny';

        let mismatchEvent: ShadowMismatchEvent | null = null;

        if (!codeIsValid) {
          if (isKnownLegacyDecision) {
            mismatchEvent = {
              permissionCode: 'INVALID_PERMISSION_CODE',
              legacyDecision,
              dynamicDecision: 'deny',
              dynamicReason: 'INVALID_INPUT',
              method: req.method,
              path: safeRoutePath(req),
            };
          }
        } else {
          try {
            const result = await evaluator.evaluatePermission(authUser.id, normalizedCode);
            const dynamicDecision: 'allow' | 'deny' = result.granted ? 'allow' : 'deny';

            // C1: Record a mismatch ONLY when the legacy decision is known ('allow' | 'deny').
            if (isKnownLegacyDecision && legacyDecision !== dynamicDecision) {
              mismatchEvent = {
                permissionCode: normalizedCode,
                legacyDecision,
                dynamicDecision,
                dynamicReason: result.reason,
                method: req.method,
                path: safeRoutePath(req),
              };
            }
          } catch {
            // Shadow evaluation errors must NEVER affect the request outcome or leak sensitive data.
            console.warn(
              `[RBAC:SHADOW] evaluation error permission=${normalizedCode} method=${req.method} path=${safeRoutePath(req)}`,
            );
          }
        }

        if (mismatchEvent) {
          try {
            const onMismatch = options.onShadowMismatch ?? defaultLogShadowMismatch;
            onMismatch(mismatchEvent);
          } catch {
            // Shadow mismatch observer errors must NEVER affect the request outcome.
            console.warn(
              `[RBAC:SHADOW] observer error permission=${mismatchEvent.permissionCode} method=${req.method} path=${mismatchEvent.path}`,
            );
          }
        }
      }

      // C2: Owned single invocation outside permission evaluation and observer try/catch blocks.
      next();
      return;
    }

    // 3. ENFORCED: Authoritative fail-closed evaluation. No fallback to legacy.
    if (!authUser || typeof authUser.id !== 'string' || !authUser.id.trim()) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    if (!codeIsValid) {
      res.status(403).json({ error: 'Insufficient permissions' });
      return;
    }

    try {
      const result = await evaluator.evaluatePermission(authUser.id, normalizedCode);

      if (result.reason === 'DATABASE_ERROR') {
        console.warn(
          `[RBAC:ENFORCED] 503 service unavailable permission=${normalizedCode} method=${req.method} path=${safeRoutePath(req)}`,
        );
        res.status(503).json({ error: 'Authorization service unavailable' });
        return;
      }

      if (!result.granted) {
        console.warn(
          `[RBAC:ENFORCED] 403 denied permission=${normalizedCode} reason=${result.reason} method=${req.method} path=${safeRoutePath(req)}`,
        );
        res.status(403).json({ error: 'Insufficient permissions' });
        return;
      }

      next();
    } catch {
      // Fail closed with 503; never leak internal exception details.
      console.warn(
        `[RBAC:ENFORCED] 503 evaluation exception permission=${normalizedCode} method=${req.method} path=${safeRoutePath(req)}`,
      );
      res.status(503).json({ error: 'Authorization service unavailable' });
    }
  };
}
