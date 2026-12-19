// benchmark_auth.mjs
import process from 'node:process';

async function runBenchmark() {
  const baseUrl = process.env.BASE_URL || 'http://localhost:3000';
  const identifier = process.env.ADMIN_USERNAME || 'admin';
  const password = process.env.ADMIN_PASSWORD;

  if (!password) {
    console.error('ERROR: ADMIN_PASSWORD environment variable is required for benchmarking.');
    process.exit(1);
  }

  console.log('--- Starting Authentication Benchmark ---');
  let cookieHeader = '';

  // 1. Perform 5 login attempts
  for (let i = 1; i <= 5; i++) {
    const start = performance.now();
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest', // CSRF requirement from server/middleware/auth.ts
      },
      body: JSON.stringify({ identifier, password }),
    });
    const duration = performance.now() - start;

    if (res.status === 429 || res.status === 403) {
      console.error(`[ALERT] Stopped due to status ${res.status} on login attempt #${i}`);
      process.exit(1);
    }

    const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    if (setCookies.length > 0) {
      const cookiePairs = setCookies.map(c => c.split(';')[0].trim());
      cookieHeader = cookiePairs.join('; ');
    }

    if (i === 1) {
      console.log(`Login Request #1: ${duration.toFixed(2)}ms (Status: ${res.status})`);
    } else {
      console.log(`Login Request #${i}: ${duration.toFixed(2)}ms (Status: ${res.status})`);
    }
  }

  console.log('\n--- Benchmarking /api/auth/me (20 requests) ---');
  const meLatencies = [];

  for (let i = 1; i <= 20; i++) {
    const start = performance.now();
    const res = await fetch(`${baseUrl}/api/auth/me`, {
      headers: {
        Cookie: cookieHeader,
        'X-Requested-With': 'XMLHttpRequest',
      },
    });
    const duration = performance.now() - start;

    if (res.status === 429 || res.status === 403 || res.status === 401) {
      console.error(`[ALERT] Stopped due to status ${res.status} on /auth/me request #${i}`);
      process.exit(1);
    }

    meLatencies.push(duration);

    if (i === 1) {
      console.log(`Auth /me Request #1: ${duration.toFixed(2)}ms (Status: ${res.status})`);
    } else {
      console.log(`Auth /me Request #${i}: ${duration.toFixed(2)}ms (Status: ${res.status})`);
    }
  }

  const firstMe = meLatencies[0];
  const restMe = meLatencies.slice(1);
  const avgMe = restMe.reduce((a, b) => a + b, 0) / restMe.length;

  console.log('\n--- Summary ---');
  console.log(`First /auth/me Request: ${firstMe.toFixed(2)}ms`);
  console.log(`Average /auth/me Requests (2-20): ${avgMe.toFixed(2)}ms`);
}

runBenchmark().catch((err) => {
  console.error('Benchmark error:', err);
  process.exit(1);
});
