import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Request, Response } from 'express';
import { env } from '../server/env.ts';
import { requireAuth, requireRole } from '../server/middleware/auth.ts';
import { requirePermission, type PermissionEvaluator } from '../server/middleware/rbac.ts';
import { academicYearsRouter } from '../server/routes/academicYears.ts';
import { periodsRouter } from '../server/routes/periods.ts';
import { roomsRouter } from '../server/routes/rooms.ts';
import { subjectsRouter } from '../server/routes/subjects.ts';
import type { UserRole } from '../shared/schemas.ts';

interface MockResState {
  statusCode: number | null;
  body: unknown;
}

function createMockReq(role?: UserRole): Request {
  return {
    method: 'GET',
    originalUrl: '/api/wave1-test',
    url: '/api/wave1-test',
    baseUrl: '',
    headers: {},
    query: {},
    params: {},
    body: {},
    authUser: role
      ? {
          id: `mock-${role}-id`,
          username: `mock_${role}`,
          email: `${role}@example.com`,
          fullName: `Mock ${role}`,
          role,
          preferredLang: 'en' as const,
          isActive: true,
          createdAt: new Date().toISOString(),
        }
      : undefined,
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

async function runMiddlewareChain(
  middlewares: Array<(req: Request, res: Response, next: (err?: unknown) => void) => unknown>,
  req: Request,
): Promise<{ reachedHandler: boolean; statusCode: number | null }> {
  const { res, state } = createMockRes();
  let idx = 0;
  let reachedHandler = false;

  const dispatch = async (): Promise<void> => {
    if (idx >= middlewares.length) {
      reachedHandler = true;
      return;
    }
    const fn = middlewares[idx++];
    let nextCalled = false;
    await fn(req, res, () => {
      nextCalled = true;
    });
    if (nextCalled) {
      await dispatch();
    }
  };

  await dispatch();
  return { reachedHandler, statusCode: state.statusCode };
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
  // 1. Default mode remains strictly legacy
  await run('W1-MODE-1', '[unit] Default env.rbacMode remains legacy', () => {
    assert.equal(env.rbacMode, 'legacy');
  });

  // 2. Source-level middleware verification for all 4 Wave 1 GET routes (and untouched write routes)
  await run(
    'W1-SRC-1',
    '[source] Wave 1 route files mount exact permission codes and preserve write route restrictions',
    () => {
      const checks = [
        {
          file: 'server/routes/subjects.ts',
          code: 'subjects.read',
          legacyRoles: "['admin', 'teacher', 'student', 'parent']",
          mustHaveRoomRole: false,
        },
        {
          file: 'server/routes/periods.ts',
          code: 'periods.read',
          legacyRoles: "['admin', 'teacher', 'student', 'parent']",
          mustHaveRoomRole: false,
        },
        {
          file: 'server/routes/academicYears.ts',
          code: 'academic_years.read',
          legacyRoles: "['admin', 'teacher', 'student', 'parent']",
          mustHaveRoomRole: false,
        },
        {
          file: 'server/routes/rooms.ts',
          code: 'rooms.read',
          legacyRoles: "['admin', 'teacher']",
          mustHaveRoomRole: true,
        },
      ];

      for (const c of checks) {
        const src = fs.readFileSync(path.resolve(process.cwd(), c.file), 'utf8');
        // Exact single requirePermission occurrence (GET only, never POST/PATCH/DELETE)
        const matches = src.match(/requirePermission\(/g) ?? [];
        assert.equal(matches.length, 1, `${c.file} must call requirePermission exactly once`);
        assert.ok(src.includes(`'${c.code}'`), `${c.file} must use '${c.code}'`);
        assert.ok(
          src.replace(/\s+/g, ' ').includes(`legacyRoles: ${c.legacyRoles.replace(/\s+/g, ' ')}`),
          `${c.file} must declare exact legacyRoles`,
        );
        // Existing router-level requireAuth preserved once
        assert.equal((src.match(/\.use\(requireAuth\)/g) ?? []).length, 1);
        if (c.mustHaveRoomRole) {
          assert.ok(
            src.includes("requireRole('admin', 'teacher')"),
            'rooms.ts GET / must enforce requireRole(admin, teacher) for OD-07 in legacy mode',
          );
        }
        // Write routes still admin-only
        const adminOnlyMatches = src.match(/requireRole\('admin'\)/g) ?? [];
        assert.equal(adminOnlyMatches.length, 3, `${c.file} write routes must remain admin-only`);
      }
    },
  );

  // 3. Verify Express router stacks register middleware in expected order before handler
  await run(
    'W1-STACK-1',
    '[unit] Router stacks have GET / with expected middleware counts',
    () => {
      const getStackLength = (router: unknown): number => {
        const stack = (router as { stack: Array<{ route?: { path: string; methods: Record<string, boolean>; stack: unknown[] } }> }).stack;
        const getLayer = stack.find((layer) => layer.route?.path === '/' && layer.route.methods.get);
        assert.ok(getLayer?.route, 'Expected GET / route');
        return getLayer.route.stack.length;
      };

      // requirePermission + validateRequest + handler = 3
      assert.equal(getStackLength(subjectsRouter), 3);
      assert.equal(getStackLength(periodsRouter), 3);
      assert.equal(getStackLength(academicYearsRouter), 3);
      // requirePermission + requireRole + validateRequest + handler = 4
      assert.equal(getStackLength(roomsRouter), 4);
    },
  );

  // 4. Mocked legacy-mode role access matrix (no DB calls)
  await run(
    'W1-MATRIX-1',
    '[mock] All 4 roles match approved access matrix in legacy mode with zero evaluator calls',
    async () => {
      let evaluatorCalls = 0;
      const evaluator: PermissionEvaluator = {
        async evaluatePermission() {
          evaluatorCalls += 1;
          throw new Error('Evaluator must never be called in legacy mode');
        },
      };

      const roles: UserRole[] = ['admin', 'teacher', 'student', 'parent'];
      const endpoints: Array<{
        code: string;
        legacyRoles: UserRole[];
        enforceRoleMiddleware?: UserRole[];
        expected: Record<UserRole, boolean>;
      }> = [
        {
          code: 'subjects.read',
          legacyRoles: ['admin', 'teacher', 'student', 'parent'],
          expected: { admin: true, teacher: true, student: true, parent: true },
        },
        {
          code: 'periods.read',
          legacyRoles: ['admin', 'teacher', 'student', 'parent'],
          expected: { admin: true, teacher: true, student: true, parent: true },
        },
        {
          code: 'academic_years.read',
          legacyRoles: ['admin', 'teacher', 'student', 'parent'],
          expected: { admin: true, teacher: true, student: true, parent: true },
        },
        {
          code: 'rooms.read',
          legacyRoles: ['admin', 'teacher'],
          enforceRoleMiddleware: ['admin', 'teacher'],
          expected: { admin: true, teacher: true, student: false, parent: false },
        },
      ];

      // Suppress expected [AUTH] 403 warning noise during negative tests
      const origWarn = console.warn;
      console.warn = () => {};
      try {
        for (const ep of endpoints) {
          // Unauthenticated request must return 401
          const unauthRes = await runMiddlewareChain(
            [requireAuth, requirePermission(ep.code, { mode: 'legacy', legacyRoles: ep.legacyRoles, evaluator })],
            createMockReq(undefined),
          );
          assert.equal(unauthRes.reachedHandler, false);
          assert.equal(unauthRes.statusCode, 401);

          for (const role of roles) {
            const chain = [
              requireAuth,
              requirePermission(ep.code, { mode: 'legacy', legacyRoles: ep.legacyRoles, evaluator }),
              ...(ep.enforceRoleMiddleware ? [requireRole(...ep.enforceRoleMiddleware)] : []),
            ];
            const result = await runMiddlewareChain(chain, createMockReq(role));
            assert.equal(
              result.reachedHandler,
              ep.expected[role],
              `${ep.code} for role=${role} expected allow=${ep.expected[role]}`,
            );
            if (!ep.expected[role]) {
              assert.equal(result.statusCode, 403);
            }
          }
        }
      } finally {
        console.warn = origWarn;
      }

      assert.equal(evaluatorCalls, 0, 'Legacy mode must never call permission evaluator');
    },
  );

  console.info('------------------------------------------------------------------');
  console.info(`R3.2.2 Wave 1 Test Summary: ${passed}/${passed + failed} passed, ${failed} failed.`);
  console.info(
    'Live PostgreSQL & HTTP integration tests: BLOCKED (no PostgreSQL instance in container).',
  );
  console.info('------------------------------------------------------------------');

  if (failed > 0) {
    process.exit(1);
  }
}

void main();
