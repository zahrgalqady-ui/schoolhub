import type { IDatabaseAdapter } from '../core/contracts.ts';
import { desktopDatabaseAdapter } from './desktop/desktopAdapter.ts';
import { mobileDatabaseAdapter } from './mobile/mobileAdapter.ts';
import { webDatabaseAdapter } from './web/webAdapter.ts';

export type SchoolHubPlatform = 'web' | 'android' | 'ios' | 'macos';

interface GlobalWithNativeBridges {
  Capacitor?: {
    isNativePlatform?: () => boolean;
    getPlatform?: () => string;
  };
  __TAURI__?: unknown;
  __TAURI_INTERNALS__?: unknown;
}

/**
 * Detects the active runtime environment without hard-importing native-only packages.
 */
export function detectPlatform(envOverride?: Partial<GlobalWithNativeBridges>): SchoolHubPlatform {
  const host = (envOverride ?? (globalThis as unknown as GlobalWithNativeBridges));

  if (host.__TAURI__ || host.__TAURI_INTERNALS__) {
    return 'macos';
  }

  if (host.Capacitor?.isNativePlatform?.()) {
    const capPlatform = host.Capacitor.getPlatform?.();
    if (capPlatform === 'android') return 'android';
    if (capPlatform === 'ios') return 'ios';
  }

  return 'web';
}

export function getPlatformAdapter(platform: SchoolHubPlatform = detectPlatform()): IDatabaseAdapter {
  switch (platform) {
    case 'android':
    case 'ios':
      return mobileDatabaseAdapter;
    case 'macos':
      return desktopDatabaseAdapter;
    case 'web':
    default:
      return webDatabaseAdapter;
  }
}

/**
 * Resolves the API base URL for `HttpSyncTransport`:
 * - Web uses same-origin (`''`) so `HttpOnly` cookies work cleanly.
 * - Packaged native runtimes (Android, iOS, macOS) read `VITE_API_BASE_URL`
 *   when configured so they target the deployed SchoolHub API server.
 */
export function getDefaultApiBaseUrl(
  platform: SchoolHubPlatform = detectPlatform(),
  configuredBaseUrl?: string,
): string {
  const raw =
    configuredBaseUrl ??
    (typeof import.meta !== 'undefined' && import.meta.env
      ? (import.meta.env.VITE_API_BASE_URL as string | undefined)
      : undefined) ??
    '';

  if (platform === 'web' && !configuredBaseUrl) {
    return '';
  }
  return raw.replace(/\/+$/, '');
}
