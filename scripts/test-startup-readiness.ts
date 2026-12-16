import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import {
  createHealthRouter,
  createReadinessMiddleware,
  type StartupReadinessState,
} from '../server/routes/health.ts';

async function withServer(
  configure: (app: express.Express) => void,
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const app = express();
  configure(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Failed to bind ephemeral test port');
  }
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
}

async function runTests(): Promise<void> {
  let state: StartupReadinessState = {
    status: 'pending',
    reason: null,
    updatedAt: new Date().toISOString(),
  };
  let detached = false;
  let configured = true;
  let pingShouldThrow = false;
  let dbRouteCalled = 0;

  await withServer(
    (app) => {
      app.use(
        '/api/health',
        createHealthRouter({
          getReadiness: () => state,
          checkDbDetached: () => detached,
          checkDbConfigured: () => configured,
          pingDb: async () => {
            if (pingShouldThrow) {
              throw new Error('ECONNREFUSED');
            }
          },
          getLastReason: () => state.reason,
        }),
      );
      app.use('/api', createReadinessMiddleware({ getState: () => state }));
      app.get('/api/groups', (_req, res) => {
        dbRouteCalled += 1;
        res.status(200).json({ items: [] });
      });
    },
    async (baseUrl) => {
      // 1. PENDING: Liveness 200, Readiness 503, DB-dependent route blocked with 503
      state = { status: 'pending', reason: null, updatedAt: new Date().toISOString() };
      const livePending = await fetch(`${baseUrl}/api/health`);
      assert.equal(livePending.status, 200);
      const readyPending = await fetch(`${baseUrl}/api/health/db`);
      assert.equal(readyPending.status, 503);
      assert.equal(((await readyPending.json()) as { readiness: string }).readiness, 'pending');
      const apiPending = await fetch(`${baseUrl}/api/groups`);
      assert.equal(apiPending.status, 503);
      assert.equal(dbRouteCalled, 0, 'DB-dependent route must NOT execute while pending');
      console.log('PASS: 1. pending state (liveness 200, readiness 503, API blocked 503)');

      // 2. FAILED: Liveness 200, Readiness 503, DB-dependent route blocked with 503
      state = {
        status: 'failed',
        reason: 'Database connection timed out or was refused.',
        updatedAt: new Date().toISOString(),
      };
      detached = true;
      const liveFailed = await fetch(`${baseUrl}/api/health`);
      assert.equal(liveFailed.status, 200);
      const readyFailed = await fetch(`${baseUrl}/api/health/db`);
      assert.equal(readyFailed.status, 503);
      assert.equal(((await readyFailed.json()) as { ok: boolean }).ok, false);
      const apiFailed = await fetch(`${baseUrl}/api/groups`);
      assert.equal(apiFailed.status, 503);
      assert.equal(dbRouteCalled, 0, 'DB-dependent route must NOT execute after failure');
      console.log('PASS: 2. failed/detached state (liveness 200, readiness 503, API blocked 503)');

      // 3. READY but DB ping fails: Readiness returns 503 (never 200)
      state = { status: 'ready', reason: null, updatedAt: new Date().toISOString() };
      detached = false;
      configured = true;
      pingShouldThrow = true;
      const readyPingFail = await fetch(`${baseUrl}/api/health/db`);
      assert.equal(readyPingFail.status, 503);
      assert.equal(((await readyPingFail.json()) as { ok: boolean }).ok, false);
      console.log('PASS: 3. ready state with DB ping error returns 503');

      // 4. READY and DB detached: Readiness returns 503 (never 200)
      detached = true;
      pingShouldThrow = false;
      const readyDetached = await fetch(`${baseUrl}/api/health/db`);
      assert.equal(readyDetached.status, 503);
      console.log('PASS: 4. ready state with detached DB returns 503');

      // 5. READY and DB healthy: Liveness 200, Readiness 200, DB-dependent route allowed
      detached = false;
      configured = true;
      pingShouldThrow = false;
      const readyOk = await fetch(`${baseUrl}/api/health/db`);
      assert.equal(readyOk.status, 200);
      const readyBody = (await readyOk.json()) as { ok: boolean; readiness: string };
      assert.equal(readyBody.ok, true);
      assert.equal(readyBody.readiness, 'ready');
      const apiOk = await fetch(`${baseUrl}/api/groups`);
      assert.equal(apiOk.status, 200);
      assert.equal(dbRouteCalled, 1, 'DB-dependent route should execute once ready');
      console.log('PASS: 5. ready healthy state (liveness 200, readiness 200, API allowed 200)');
    },
  );

  console.log('\nTotal passed: 5/5');
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
