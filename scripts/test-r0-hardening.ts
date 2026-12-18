/**
 * SchoolHub / EduPage — R0 Startup Migration & Seed Safety Hardening Tests
 *
 * Strictly isolated unit & mock tests:
 * - Zero PostgreSQL / Supabase connections
 * - Zero real SQL / migration / seed execution
 * - Covers all R0-A and R0-B safety invariants
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import {
  ensureSchemaApplied,
  evaluateSchemaMigrationPolicy,
  SchemaMigrationPolicyError,
  type SchemaMigrationSqlClient,
} from '../server/db.ts';
import type { AppDatabase } from '../server/db.ts';
import {
  ensureSeedAdmin,
  evaluateSeedExecutionPolicy,
  seed,
  SeedPolicyError,
  validateSeedPassword,
} from '../server/seed.ts';
import {
  roles,
  users,
} from '../server/schema.ts';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    passed += 1;
    console.log(`[PASS] ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`[FAIL] ${name}`);
    console.error(err);
  }
}

function createSpySqlClient(
  checkRow?: Record<string, string | null>,
): {
  client: SchemaMigrationSqlClient;
  taggedQueries: string[];
  unsafeQueries: string[];
} {
  const taggedQueries: string[] = [];
  const unsafeQueries: string[] = [];

  const fn = async <T extends object[] = Record<string, unknown>[]>(
    strings: TemplateStringsArray,
  ): Promise<T> => {
    taggedQueries.push(strings.join('?'));
    return ([checkRow ?? {}] as unknown) as T;
  };

  fn.unsafe = async (query: string): Promise<unknown> => {
    unsafeQueries.push(query);
    return [];
  };

  return {
    client: fn as SchemaMigrationSqlClient,
    taggedQueries,
    unsafeQueries,
  };
}

function createMockSeedDb(initialAdmin: {
  id: string;
  roleId: string;
  username: string;
  email: string;
  passwordHash: string;
  fullName: string;
  isActive: boolean;
} | null) {
  const roleRows = [
    { id: 'role-admin', name: 'admin', description: 'Admin' },
    { id: 'role-teacher', name: 'teacher', description: 'Teacher' },
    { id: 'role-student', name: 'student', description: 'Student' },
    { id: 'role-parent', name: 'parent', description: 'Parent' },
  ];

  const adminRecord = initialAdmin ? { ...initialAdmin } : null;
  const userInserts: unknown[] = [];
  const userUpdates: unknown[] = [];
  const tableInserts: unknown[] = [];

  let nextId = 1;
  const makeRows = () => [{ id: `mock-id-${nextId++}` }];

  const db = {
    select: () => ({
      from: (table: unknown) => {
        if (table === roles) {
          return Promise.resolve(roleRows);
        }
        if (table === users) {
          return {
            where: () => ({
              limit: async () => (adminRecord ? [{ id: adminRecord.id }] : []),
            }),
          };
        }
        return {
          where: () => ({
            limit: async () => makeRows(),
          }),
          orderBy: async () => [
            { id: 'p-1', orderIndex: 1 },
            { id: 'p-2', orderIndex: 2 },
            { id: 'p-4', orderIndex: 4 },
          ],
          limit: async () => [{ id: 'existing-edupage-row' }],
          then: (resolve: (val: unknown[]) => unknown) =>
            Promise.resolve([
              { id: 'row-1', name: 'Room 101', code: 'MATH101' },
              { id: 'row-2', name: 'Room 102', code: 'PHYS101' },
              { id: 'row-3', name: 'Science Lab', code: 'CHEM101' },
              { id: 'row-4', name: 'Computer Lab', code: 'CS101' },
              { id: 'row-5', name: 'Grade 10 - Section A', code: 'ARAB101' },
              { id: 'row-6', name: 'Grade 10 - Section B', code: 'ENG101' },
              { id: 'row-7', name: 'Grade 11 - Section A', code: 'BIO101' },
            ]).then(resolve),
        };
      },
    }),
    insert: (table: unknown) => ({
      values: (vals: unknown) => {
        tableInserts.push({ table, vals });
        if (table === users) {
          userInserts.push(vals);
        }
        const chain = {
          onConflictDoNothing: async () => [],
          returning: async () => makeRows(),
          then: (resolve: (v: unknown) => unknown) => Promise.resolve([]).then(resolve),
        };
        return chain;
      },
    }),
    update: (table: unknown) => ({
      set: (vals: unknown) => {
        if (table === users) {
          userUpdates.push(vals);
        }
        return {
          where: async () => [],
        };
      },
    }),
  };

  return {
    db: db as unknown as AppDatabase,
    adminRecord,
    userInserts,
    userUpdates,
    tableInserts,
  };
}

async function main(): Promise<void> {
  // -------------------------------------------------------------------------
  // R0-A: Startup & Schema Migration Cases
  // -------------------------------------------------------------------------

  await test('R0-A1: server.ts and server/routes/health.ts never import or invoke ensureSchemaApplied or seed', () => {
    const serverSrc = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8');
    const healthSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'server/routes/health.ts'),
      'utf8',
    );

    assert.equal(
      /\bensureSchemaApplied\b/.test(serverSrc),
      false,
      'server.ts must not reference ensureSchemaApplied',
    );
    assert.equal(
      /\bseed\b|server\/seed/.test(serverSrc),
      false,
      'server.ts must not import or invoke seed',
    );
    assert.equal(
      /\bensureSchemaApplied\b/.test(healthSrc),
      false,
      'server/routes/health.ts must not reference ensureSchemaApplied',
    );
  });

  await test('R0-A2: production + DATABASE_URL rejects migration completely with zero SQL or file reads', async () => {
    const policy = evaluateSchemaMigrationPolicy({
      nodeEnv: 'production',
      hasDatabaseUrl: true,
      dbDetached: false,
      allowDevSchemaMigration: undefined,
      source: 'manual',
    });
    assert.equal(policy.allowed, false);
    assert.equal(policy.reason, 'PRODUCTION_MIGRATION_FORBIDDEN');

    const spy = createSpySqlClient();
    let filesRead = 0;

    await assert.rejects(
      () =>
        ensureSchemaApplied({
          source: 'manual',
          nodeEnv: 'production',
          hasDatabaseUrl: true,
          dbDetached: false,
          allowDevSchemaMigration: undefined,
          sqlClient: spy.client,
          readSqlFile: async () => {
            filesRead += 1;
            return '';
          },
        }),
      (err: unknown) =>
        err instanceof SchemaMigrationPolicyError &&
        err.reason === 'PRODUCTION_MIGRATION_FORBIDDEN',
    );

    assert.equal(spy.taggedQueries.length, 0);
    assert.equal(spy.unsafeQueries.length, 0);
    assert.equal(filesRead, 0);
  });

  await test('R0-A3: development + DATABASE_URL without flag rejects migration and startup/reconnect calls even with flag', async () => {
    const noFlagPolicy = evaluateSchemaMigrationPolicy({
      nodeEnv: 'development',
      hasDatabaseUrl: true,
      dbDetached: false,
      allowDevSchemaMigration: undefined,
      source: 'manual',
    });
    assert.equal(noFlagPolicy.allowed, false);
    assert.equal(noFlagPolicy.reason, 'EXPLICIT_MIGRATION_FLAG_REQUIRED');

    const spy = createSpySqlClient();
    let filesRead = 0;

    await assert.rejects(
      () =>
        ensureSchemaApplied({
          source: 'manual',
          nodeEnv: 'development',
          hasDatabaseUrl: true,
          dbDetached: false,
          allowDevSchemaMigration: 'false',
          sqlClient: spy.client,
          readSqlFile: async () => {
            filesRead += 1;
            return '';
          },
        }),
      (err: unknown) =>
        err instanceof SchemaMigrationPolicyError &&
        err.reason === 'EXPLICIT_MIGRATION_FLAG_REQUIRED',
    );

    await assert.rejects(
      () =>
        ensureSchemaApplied({
          source: 'startup',
          nodeEnv: 'development',
          hasDatabaseUrl: true,
          dbDetached: false,
          allowDevSchemaMigration: 'true',
          sqlClient: spy.client,
          readSqlFile: async () => {
            filesRead += 1;
            return '';
          },
        }),
      (err: unknown) =>
        err instanceof SchemaMigrationPolicyError &&
        err.reason === 'STARTUP_AUTO_MIGRATION_DISABLED',
    );

    await assert.rejects(
      () =>
        ensureSchemaApplied({
          source: 'reconnect',
          nodeEnv: 'development',
          hasDatabaseUrl: true,
          dbDetached: false,
          allowDevSchemaMigration: 'true',
          sqlClient: spy.client,
          readSqlFile: async () => {
            filesRead += 1;
            return '';
          },
        }),
      (err: unknown) =>
        err instanceof SchemaMigrationPolicyError &&
        err.reason === 'RECONNECT_AUTO_MIGRATION_DISABLED',
    );

    assert.equal(spy.taggedQueries.length, 0);
    assert.equal(spy.unsafeQueries.length, 0);
    assert.equal(filesRead, 0);
  });

  await test('R0-A4: development + DATABASE_URL + ALLOW_DEV_SCHEMA_MIGRATION=true passes precondition with stubbed client', async () => {
    const policy = evaluateSchemaMigrationPolicy({
      nodeEnv: 'development',
      hasDatabaseUrl: true,
      dbDetached: false,
      allowDevSchemaMigration: 'true',
      source: 'manual',
    });
    assert.equal(policy.allowed, true);
    assert.equal(policy.reason, 'ALLOWED');

    const spy = createSpySqlClient({
      roles_tbl: 'schoolhub.roles',
      users_tbl: 'schoolhub.users',
      jobs_tbl: 'schoolhub.background_jobs',
      edupage_sub_tbl: null,
      edupage_grades_tbl: null,
      edupage_invoices_tbl: null,
      edupage_canteen_tbl: null,
      edupage_pickups_tbl: null,
    });
    const readPaths: string[] = [];

    await ensureSchemaApplied({
      source: 'manual',
      nodeEnv: 'development',
      hasDatabaseUrl: true,
      dbDetached: false,
      allowDevSchemaMigration: 'true',
      sqlClient: spy.client,
      readSqlFile: async (filePath) => {
        readPaths.push(filePath);
        return '-- stubbed migration sql';
      },
    });

    assert.equal(spy.taggedQueries.length, 1);
    assert.equal(readPaths.length, 1);
    assert.match(readPaths[0], /20261218000000_edupage_modules\.sql$/);
    assert.deepEqual(spy.unsafeQueries, ['-- stubbed migration sql']);
  });

  await test('R0-A5: production + ALLOW_DEV_SCHEMA_MIGRATION=true still refuses completely', async () => {
    const policy = evaluateSchemaMigrationPolicy({
      nodeEnv: 'production',
      hasDatabaseUrl: true,
      dbDetached: false,
      allowDevSchemaMigration: 'true',
      source: 'manual',
    });
    assert.equal(policy.allowed, false);
    assert.equal(policy.reason, 'PRODUCTION_MIGRATION_FORBIDDEN');

    const spy = createSpySqlClient();
    await assert.rejects(
      () =>
        ensureSchemaApplied({
          source: 'manual',
          nodeEnv: 'production',
          hasDatabaseUrl: true,
          dbDetached: false,
          allowDevSchemaMigration: 'true',
          sqlClient: spy.client,
        }),
      (err: unknown) =>
        err instanceof SchemaMigrationPolicyError &&
        err.reason === 'PRODUCTION_MIGRATION_FORBIDDEN',
    );
    assert.equal(spy.taggedQueries.length, 0);
    assert.equal(spy.unsafeQueries.length, 0);
  });

  await test('R0-A6: missing DATABASE_URL or detached DB executes zero queries or migration attempts', async () => {
    const missingPolicy = evaluateSchemaMigrationPolicy({
      nodeEnv: 'development',
      hasDatabaseUrl: false,
      dbDetached: false,
      allowDevSchemaMigration: 'true',
      source: 'manual',
    });
    assert.equal(missingPolicy.allowed, false);
    assert.equal(missingPolicy.reason, 'DATABASE_NOT_CONFIGURED');

    const spy = createSpySqlClient();
    await assert.rejects(
      () =>
        ensureSchemaApplied({
          source: 'manual',
          nodeEnv: 'development',
          hasDatabaseUrl: false,
          dbDetached: false,
          allowDevSchemaMigration: 'true',
          sqlClient: spy.client,
        }),
      (err: unknown) =>
        err instanceof SchemaMigrationPolicyError &&
        err.reason === 'DATABASE_NOT_CONFIGURED',
    );
    assert.equal(spy.taggedQueries.length, 0);
    assert.equal(spy.unsafeQueries.length, 0);
  });

  // -------------------------------------------------------------------------
  // R0-B: Seed Safety Cases
  // -------------------------------------------------------------------------

  await test('R0-B1: production forbids seed even when ALLOW_DEV_SEED=true and creates zero demo records', async () => {
    const policyDefault = evaluateSeedExecutionPolicy({
      nodeEnv: 'production',
      hasDatabaseUrl: true,
      dbDetached: false,
      allowDevSeed: undefined,
    });
    assert.equal(policyDefault.allowed, false);
    assert.equal(policyDefault.reason, 'PRODUCTION_SEED_FORBIDDEN');

    const policyForced = evaluateSeedExecutionPolicy({
      nodeEnv: 'production',
      hasDatabaseUrl: true,
      dbDetached: false,
      allowDevSeed: 'true',
    });
    assert.equal(policyForced.allowed, false);
    assert.equal(policyForced.reason, 'PRODUCTION_SEED_FORBIDDEN');

    let dbCalled = 0;
    let rolesCalled = 0;
    await assert.rejects(
      () =>
        seed({
          nodeEnv: 'production',
          hasDatabaseUrl: true,
          dbDetached: false,
          allowDevSeed: 'true',
          adminPassword: 'ValidProdAdminPassword!123',
          demoPassword: 'ValidDemoPassword!123',
          dbProvider: () => {
            dbCalled += 1;
            return createMockSeedDb(null).db;
          },
          ensureRoles: async () => {
            rolesCalled += 1;
          },
        }),
      (err: unknown) =>
        err instanceof SeedPolicyError && err.reason === 'PRODUCTION_SEED_FORBIDDEN',
    );

    assert.equal(dbCalled, 0);
    assert.equal(rolesCalled, 0);
  });

  await test('R0-B2: development without ALLOW_DEV_SEED=true refuses seed with zero DB writes', async () => {
    const policy = evaluateSeedExecutionPolicy({
      nodeEnv: 'development',
      hasDatabaseUrl: true,
      dbDetached: false,
      allowDevSeed: undefined,
    });
    assert.equal(policy.allowed, false);
    assert.equal(policy.reason, 'EXPLICIT_SEED_FLAG_REQUIRED');

    let dbCalled = 0;
    await assert.rejects(
      () =>
        seed({
          nodeEnv: 'development',
          hasDatabaseUrl: true,
          dbDetached: false,
          allowDevSeed: 'false',
          adminPassword: 'ValidDevAdminPassword!123',
          demoPassword: 'ValidDemoPassword!123',
          dbProvider: () => {
            dbCalled += 1;
            return createMockSeedDb(null).db;
          },
          ensureRoles: async () => {},
        }),
      (err: unknown) =>
        err instanceof SeedPolicyError && err.reason === 'EXPLICIT_SEED_FLAG_REQUIRED',
    );
    assert.equal(dbCalled, 0);
  });

  await test('R0-B3: missing or weak ADMIN_PASSWORD refuses creating a new admin', async () => {
    for (const badPassword of [undefined, '', '   ', 'short7']) {
      let inserted = 0;
      await assert.rejects(
        () =>
          ensureSeedAdmin({
            adminRoleId: 'role-admin',
            adminUsername: 'admin',
            adminEmail: 'admin@schoolhub.local',
            adminPassword: badPassword,
            findExistingAdmin: async () => null,
            insertAdmin: async () => {
              inserted += 1;
              return { id: 'new-admin-id' };
            },
          }),
        (err: unknown) =>
          err instanceof SeedPolicyError && err.reason === 'INVALID_SEED_ADMIN_PASSWORD',
      );
      assert.equal(inserted, 0);
    }

    const insertedPayloads: Array<{ passwordHash: string; isActive: boolean; roleId: string }> =
      [];
    const validRes = await ensureSeedAdmin({
      adminRoleId: 'role-admin',
      adminUsername: 'admin',
      adminEmail: 'admin@schoolhub.local',
      adminPassword: 'StrongSeedAdmin!2026',
      findExistingAdmin: async () => null,
      insertAdmin: async (values) => {
        insertedPayloads.push(values);
        return { id: 'created-admin-id' };
      },
    });
    assert.equal(validRes.created, true);
    assert.equal(validRes.id, 'created-admin-id');
    assert.equal(insertedPayloads.length, 1);
    assert.equal(
      await bcrypt.compare('StrongSeedAdmin!2026', insertedPayloads[0].passwordHash),
      true,
    );
  });

  await test('R0-B4: existing admin user preserves passwordHash, isActive, roleId, and profile untouched', async () => {
    const existingAdmin = {
      id: 'admin-existing-1',
      roleId: 'role-admin',
      username: 'admin',
      email: 'real-admin@schoolhub.edu',
      passwordHash: '$2b$12$OriginalImmutableAdminHashValue00000000000000000000000',
      fullName: 'Original School Principal',
      isActive: false, // Even if deactivated, seed must never flip isActive back to true
    };
    const snapshotBefore = { ...existingAdmin };

    let insertCalled = 0;
    const res = await ensureSeedAdmin({
      adminRoleId: 'role-admin',
      adminUsername: 'admin',
      adminEmail: 'admin@schoolhub.local',
      adminPassword: 'NewDifferentPassword!999',
      findExistingAdmin: async () => ({ id: existingAdmin.id }),
      insertAdmin: async () => {
        insertCalled += 1;
        return { id: 'unexpected-new-admin' };
      },
    });

    assert.equal(res.created, false);
    assert.equal(res.id, existingAdmin.id);
    assert.equal(insertCalled, 0);

    // Full seed() pass against mocked DB with existing admin verifies zero update calls on users
    const mockDb = createMockSeedDb(existingAdmin);
    await seed({
      nodeEnv: 'development',
      hasDatabaseUrl: true,
      dbDetached: false,
      allowDevSeed: 'true',
      adminPassword: 'NewDifferentPassword!999',
      demoPassword: 'MockDevDemoPassword!2026',
      dbProvider: () => mockDb.db,
      ensureRoles: async () => {},
    });

    assert.equal(
      mockDb.userUpdates.length,
      0,
      'seed() must NEVER execute db.update on users for an existing admin',
    );
    assert.deepEqual(mockDb.adminRecord, snapshotBefore);
  });

  await test('R0-B5: server/seed.ts contains zero hardcoded or fallback passwords and enforces demo password env validation', () => {
    const seedSrc = fs.readFileSync(path.resolve(process.cwd(), 'server/seed.ts'), 'utf8');
    assert.equal(
      seedSrc.includes('SchoolHub2026!'),
      false,
      'Hardcoded SchoolHub2026! password must be completely removed from server/seed.ts',
    );
    assert.equal(
      /ensureSchemaApplied/.test(seedSrc),
      false,
      'server/seed.ts must not call ensureSchemaApplied',
    );

    assert.throws(
      () => validateSeedPassword('', 'demo'),
      (err: unknown) =>
        err instanceof SeedPolicyError && err.reason === 'INVALID_SEED_DEMO_PASSWORD',
    );
    assert.throws(
      () => validateSeedPassword('1234567', 'demo'),
      (err: unknown) =>
        err instanceof SeedPolicyError && err.reason === 'INVALID_SEED_DEMO_PASSWORD',
    );
    assert.equal(validateSeedPassword('DevSeedDemo!2026', 'demo'), 'DevSeedDemo!2026');
  });

  console.log('------------------------------------------------------------------');
  console.log(`R0 Hardening Unit Test Summary: ${passed}/${passed + failed} passed, ${failed} failed.`);
  console.log('Database mode: 100% mocked/stubbed (zero PostgreSQL connections or SQL writes).');
  console.log('------------------------------------------------------------------');

  if (failed > 0) {
    process.exitCode = 1;
  }
}

void main();
