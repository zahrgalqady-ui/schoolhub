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

export function parseTrustProxyHops(raw: string | undefined): number {
  if (!raw) {
    return 1;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return 1;
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 10) {
    return 1;
  }
  return parsed;
}

export function isSessionSecretMissingInProd(secret: string, isProd: boolean): boolean {
  return isProd && secret.trim().length === 0;
}

const nodeEnv = process.env.NODE_ENV ?? 'development';
const isProduction = nodeEnv === 'production';
const isDevelopment = nodeEnv === 'development';

let databaseUrl = cleanEnvValue(process.env.DATABASE_URL);
if (!databaseUrl && isDevelopment) {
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
if (!sessionSecret && isDevelopment) {
  const recovered = recoverEnvFromProc('SESSION_SECRET');
  if (recovered) {
    sessionSecret = recovered;
  }
}

if (!sessionSecret) {
  if (isSessionSecretMissingInProd(sessionSecret, isProduction)) {
    console.error(
      '[SchoolHub] ERROR: SESSION_SECRET environment variable is required in production for HMAC cookie signing.',
    );
    process.exit(1);
  }
  console.warn(
    '[SchoolHub] WARNING: SESSION_SECRET is not set. Cookie HMAC signing is disabled in non-production; server-side session tokens in PostgreSQL remain enforced.',
  );
}

export type RbacMode = 'legacy' | 'shadow' | 'enforced';

export interface RbacModeResolution {
  mode: RbacMode;
  isInvalid: boolean;
}

export function resolveRbacModeConfig(raw: string | undefined): RbacModeResolution {
  if (!raw) {
    return { mode: 'legacy', isInvalid: false };
  }
  const normalized = raw.trim().toLowerCase();
  if (!normalized) {
    return { mode: 'legacy', isInvalid: false };
  }
  if (normalized === 'legacy' || normalized === 'shadow' || normalized === 'enforced') {
    return { mode: normalized, isInvalid: false };
  }
  return { mode: 'legacy', isInvalid: true };
}

export function parseRbacMode(raw: string | undefined): RbacMode {
  return resolveRbacModeConfig(raw).mode;
}

const bootstrapAdminToken = cleanEnvValue(process.env.BOOTSTRAP_ADMIN_TOKEN);
const trustProxyHops = parseTrustProxyHops(process.env.TRUST_PROXY_HOPS);
const rawRbacMode = cleanEnvValue(process.env.RBAC_MODE);
const rbacModeResolution = resolveRbacModeConfig(rawRbacMode);
const rbacMode = rbacModeResolution.mode;
const adminPassword = cleanEnvValue(process.env.ADMIN_PASSWORD);

if (rbacModeResolution.isInvalid) {
  console.warn(
    `[SchoolHub] WARNING: Invalid RBAC_MODE value provided; defaulting strictly to "${rbacMode}".`,
  );
} else {
  console.info(`[SchoolHub] RBAC mode resolved to "${rbacMode}".`);
}

export const env = {
  nodeEnv,
  isProduction,
  isDevelopment,
  port: Number(process.env.PORT ?? 3000),
  trustProxyHops,
  rbacMode,
  databaseUrl,
  sessionSecret,
  bootstrapAdminToken,
  adminUsername: cleanEnvValue(process.env.ADMIN_USERNAME) || 'admin',
  adminEmail: cleanEnvValue(process.env.ADMIN_EMAIL).toLowerCase() || 'admin@schoolhub.local',
  adminPassword,
} as const;
