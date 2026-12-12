import type { ConflictResolutionRule, SyncConflictRecord } from '../contracts.ts';

export const DEFAULT_CONFLICT_RULES: Record<string, ConflictResolutionRule['strategy']> = {
  academic_year: 'server_wins',
  group: 'merge_non_conflicting',
  student: 'manual_review',
  teacher: 'merge_non_conflicting',
  subject: 'server_wins',
  room: 'server_wins',
  period: 'server_wins',
  timetable_entry: 'server_wins',
  lesson: 'merge_non_conflicting',
  // Safer default: attendance changes require explicit review until product owner confirms otherwise
  attendance: 'manual_review',
  message: 'client_wins',
  announcement: 'server_wins',
};

const DEFAULT_FALLBACK_STRATEGY: ConflictResolutionRule['strategy'] = 'manual_review';

const METADATA_KEYS = new Set([
  'id',
  'created_at',
  'updated_at',
  'version',
  'sync_status',
  'last_synced_at',
  'device_id',
]);

export interface DetailedConflictResolution<T extends Record<string, unknown>> {
  action: 'local' | 'remote' | 'merged' | 'manual';
  resolved: T;
  conflictingFields: string[];
  reason: SyncConflictRecord['reason'];
}

/**
 * Order-insensitive recursive deep equality for JSON-compatible values.
 * Object keys are compared regardless of insertion order; array order is preserved.
 */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }

  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  if (a instanceof Date || b instanceof Date) {
    return false;
  }

  const aIsArray = Array.isArray(a);
  const bIsArray = Array.isArray(b);
  if (aIsArray !== bIsArray) {
    return false;
  }

  if (aIsArray && bIsArray) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }

  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA).filter((k) => objA[k] !== undefined);
  const keysB = Object.keys(objB).filter((k) => objB[k] !== undefined);
  if (keysA.length !== keysB.length) return false;

  for (const key of keysA) {
    if (!(key in objB)) return false;
    if (!deepEqual(objA[key], objB[key])) return false;
  }
  return true;
}

export class ConflictResolver {
  getStrategy(entityType: string): ConflictResolutionRule['strategy'] {
    return DEFAULT_CONFLICT_RULES[entityType] ?? DEFAULT_FALLBACK_STRATEGY;
  }

  resolveConflict<T extends { version: number }>(
    entityType: string,
    localVersion: T,
    remoteVersion: T,
  ): { resolved: T; action: 'local' | 'remote' | 'manual' } {
    const strategy = this.getStrategy(entityType);

    if (strategy === 'server_wins') {
      return { resolved: remoteVersion, action: 'remote' };
    }

    if (strategy === 'client_wins') {
      return { resolved: localVersion, action: 'local' };
    }

    if (strategy === 'manual_review') {
      return { resolved: remoteVersion, action: 'manual' };
    }

    if (localVersion.version > remoteVersion.version) {
      return { resolved: localVersion, action: 'local' };
    }

    if (remoteVersion.version > localVersion.version) {
      return { resolved: remoteVersion, action: 'remote' };
    }

    return { resolved: remoteVersion, action: 'remote' };
  }

  /**
   * Performs field-level conflict analysis using optional `baseVersion` snapshot.
   * - Deleted on server while local edit is pending: never silently resurrects;
   *   flags `manual` for non-`server_wins` entities or returns `remote` with
   *   `reason: 'server_deleted'` for `server_wins` (caller records audit snapshot).
   * - `server_wins`: always returns `remote` with `conflictingFields` so caller
   *   preserves both snapshots in `sync_conflicts` with `status: 'resolved_remote'`.
   * - `merge_non_conflicting`: performs true three-way merge using `baseVersion`;
   *   merges disjoint field edits and flags `manual` when both sides edited the
   *   same field differently (or when no base snapshot exists for a differing field).
   * - `manual_review` (also the safe fallback default): flags `manual` whenever
   *   any non-metadata field differs.
   */
  resolveWithDetails<T extends Record<string, unknown> & { version: number; deleted_at?: string | null }>(
    entityType: string,
    localVersion: T,
    remoteVersion: T,
    baseVersion?: Record<string, unknown> | null,
  ): DetailedConflictResolution<T> {
    const strategy = this.getStrategy(entityType);

    // Server deleted record while local edit is pending
    if (remoteVersion.deleted_at && !localVersion.deleted_at) {
      if (strategy === 'server_wins') {
        return {
          action: 'remote',
          resolved: remoteVersion,
          conflictingFields: ['deleted_at'],
          reason: 'server_deleted',
        };
      }
      return {
        action: 'manual',
        resolved: remoteVersion,
        conflictingFields: ['deleted_at'],
        reason: 'server_deleted',
      };
    }

    const keys = new Set<string>([
      ...Object.keys(localVersion),
      ...Object.keys(remoteVersion),
    ]);

    const differingFields: string[] = [];
    const conflictingFields: string[] = [];
    const merged: Record<string, unknown> = { ...remoteVersion };

    for (const key of keys) {
      if (METADATA_KEYS.has(key)) continue;

      const localVal = localVersion[key];
      const remoteVal = remoteVersion[key];
      if (deepEqual(localVal, remoteVal)) continue;

      differingFields.push(key);

      if (baseVersion && key in baseVersion) {
        const baseVal = baseVersion[key];
        const localChanged = !deepEqual(localVal, baseVal);
        const remoteChanged = !deepEqual(remoteVal, baseVal);

        if (localChanged && !remoteChanged) {
          merged[key] = localVal;
          continue;
        }
        if (!localChanged && remoteChanged) {
          merged[key] = remoteVal;
          continue;
        }
      }

      conflictingFields.push(key);
    }

    if (differingFields.length === 0) {
      return {
        action: 'merged',
        resolved: {
          ...merged,
          version: Math.max(localVersion.version, remoteVersion.version),
        } as T,
        conflictingFields: [],
        reason: 'concurrent_edit',
      };
    }

    if (strategy === 'server_wins') {
      return {
        action: 'remote',
        resolved: remoteVersion,
        conflictingFields: differingFields,
        reason: 'version_mismatch',
      };
    }

    if (strategy === 'client_wins') {
      return {
        action: 'local',
        resolved: localVersion,
        conflictingFields: differingFields,
        reason: 'version_mismatch',
      };
    }

    if (strategy === 'merge_non_conflicting' && conflictingFields.length === 0) {
      return {
        action: 'merged',
        resolved: {
          ...merged,
          version: Math.max(localVersion.version, remoteVersion.version),
        } as T,
        conflictingFields: [],
        reason: 'concurrent_edit',
      };
    }

    // `manual_review` (and default fallback) or overlapping `merge_non_conflicting`
    return {
      action: 'manual',
      resolved: remoteVersion,
      conflictingFields: conflictingFields.length > 0 ? conflictingFields : differingFields,
      reason: 'concurrent_edit',
    };
  }
}

export const conflictResolver = new ConflictResolver();
