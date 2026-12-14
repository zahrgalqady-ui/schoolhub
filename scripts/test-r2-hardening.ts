/**
 * SchoolHub R2 — Environment, Bootstrap & Health Hardening Unit Tests
 *
 * Tests exported R2 production helpers directly without connecting to PostgreSQL.
 * Real PostgreSQL multi-connection advisory-lock & Express integration tests are
 * NOT RUN / BLOCKED in this container (no PostgreSQL instance configured).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { BOOTSTRAP_ADMIN_LOCK_ID as DB_LOCK_ID } from '../server/db.ts';
import {
  isSessionSecretMissingInProd,
  parseTrustProxyHops,
} from '../server/env.ts';
import {
  BOOTSTRAP_ADMIN_LOCK_ID as AUTH_LOCK_ID,
  evaluateBootstrapTokenAccess,
  verifyBootstrapToken,
} from '../server/routes/auth.ts';
import { isDbToggleAllowed } from '../server/routes/health.ts';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>) {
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

async function main() {
  await test('ENV-1: parseTrustProxyHops accepts only strict whole integers in [0, 10]', () => {
    assert.equal(parseTrustProxyHops(undefined), 1);
    assert.equal(parseTrustProxyHops(''), 1);
    assert.equal(parseTrustProxyHops('   '), 1);
    assert.equal(parseTrustProxyHops('0'), 0);
    assert.equal(parseTrustProxyHops('2'), 2);
    assert.equal(parseTrustProxyHops('10'), 10);
    assert.equal(parseTrustProxyHops(' 3 '), 3);
    assert.equal(parseTrustProxyHops('-1'), 1);
    assert.equal(parseTrustProxyHops('11'), 1);
    assert.equal(parseTrustProxyHops('99'), 1);
    assert.equal(parseTrustProxyHops('2.5'), 1);
    assert.equal(parseTrustProxyHops('2abc'), 1);
    assert.equal(parseTrustProxyHops('abc'), 1);
  });

  await test('ENV-2: isSessionSecretMissingInProd enforces SESSION_SECRET only in production', () => {
    assert.equal(isSessionSecretMissingInProd('', true), true);
    assert.equal(isSessionSecretMissingInProd('   ', true), true);
    assert.equal(isSessionSecretMissingInProd('strong-secret', true), false);
    assert.equal(isSessionSecretMissingInProd('', false), false);
  });

  await test('HEALTH-1: isDbToggleAllowed permits ONLY development environment', () => {
    assert.equal(isDbToggleAllowed('development'), true);
    assert.equal(isDbToggleAllowed('production'), false);
    assert.equal(isDbToggleAllowed('test'), false);
    assert.equal(isDbToggleAllowed('staging'), false);
    assert.equal(isDbToggleAllowed(''), false);
  });

  await test('BOOT-1: verifyBootstrapToken uses timing-safe comparison and rejects length mismatch', () => {
    assert.equal(verifyBootstrapToken('', undefined), true);
    assert.equal(verifyBootstrapToken('secret-token-123', 'secret-token-123'), true);
    assert.equal(verifyBootstrapToken('secret-token-123', '  secret-token-123  '), true);
    assert.equal(verifyBootstrapToken('secret-token-123', undefined), false);
    assert.equal(verifyBootstrapToken('secret-token-123', ''), false);
    assert.equal(verifyBootstrapToken('secret-token-123', 'short'), false);
    assert.equal(verifyBootstrapToken('secret-token-123', 'much-longer-wrong-token-value'), false);
    assert.equal(verifyBootstrapToken('secret-token-123', 'secret-token-124'), false);
  });

  await test('BOOT-2: evaluateBootstrapTokenAccess enforces mandatory token in production', () => {
    const missingProd = evaluateBootstrapTokenAccess({
      isProduction: true,
      expectedToken: '',
      providedToken: undefined,
    });
    assert.equal(missingProd.allowed, false);
    assert.equal(missingProd.status, 503);

    const wrongProd = evaluateBootstrapTokenAccess({
      isProduction: true,
      expectedToken: 'prod-secret',
      providedToken: 'wrong',
    });
    assert.equal(wrongProd.allowed, false);
    assert.equal(wrongProd.status, 403);

    const validProd = evaluateBootstrapTokenAccess({
      isProduction: true,
      expectedToken: 'prod-secret',
      providedToken: 'prod-secret',
    });
    assert.equal(validProd.allowed, true);

    const devNoToken = evaluateBootstrapTokenAccess({
      isProduction: false,
      expectedToken: '',
      providedToken: undefined,
    });
    assert.equal(devNoToken.allowed, true);

    const devWrongToken = evaluateBootstrapTokenAccess({
      isProduction: false,
      expectedToken: 'dev-secret',
      providedToken: 'wrong',
    });
    assert.equal(devWrongToken.allowed, false);
    assert.equal(devWrongToken.status, 403);
  });

  await test('BOOT-3: Both first-admin creation paths share the exact same advisory lock ID', () => {
    assert.equal(DB_LOCK_ID, AUTH_LOCK_ID);
    assert.ok(Number.isInteger(DB_LOCK_ID) && DB_LOCK_ID > 0 && DB_LOCK_ID < 2147483647);

    const dbSrc = fs.readFileSync(path.resolve(process.cwd(), 'server/db.ts'), 'utf8');
    const authSrc = fs.readFileSync(path.resolve(process.cwd(), 'server/routes/auth.ts'), 'utf8');

    const dbBootstrap = dbSrc.slice(dbSrc.indexOf('ensureInitialAdminFromEnv'));
    const authBootstrap = authSrc.slice(authSrc.indexOf("'/bootstrap-admin'"));

    assert.match(dbBootstrap, /pg_advisory_xact_lock\(\$\{BOOTSTRAP_ADMIN_LOCK_ID\}\)/);
    assert.match(authBootstrap, /pg_advisory_xact_lock\(\$\{BOOTSTRAP_ADMIN_LOCK_ID\}\)/);
    assert.ok(
      dbBootstrap.indexOf('pg_advisory_xact_lock') < dbBootstrap.indexOf('const existingAdmins'),
      'db.ts ensureInitialAdminFromEnv must acquire lock before checking existingAdmins',
    );
    assert.ok(
      authBootstrap.indexOf('pg_advisory_xact_lock') < authBootstrap.indexOf('const existingAdmins'),
      'auth.ts bootstrap-admin must acquire lock before checking existingAdmins',
    );
  });

  console.log('------------------------------------------------------------------');
  console.log(`R2 Hardening Unit Test Summary: ${passed}/${passed + failed} passed, ${failed} failed.`);
  console.log('Integration tests (real PostgreSQL lock concurrency & Express HTTP route): BLOCKED (no PostgreSQL instance in container).');
  console.log('------------------------------------------------------------------');
  if (failed > 0) {
    process.exitCode = 1;
  }
}

void main();
