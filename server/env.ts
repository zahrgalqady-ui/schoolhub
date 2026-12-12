import 'dotenv/config';
import fs from 'fs';

function cleanEnvValue(value: string | undefined): string {
  if (!value) return '';
  let trimmed = value.trim();
  while (trimmed.startsWith('DATABASE_URL=')) {
    trimmed = trimmed.slice('DATABASE_URL='.length).trim();
    if (
      (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'"))
    ) {
      trimmed = trimmed.slice(1, -1).trim();
    }
  }
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function recoverEnvFromProc(key: string): string {
  if (typeof process === 'undefined' || process.platform !== 'linux') {
    return '';
  }
  try {
    const entries = fs.readdirSync('/proc');
    for (const pid of entries) {
      if (!/^\d+$/.test(pid)) continue;
      try {
        const envData = fs.readFileSync(`/proc/${pid}/environ`, 'utf8');
        const items = envData.split('\0');
        for (const item of items) {
          if (item.startsWith(`${key}=`)) {
            const val = cleanEnvValue(item.slice(`${key}=`.length));
            if (val) {
              return val;
            }
          }
        }
      } catch {
        // Process might have terminated or lack permissions
      }
    }
  } catch {
    // /proc read error
  }
  return '';
}

const nodeEnv = process.env.NODE_ENV ?? 'development';
const isProduction = nodeEnv === 'production';
let databaseUrl = cleanEnvValue(process.env.DATABASE_URL);

if (!databaseUrl) {
  const recovered = recoverEnvFromProc('DATABASE_URL');
  if (recovered) {
    databaseUrl = recovered;
  }
}

if (!databaseUrl) {
  console.error(
    '[SchoolHub] ERROR: DATABASE_URL environment variable is missing. Configure your Supabase PostgreSQL Session pooler URL in Secrets / .env.',
  );
  if (isProduction) {
    process.exit(1);
  }
}

let sessionSecret = cleanEnvValue(process.env.SESSION_SECRET);
if (!sessionSecret) {
  const recovered = recoverEnvFromProc('SESSION_SECRET');
  if (recovered) {
    sessionSecret = recovered;
  }
}

if (!sessionSecret) {
  console.warn(
    '[SchoolHub] WARNING: SESSION_SECRET is not set. Cookie HMAC signing is disabled; server-side session tokens in PostgreSQL remain enforced, but you should configure SESSION_SECRET in production.',
  );
}

export const env = {
  nodeEnv,
  isProduction,
  port: Number(process.env.PORT ?? 3000),
  databaseUrl,
  sessionSecret,
  adminUsername: cleanEnvValue(process.env.ADMIN_USERNAME) || 'admin',
  adminEmail: cleanEnvValue(process.env.ADMIN_EMAIL).toLowerCase() || 'admin@schoolhub.local',
  adminPassword: cleanEnvValue(process.env.ADMIN_PASSWORD),
} as const;
