/**
 * Feature flag controlling whether real outbound sync is permitted.
 *
 * DEFERRED GATE 3.5 POLICY:
 * Production outbound synchronization MUST remain disabled (`false`) until
 * Gate 3.5 staging validation is explicitly completed and approved.
 */
export function isSyncEngineEnabled(flagOverride?: string): boolean {
  const raw =
    flagOverride ??
    (typeof import.meta !== 'undefined' && import.meta.env
      ? (import.meta.env.VITE_ENABLE_SYNC_ENGINE as string | undefined)
      : undefined) ??
    (typeof process !== 'undefined' && process.env
      ? process.env.VITE_ENABLE_SYNC_ENGINE
      : undefined);

  return raw === 'true';
}
