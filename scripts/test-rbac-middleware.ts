import assert from 'node:assert/strict';
import type { Request, Response } from 'express';
import { parseRbacMode, resolveRbacModeConfig } from '../server/env.ts';
import {
  isValidPermissionCode,
  requirePermission,
  safeRoutePath,
  type PermissionEvaluator,
  type ShadowMismatchEvent,
} from '../server/middleware/rbac.ts';
import type { PermissionEvaluationResult } from '../server/services/permission.service.ts';

interface MockResState {
  statusCode: number | null;
  body: unknown;
}

function createMockReq(overrides: Partial<Request> = {}): Request {
  return {
    method: 'GET',
    originalUrl: '/api/test?token=secret-query',
    url: '/api/test?token=secret-query',
    baseUrl: '',
    headers: {},
    query: {},
    params: {},
    body: {},
    ...overrides,
  } as unknown as Request;
}

function createMockRes(): { res: Response; state: MockResState } {
  const state: MockResState = { statusCode: null, body: null };
  const res = {
    status(code: number) {
      state.statusCode = code;
      return res;
    },
    json(payload: unknown) {
      state.body = payload;
      return res;
    },
  } as unknown as Response;
  return { res, state };
}

function createMockUser(role: 'admin' | 'teacher' | 'student' | 'parent', id = 'user-server-id') {
  return {
    id,
    username: 'testuser',
    email: 'test@example.com',
    fullName: 'Test User',
    role,
    preferredLang: 'en' as const,
    isActive: true,
    createdAt: new Date().toISOString(),
  };
}

async function captureConsole<T>(
  fn: () => Promise<T> | T,
): Promise<{ result: T; warns: string[]; infos: string[] }> {
  const origWarn = console.warn;
  const origInfo = console.info;
  const warns: string[] = [];
  const infos: string[] = [];

  console.warn = (...args: unknown[]) => {
    warns.push(args.map((a) => String(a)).join(' '));
  };
  console.info = (...args: unknown[]) => {
    infos.push(args.map((a) => String(a)).join(' '));
  };

  try {
    const result = await fn();
    return { result, warns, infos };
  } finally {
    console.warn = origWarn;
    console.info = origInfo;
  }
}

let passed = 0;
let failed = 0;

async function run(id: string, name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    passed += 1;
    console.info(`[PASS] ${id}: ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`[FAIL] ${id}: ${name}`);
    console.error(error);
  }
}

async function main(): Promise<void> {
  // 1. Missing RBAC_MODE resolves to legacy (no invalid warning)
  await run('MODE-1', '[unit] Missing RBAC_MODE resolves strictly to legacy without invalid warning', () => {
    assert.deepEqual(resolveRbacModeConfig(undefined), { mode: 'legacy', isInvalid: false });
    assert.deepEqual(resolveRbacModeConfig(''), { mode: 'legacy', isInvalid: false });
    assert.deepEqual(resolveRbacModeConfig('   '), { mode: 'legacy', isInvalid: false });
    assert.equal(parseRbacMode(undefined), 'legacy');
  });

  // 2. Invalid RBAC_MODE resolves to legacy (with isInvalid = true)
  await run('MODE-2', '[unit] Invalid or unknown RBAC_MODE resolves strictly to legacy with warning flag', () => {
    assert.deepEqual(resolveRbacModeConfig('strict'), { mode: 'legacy', isInvalid: true });
    assert.deepEqual(resolveRbacModeConfig('enforce'), { mode: 'legacy', isInvalid: true });
    assert.deepEqual(resolveRbacModeConfig('true'), { mode: 'legacy', isInvalid: true });
    assert.deepEqual(resolveRbacModeConfig('SHADOW_MODE'), { mode: 'legacy', isInvalid: true });
    assert.equal(parseRbacMode('shadow'), 'shadow');
    assert.equal(parseRbacMode('ENFORCED'), 'enforced');
  });

  // C4: Valid values with surrounding whitespace / uppercase never emit invalid warning flag
  await run(
    'MODE-3',
    '[unit] Valid RBAC_MODE values with whitespace or uppercase do not trigger invalid warning',
    () => {
      assert.deepEqual(resolveRbacModeConfig('shadow'), { mode: 'shadow', isInvalid: false });
      assert.deepEqual(resolveRbacModeConfig(' SHADOW '), { mode: 'shadow', isInvalid: false });
      assert.deepEqual(resolveRbacModeConfig('Enforced'), { mode: 'enforced', isInvalid: false });
      assert.deepEqual(resolveRbacModeConfig(' legacy '), { mode: 'legacy', isInvalid: false });
    },
  );

  // 3 & 4. Explicit legacy mode preserves outcome and never calls permission service
  await run(
    'LEGACY-1',
    '[mock] Legacy mode passes through and never calls permission service',
    async () => {
      let called = false;
      const evaluator: PermissionEvaluator = {
        async evaluatePermission() {
          called = true;
          throw new Error('Should never be called in legacy mode');
        },
      };

      const middleware = requirePermission('students.read', { mode: 'legacy', evaluator });
      const req = createMockReq({ authUser: createMockUser('student') });
      const { res, state } = createMockRes();
      let nextCount = 0;

      await middleware(req, res, () => {
        nextCount += 1;
      });

      assert.equal(nextCount, 1);
      assert.equal(called, false);
      assert.equal(state.statusCode, null);
    },
  );

  // 5. Shadow mode does not change existing authorization outcome (known allow vs dynamic deny)
  await run(
    'SHADOW-1',
    '[mock] Shadow mode never blocks or grants access (known allow vs dynamic deny)',
    async () => {
      const evaluator: PermissionEvaluator = {
        async evaluatePermission(userId, permissionCode): Promise<PermissionEvaluationResult> {
          return {
            granted: false,
            reason: 'ROLE_NOT_ASSIGNED',
            userId,
            permissionCode,
          };
        },
      };

      const mismatches: ShadowMismatchEvent[] = [];
      const middleware = requirePermission('students.read', {
        mode: 'shadow',
        legacyRoles: ['admin', 'teacher'],
        evaluator,
        onShadowMismatch: (evt) => mismatches.push(evt),
      });

      const req = createMockReq({ authUser: createMockUser('teacher') });
      const { res, state } = createMockRes();
      let nextCount = 0;

      await middleware(req, res, () => {
        nextCount += 1;
      });

      assert.equal(nextCount, 1);
      assert.equal(state.statusCode, null);
      assert.equal(mismatches.length, 1);
      assert.equal(mismatches[0]?.legacyDecision, 'allow');
      assert.equal(mismatches[0]?.dynamicDecision, 'deny');
    },
  );

  // 6. Shadow service errors do not block requests and call next() exactly once
  await run(
    'SHADOW-2',
    '[mock] Shadow mode swallows permission service errors and calls next() exactly once',
    async () => {
      const evaluator: PermissionEvaluator = {
        async evaluatePermission() {
          throw new Error('Connection terminated unexpectedly');
        },
      };

      const { warns, result: nextCount } = await captureConsole(async () => {
        const middleware = requirePermission('students.read', {
          mode: 'shadow',
          legacyRoles: ['admin'],
          evaluator,
        });
        const req = createMockReq({ authUser: createMockUser('admin') });
        const { res, state } = createMockRes();
        let calls = 0;

        await middleware(req, res, () => {
          calls += 1;
        });

        assert.equal(state.statusCode, null);
        return calls;
      });

      assert.equal(nextCount, 1);
      assert.equal(warns.length, 1);
      assert.ok(!warns[0]?.includes('terminated'));
    },
  );

  // 7. Shadow mismatches exclude sensitive data (no query string, tokens, user IDs, emails, raw path)
  await run(
    'SHADOW-3',
    '[mock] Shadow mismatch payload contains no sensitive user, path, or query data',
    async () => {
      const evaluator: PermissionEvaluator = {
        async evaluatePermission(userId, permissionCode): Promise<PermissionEvaluationResult> {
          return {
            granted: true,
            reason: 'USER_EXPLICIT_GRANT',
            userId,
            permissionCode,
          };
        },
      };

      const mismatches: ShadowMismatchEvent[] = [];
      const middleware = requirePermission('users.manage', {
        mode: 'shadow',
        legacyRoles: ['admin'],
        evaluator,
        onShadowMismatch: (evt) => mismatches.push(evt),
      });

      const req = createMockReq({
        authUser: createMockUser('student', 'secret-user-uuid-999'),
        originalUrl: '/api/users/550e8400-e29b-41d4-a716-446655440000?secret=topsecret',
      });
      const { res } = createMockRes();

      await middleware(req, res, () => {});

      assert.equal(mismatches.length, 1);
      assert.equal(mismatches[0]?.legacyDecision, 'deny');
      assert.equal(mismatches[0]?.dynamicDecision, 'allow');
      const serialized = JSON.stringify(mismatches[0]);
      assert.ok(!serialized.includes('secret-user-uuid-999'));
      assert.ok(!serialized.includes('550e8400-e29b-41d4-a716-446655440000'));
      assert.ok(!serialized.includes('topsecret'));
      assert.ok(!serialized.includes('test@example.com'));
      assert.equal(mismatches[0]?.path, '[unmatched-route]');
    },
  );

  // C1: Unknown legacy decision must NOT record mismatch (dynamic allow & deny)
  await run(
    'SHADOW-C1-1',
    '[mock] Shadow mode does not record mismatch when legacyDecision is unknown (allow or deny)',
    async () => {
      for (const granted of [true, false]) {
        const mismatches: ShadowMismatchEvent[] = [];
        const evaluator: PermissionEvaluator = {
          async evaluatePermission(userId, permissionCode): Promise<PermissionEvaluationResult> {
            return {
              granted,
              reason: granted ? 'ROLE_ASSIGNED' : 'ROLE_NOT_ASSIGNED',
              userId,
              permissionCode,
            };
          },
        };

        const middleware = requirePermission('students.read', {
          mode: 'shadow',
          evaluator,
          onShadowMismatch: (evt) => mismatches.push(evt),
        });

        let nextCount = 0;
        const { res, state } = createMockRes();
        await middleware(createMockReq({ authUser: createMockUser('teacher') }), res, () => {
          nextCount += 1;
        });

        assert.equal(nextCount, 1);
        assert.equal(state.statusCode, null);
        assert.equal(mismatches.length, 0);
      }
    },
  );

  // C1: Matching known legacy and dynamic decisions must NOT record mismatch
  await run(
    'SHADOW-C1-2',
    '[mock] Shadow mode does not record mismatch when known legacy and dynamic decisions agree',
    async () => {
      const mismatches: ShadowMismatchEvent[] = [];
      const evaluatorAllow: PermissionEvaluator = {
        async evaluatePermission(userId, permissionCode): Promise<PermissionEvaluationResult> {
          return { granted: true, reason: 'ROLE_ASSIGNED', userId, permissionCode };
        },
      };
      const evaluatorDeny: PermissionEvaluator = {
        async evaluatePermission(userId, permissionCode): Promise<PermissionEvaluationResult> {
          return { granted: false, reason: 'ROLE_NOT_ASSIGNED', userId, permissionCode };
        },
      };

      const mAllow = requirePermission('students.read', {
        mode: 'shadow',
        legacyRoles: ['admin', 'teacher'],
        evaluator: evaluatorAllow,
        onShadowMismatch: (evt) => mismatches.push(evt),
      });
      const mDeny = requirePermission('users.manage', {
        mode: 'shadow',
        legacyRoles: ['admin'],
        evaluator: evaluatorDeny,
        onShadowMismatch: (evt) => mismatches.push(evt),
      });

      await mAllow(createMockReq({ authUser: createMockUser('teacher') }), createMockRes().res, () => {});
      await mDeny(createMockReq({ authUser: createMockUser('student') }), createMockRes().res, () => {});

      assert.equal(mismatches.length, 0);
    },
  );

  // C2: Missing authUser and missing authUser.id skip evaluator and call next() once
  await run(
    'SHADOW-C2-1',
    '[mock] Shadow mode skips evaluation on missing authUser or authUser.id and calls next() once',
    async () => {
      let evalCalls = 0;
      const evaluator: PermissionEvaluator = {
        async evaluatePermission() {
          evalCalls += 1;
          throw new Error('Should not be called');
        },
      };
      const middleware = requirePermission('students.read', {
        mode: 'shadow',
        legacyRoles: ['admin'],
        evaluator,
      });

      let nextCount1 = 0;
      await middleware(createMockReq(), createMockRes().res, () => {
        nextCount1 += 1;
      });
      let nextCount2 = 0;
      await middleware(
        createMockReq({ authUser: createMockUser('admin', '') }),
        createMockRes().res,
        () => {
          nextCount2 += 1;
        },
      );

      assert.equal(evalCalls, 0);
      assert.equal(nextCount1, 1);
      assert.equal(nextCount2, 1);
    },
  );

  // C2: Observer throws -> swallowed safely, next() called exactly once
  await run(
    'SHADOW-C2-2',
    '[mock] Shadow mode swallows observer exceptions and invokes next() exactly once',
    async () => {
      const evaluator: PermissionEvaluator = {
        async evaluatePermission(userId, permissionCode): Promise<PermissionEvaluationResult> {
          return { granted: false, reason: 'ROLE_NOT_ASSIGNED', userId, permissionCode };
        },
      };

      const { warns, result: nextCount } = await captureConsole(async () => {
        const middleware = requirePermission('students.read', {
          mode: 'shadow',
          legacyRoles: ['admin'],
          evaluator,
          onShadowMismatch: () => {
            throw new Error('Observer failure');
          },
        });

        let calls = 0;
        await middleware(createMockReq({ authUser: createMockUser('admin') }), createMockRes().res, () => {
          calls += 1;
        });
        return calls;
      });

      assert.equal(nextCount, 1);
      assert.equal(warns.length, 1);
      assert.ok(warns[0]?.includes('observer error'));
    },
  );

  // C2: Downstream synchronous exception in next() is NOT swallowed and never invokes next() twice
  await run(
    'SHADOW-C2-3',
    '[mock] Downstream synchronous exception in next() propagates without double next() invocation',
    async () => {
      const evaluator: PermissionEvaluator = {
        async evaluatePermission(userId, permissionCode): Promise<PermissionEvaluationResult> {
          return { granted: true, reason: 'ROLE_ASSIGNED', userId, permissionCode };
        },
      };

      const middleware = requirePermission('students.read', {
        mode: 'shadow',
        legacyRoles: ['admin'],
        evaluator,
      });

      let nextCount = 0;
      let caught: unknown = null;
      try {
        await middleware(createMockReq({ authUser: createMockUser('admin') }), createMockRes().res, () => {
          nextCount += 1;
          throw new Error('Downstream route boom');
        });
      } catch (err) {
        caught = err;
      }

      assert.equal(nextCount, 1);
      assert.ok(caught instanceof Error);
      assert.equal(caught.message, 'Downstream route boom');
    },
  );

  // C3: Route path sanitization across numeric ID, UUID, and path + query string
  await run(
    'LOG-C3-1',
    '[mock/unit] Sensitive path IDs, UUIDs, and query tokens never appear in RBAC logs',
    async () => {
      const sensitivePaths = [
        '/api/students/123456',
        '/api/users/550e8400-e29b-41d4-a716-446655440000',
        '/api/students/123456/grades?token=secret',
      ];

      // When Express route template exists, preserve template only
      assert.equal(
        safeRoutePath(
          createMockReq({
            baseUrl: '/api/students',
            route: { path: '/:id' } as unknown as Request['route'],
            originalUrl: '/api/students/123456?token=secret',
          }),
        ),
        '/api/students/:id',
      );

      // Without route template, all RBAC log sites emit '[unmatched-route]'
      const { warns } = await captureConsole(async () => {
        for (const originalUrl of sensitivePaths) {
          const req = createMockReq({
            authUser: createMockUser('student', 'user-uuid-hidden'),
            originalUrl,
            url: originalUrl,
          });

          // Shadow mismatch default log
          const shadowMismatch = requirePermission('students.read', {
            mode: 'shadow',
            legacyRoles: ['admin'],
            evaluator: {
              async evaluatePermission(userId, permissionCode) {
                return { granted: true, reason: 'USER_EXPLICIT_GRANT', userId, permissionCode };
              },
            },
          });
          await shadowMismatch(req, createMockRes().res, () => {});

          // Shadow evaluation error log
          const shadowError = requirePermission('students.read', {
            mode: 'shadow',
            legacyRoles: ['admin'],
            evaluator: {
              async evaluatePermission() {
                throw new Error('DB down');
              },
            },
          });
          await shadowError(req, createMockRes().res, () => {});

          // Enforced 403 log
          const enforced403 = requirePermission('students.read', {
            mode: 'enforced',
            evaluator: {
              async evaluatePermission(userId, permissionCode) {
                return { granted: false, reason: 'ROLE_NOT_ASSIGNED', userId, permissionCode };
              },
            },
          });
          await enforced403(req, createMockRes().res, () => {});

          // Enforced 503 log
          const enforced503 = requirePermission('students.read', {
            mode: 'enforced',
            evaluator: {
              async evaluatePermission(userId, permissionCode) {
                return { granted: false, reason: 'DATABASE_ERROR', userId, permissionCode };
              },
            },
          });
          await enforced503(req, createMockRes().res, () => {});
        }
      });

      assert.equal(warns.length, sensitivePaths.length * 4);
      const joined = warns.join('\n');
      assert.ok(!joined.includes('123456'));
      assert.ok(!joined.includes('550e8400-e29b-41d4-a716-446655440000'));
      assert.ok(!joined.includes('token=secret'));
      assert.ok(!joined.includes('user-uuid-hidden'));
      assert.ok(joined.includes('[unmatched-route]'));
    },
  );

  // 8. Enforced mode allows an explicitly granted permission
  await run(
    'ENFORCED-1',
    '[mock] Enforced mode allows an explicitly granted permission',
    async () => {
      const evaluator: PermissionEvaluator = {
        async evaluatePermission(userId, permissionCode): Promise<PermissionEvaluationResult> {
          return {
            granted: true,
            reason: 'USER_EXPLICIT_GRANT',
            userId,
            permissionCode,
          };
        },
      };

      const middleware = requirePermission('students.read', { mode: 'enforced', evaluator });
      const req = createMockReq({ authUser: createMockUser('teacher') });
      const { res, state } = createMockRes();
      let nextCount = 0;

      await middleware(req, res, () => {
        nextCount += 1;
      });

      assert.equal(nextCount, 1);
      assert.equal(state.statusCode, null);
    },
  );

  // 9. Enforced mode denies an explicitly denied permission
  await run(
    'ENFORCED-2',
    '[mock] Enforced mode returns 403 for explicit user deny',
    async () => {
      const evaluator: PermissionEvaluator = {
        async evaluatePermission(userId, permissionCode): Promise<PermissionEvaluationResult> {
          return {
            granted: false,
            reason: 'USER_EXPLICIT_DENY',
            userId,
            permissionCode,
          };
        },
      };

      const { result: state } = await captureConsole(async () => {
        const middleware = requirePermission('students.read', { mode: 'enforced', evaluator });
        const req = createMockReq({ authUser: createMockUser('teacher') });
        const { res, state: s } = createMockRes();
        let nextCalled = false;
        await middleware(req, res, () => {
          nextCalled = true;
        });
        assert.equal(nextCalled, false);
        return s;
      });

      assert.equal(state.statusCode, 403);
    },
  );

  // 10. Enforced mode denies an unknown permission code
  await run(
    'ENFORCED-3',
    '[mock] Enforced mode returns 403 for unknown permission code',
    async () => {
      const evaluator: PermissionEvaluator = {
        async evaluatePermission(userId, permissionCode): Promise<PermissionEvaluationResult> {
          return {
            granted: false,
            reason: 'PERMISSION_NOT_FOUND',
            userId,
            permissionCode,
          };
        },
      };

      const { result: state } = await captureConsole(async () => {
        const middleware = requirePermission('unknown.permission', { mode: 'enforced', evaluator });
        const req = createMockReq({ authUser: createMockUser('admin') });
        const { res, state: s } = createMockRes();
        let nextCalled = false;
        await middleware(req, res, () => {
          nextCalled = true;
        });
        assert.equal(nextCalled, false);
        return s;
      });

      assert.equal(state.statusCode, 403);
    },
  );

  // 11. Enforced mode returns 503 on permission service/database errors
  await run(
    'ENFORCED-4',
    '[mock] Enforced mode returns 503 on DATABASE_ERROR and thrown exceptions without leaking details',
    async () => {
      const dbErrorEvaluator: PermissionEvaluator = {
        async evaluatePermission(userId, permissionCode): Promise<PermissionEvaluationResult> {
          return {
            granted: false,
            reason: 'DATABASE_ERROR',
            userId,
            permissionCode,
            details: 'password authentication failed for user postgres',
          };
        },
      };
      const throwEvaluator: PermissionEvaluator = {
        async evaluatePermission() {
          throw new Error('relation "schoolhub.permissions" does not exist');
        },
      };

      await captureConsole(async () => {
        const m1 = requirePermission('students.read', {
          mode: 'enforced',
          evaluator: dbErrorEvaluator,
        });
        const { res: r1, state: s1 } = createMockRes();
        await m1(createMockReq({ authUser: createMockUser('admin') }), r1, () => {
          throw new Error('Should not call next()');
        });
        assert.equal(s1.statusCode, 503);
        assert.ok(!JSON.stringify(s1.body).includes('password'));

        const m2 = requirePermission('students.read', {
          mode: 'enforced',
          evaluator: throwEvaluator,
        });
        const { res: r2, state: s2 } = createMockRes();
        await m2(createMockReq({ authUser: createMockUser('admin') }), r2, () => {
          throw new Error('Should not call next()');
        });
        assert.equal(s2.statusCode, 503);
        assert.ok(!JSON.stringify(s2.body).includes('relation'));
      });
    },
  );

  // 12. Unauthenticated requests return 401 in enforced mode
  await run(
    'ENFORCED-5',
    '[mock] Enforced mode returns 401 when req.authUser is missing',
    async () => {
      let called = false;
      const evaluator: PermissionEvaluator = {
        async evaluatePermission() {
          called = true;
          throw new Error('Should not call evaluator without authUser');
        },
      };

      const middleware = requirePermission('students.read', { mode: 'enforced', evaluator });
      const { res, state } = createMockRes();
      let nextCalled = false;

      await middleware(createMockReq(), res, () => {
        nextCalled = true;
      });

      assert.equal(nextCalled, false);
      assert.equal(called, false);
      assert.equal(state.statusCode, 401);
    },
  );

  // 13. No implicit administrator bypass
  await run(
    'ENFORCED-6',
    '[mock] Admin role is NOT automatically bypassed in enforced mode',
    async () => {
      const evaluator: PermissionEvaluator = {
        async evaluatePermission(userId, permissionCode): Promise<PermissionEvaluationResult> {
          return {
            granted: false,
            reason: 'ROLE_NOT_ASSIGNED',
            userId,
            permissionCode,
          };
        },
      };

      const { result: state } = await captureConsole(async () => {
        const middleware = requirePermission('users.manage', { mode: 'enforced', evaluator });
        const { res, state: s } = createMockRes();
        await middleware(createMockReq({ authUser: createMockUser('admin') }), res, () => {
          throw new Error('Admin must not bypass enforced permission denial');
        });
        return s;
      });

      assert.equal(state.statusCode, 403);
    },
  );

  // 14. Client-supplied user IDs are ignored
  await run(
    'SEC-1',
    '[mock] Client-supplied userId in body/query/params/headers is ignored',
    async () => {
      let observedUserId = '';
      const evaluator: PermissionEvaluator = {
        async evaluatePermission(userId, permissionCode): Promise<PermissionEvaluationResult> {
          observedUserId = userId;
          return {
            granted: false,
            reason: 'ROLE_NOT_ASSIGNED',
            userId,
            permissionCode,
          };
        },
      };

      const { result: state } = await captureConsole(async () => {
        const middleware = requirePermission('students.read', { mode: 'enforced', evaluator });
        const req = createMockReq({
          authUser: createMockUser('student', 'real-server-user-id'),
          body: { userId: 'spoofed-admin-body' },
          query: { userId: 'spoofed-admin-query' },
          params: { userId: 'spoofed-admin-param' },
          headers: { 'x-user-id': 'spoofed-admin-header' },
        });
        const { res, state: s } = createMockRes();
        await middleware(req, res, () => {});
        return s;
      });

      assert.equal(observedUserId, 'real-server-user-id');
      assert.equal(state.statusCode, 403);
    },
  );

  // 15. Malformed permission codes are rejected safely
  await run(
    'SEC-2',
    '[unit/mock] Malformed permission codes are rejected with 403 without calling evaluator',
    async () => {
      assert.equal(isValidPermissionCode(''), false);
      assert.equal(isValidPermissionCode('   '), false);
      assert.equal(isValidPermissionCode('INVALID'), false);
      assert.equal(isValidPermissionCode('students.'), false);
      assert.equal(isValidPermissionCode('.read'), false);
      assert.equal(isValidPermissionCode('students read'), false);
      assert.equal(isValidPermissionCode('students.read; DROP TABLE users'), false);
      assert.equal(isValidPermissionCode('students.read'), true);
      assert.equal(isValidPermissionCode('attendance.reports.read'), true);

      let called = false;
      const evaluator: PermissionEvaluator = {
        async evaluatePermission() {
          called = true;
          throw new Error('Must not call evaluator for malformed code');
        },
      };

      const middleware = requirePermission('BAD CODE!!', { mode: 'enforced', evaluator });
      const { res, state } = createMockRes();
      await middleware(createMockReq({ authUser: createMockUser('admin') }), res, () => {
        throw new Error('Should not call next()');
      });

      assert.equal(called, false);
      assert.equal(state.statusCode, 403);
    },
  );

  console.info('------------------------------------------------------------------');
  console.info(`R3.1-C RBAC Middleware Test Summary: ${passed}/${passed + failed} passed, ${failed} failed.`);
  console.info(
    'Integration tests (real PostgreSQL RBAC tables & live Express routes): BLOCKED (no PostgreSQL instance in container).',
  );
  console.info('------------------------------------------------------------------');

  if (failed > 0) {
    process.exit(1);
  }
}

void main();
