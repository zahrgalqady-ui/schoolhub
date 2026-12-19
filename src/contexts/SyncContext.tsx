import { useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { CursorExpiredError, type SyncConflictRecord, type SyncQueueItem } from '../core/contracts.ts';
import { HttpSyncTransport } from '../core/sync/HttpSyncTransport.ts';
import { isSyncEngineEnabled } from '../core/sync/syncFeatureFlag.ts';
import { syncOutboxManager } from '../core/sync/SyncOutboxManager.ts';
import { WebSyncEngine } from '../core/sync/WebSyncEngine.ts';
import { getDefaultApiBaseUrl } from '../platform/runtime.ts';
import { useAuth } from './AuthContext.tsx';

export interface SyncContextValue {
  enabled: boolean;
  isOnline: boolean;
  isSyncing: boolean;
  pendingCount: number;
  failedCount: number;
  conflictCount: number;
  schemaNotMigrated: boolean;
  lastError: string | null;
  unresolvedConflicts: SyncConflictRecord[];
  failedOperations: SyncQueueItem[];
  triggerSync: () => Promise<void>;
  getUnsentCount: () => Promise<number>;
  prepareLogout: (options?: { force?: boolean }) => Promise<{ unsentCount: number; cleared: boolean }>;
  retryFailed: (operationId: string) => Promise<boolean>;
  discardFailed: (operationId: string) => Promise<{ discarded: boolean; reverted: boolean; discardedCount: number }>;
  resolveConflictKeepRemote: (conflictId: string) => Promise<boolean>;
  resolveConflictKeepLocal: (conflictId: string) => Promise<boolean>;
  refreshStats: () => Promise<void>;
}

const DISABLED_VALUE: SyncContextValue = {
  enabled: false,
  isOnline: true,
  isSyncing: false,
  pendingCount: 0,
  failedCount: 0,
  conflictCount: 0,
  schemaNotMigrated: false,
  lastError: null,
  unresolvedConflicts: [],
  failedOperations: [],
  triggerSync: async () => undefined,
  getUnsentCount: async () => 0,
  prepareLogout: async () => ({ unsentCount: 0, cleared: true }),
  retryFailed: async () => false,
  discardFailed: async () => ({ discarded: false, reverted: false, discardedCount: 0 }),
  resolveConflictKeepRemote: async () => false,
  resolveConflictKeepLocal: async () => false,
  refreshStats: async () => undefined,
};

const SyncContext = createContext<SyncContextValue>(DISABLED_VALUE);

/**
 * Provides optional offline sync lifecycle integration gated strictly behind
 * `VITE_ENABLE_SYNC_ENGINE === 'true'`.
 *
 * When disabled (default) or when `isPreviewMode === true`:
 * - NO `WebSyncEngine` or `HttpSyncTransport` is instantiated.
 * - NO Dexie database is opened.
 * - NO `online` / `BroadcastChannel` listeners are registered.
 * - Existing `apiRequest` flows run 100% unchanged.
 */
export function SyncProvider({ children }: { children: ReactNode }) {
  const { user, isPreviewMode } = useAuth();
  const queryClient = useQueryClient();

  const featureEnabled = useMemo(() => isSyncEngineEnabled(), []);
  const activeSyncEnabled = featureEnabled && !isPreviewMode;

  const engineRef = useRef<WebSyncEngine | null>(null);
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
      ? navigator.onLine
      : true,
  );
  const [isSyncing, setIsSyncing] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [failedCount, setFailedCount] = useState(0);
  const [conflictCount, setConflictCount] = useState(0);
  const [schemaNotMigrated, setSchemaNotMigrated] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);
  const [unresolvedConflicts, setUnresolvedConflicts] = useState<SyncConflictRecord[]>([]);
  const [failedOperations, setFailedOperations] = useState<SyncQueueItem[]>([]);

  const activeUserId =
    activeSyncEnabled && !user?.forcePasswordChange ? (user?.id ?? null) : null;

  const refreshStats = useCallback(async () => {
    const engine = engineRef.current;
    if (!activeSyncEnabled || !engine || !activeUserId) {
      setPendingCount(0);
      setFailedCount(0);
      setConflictCount(0);
      setUnresolvedConflicts([]);
      setFailedOperations([]);
      return;
    }

    const [stats, conflicts, failedOps] = await Promise.all([
      syncOutboxManager.getQueueStats(activeUserId),
      engine.getUnresolvedConflictsForUser(activeUserId),
      engine.getFailedOperationsForUser(activeUserId),
    ]);

    setPendingCount(stats.pending + stats.processing);
    setFailedCount(stats.failed);
    setConflictCount(conflicts.length);
    setUnresolvedConflicts(conflicts);
    setFailedOperations(failedOps);
  }, [activeSyncEnabled, activeUserId]);

  const triggerSync = useCallback(async () => {
    const engine = engineRef.current;
    if (!activeSyncEnabled || !engine || !activeUserId) {
      return;
    }
    setIsSyncing(true);
    setLastError(null);
    try {
      const outbound = await engine.runOutboundSync();
      if (outbound.schemaNotMigrated) {
        setSchemaNotMigrated(true);
        setLastError('SYNC_SCHEMA_NOT_MIGRATED');
      } else {
        setSchemaNotMigrated(false);
      }

      try {
        await engine.runInboundSync('group');
      } catch (pullErr) {
        if (pullErr instanceof CursorExpiredError) {
          await engine.performFullSyncRecovery('group');
        } else {
          const code =
            typeof pullErr === 'object' && pullErr !== null && 'code' in pullErr
              ? String((pullErr as { code?: unknown }).code)
              : '';
          if (code === 'SYNC_SCHEMA_NOT_MIGRATED') {
            setSchemaNotMigrated(true);
            setLastError('SYNC_SCHEMA_NOT_MIGRATED');
          } else {
            throw pullErr;
          }
        }
      }

      void queryClient.invalidateQueries({ queryKey: ['groups'] });
    } catch (err) {
      setLastError(err instanceof Error ? err.message : 'Sync failed');
    } finally {
      setIsSyncing(false);
      await refreshStats();
    }
  }, [activeSyncEnabled, activeUserId, queryClient, refreshStats]);

  // Track browser online/offline state ONLY when sync feature is active.
  useEffect(() => {
    if (!activeSyncEnabled || typeof window === 'undefined') {
      return;
    }
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [activeSyncEnabled]);

  // Instantiate WebSyncEngine lazily and ONLY when flag is enabled AND not in preview mode.
  useEffect(() => {
    if (!activeSyncEnabled) {
      if (engineRef.current) {
        engineRef.current.stopAutoSyncListeners();
        engineRef.current = null;
      }
      return;
    }

    const transport = new HttpSyncTransport({ baseUrl: getDefaultApiBaseUrl() });
    const engine = new WebSyncEngine(transport);
    engineRef.current = engine;
    engine.startAutoSyncListeners();

    let bc: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      bc = new BroadcastChannel('schoolhub-sync-events');
      bc.onmessage = () => {
        void queryClient.invalidateQueries({ queryKey: ['groups'] });
        void refreshStats();
      };
    }

    return () => {
      if (bc) bc.close();
      engine.stopAutoSyncListeners();
      engineRef.current = null;
    };
  }, [activeSyncEnabled, queryClient, refreshStats]);

  // Bind authenticated user identity to WebSyncEngine (handles account switches via syncEpoch).
  useEffect(() => {
    const engine = engineRef.current;
    if (!activeSyncEnabled || !engine) {
      return;
    }

    let cancelled = false;
    void (async () => {
      await engine.setAuthenticatedUser(activeUserId);
      if (cancelled) return;
      await refreshStats();
      if (activeUserId && isOnline) {
        await triggerSync();
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeSyncEnabled, activeUserId, isOnline, refreshStats, triggerSync]);

  const getUnsentCount = useCallback(async () => {
    if (!activeSyncEnabled || !activeUserId) {
      return 0;
    }
    const stats = await syncOutboxManager.getQueueStats(activeUserId);
    return stats.pending + stats.processing + stats.failed + stats.blocked;
  }, [activeSyncEnabled, activeUserId]);

  const prepareLogout = useCallback(
    async (options?: { force?: boolean }) => {
      const engine = engineRef.current;
      if (!activeSyncEnabled || !engine || !activeUserId) {
        return { unsentCount: 0, cleared: true };
      }
      return engine.logout({ userId: activeUserId, force: options?.force });
    },
    [activeSyncEnabled, activeUserId],
  );

  const retryFailed = useCallback(
    async (operationId: string) => {
      const engine = engineRef.current;
      if (!activeSyncEnabled || !engine || !activeUserId) return false;
      const ok = await engine.retryFailedOperation(activeUserId, operationId);
      await refreshStats();
      return ok;
    },
    [activeSyncEnabled, activeUserId, refreshStats],
  );

  const discardFailed = useCallback(
    async (operationId: string) => {
      const engine = engineRef.current;
      if (!activeSyncEnabled || !engine || !activeUserId) {
        return { discarded: false, reverted: false, discardedCount: 0 };
      }
      const res = await engine.discardFailedOperation(activeUserId, operationId);
      void queryClient.invalidateQueries({ queryKey: ['groups'] });
      await refreshStats();
      return res;
    },
    [activeSyncEnabled, activeUserId, queryClient, refreshStats],
  );

  const resolveConflictKeepRemote = useCallback(
    async (conflictId: string) => {
      const engine = engineRef.current;
      if (!activeSyncEnabled || !engine || !activeUserId) return false;
      const ok = await engine.resolveConflictKeepRemote(activeUserId, conflictId);
      void queryClient.invalidateQueries({ queryKey: ['groups'] });
      await refreshStats();
      return ok;
    },
    [activeSyncEnabled, activeUserId, queryClient, refreshStats],
  );

  const resolveConflictKeepLocal = useCallback(
    async (conflictId: string) => {
      const engine = engineRef.current;
      if (!activeSyncEnabled || !engine || !activeUserId) return false;
      const ok = await engine.resolveConflictKeepLocal(activeUserId, conflictId);
      void queryClient.invalidateQueries({ queryKey: ['groups'] });
      await refreshStats();
      return ok;
    },
    [activeSyncEnabled, activeUserId, queryClient, refreshStats],
  );

  const value = useMemo<SyncContextValue>(() => {
    if (!activeSyncEnabled) {
      return DISABLED_VALUE;
    }
    return {
      enabled: true,
      isOnline,
      isSyncing,
      pendingCount,
      failedCount,
      conflictCount,
      schemaNotMigrated,
      lastError,
      unresolvedConflicts,
      failedOperations,
      triggerSync,
      getUnsentCount,
      prepareLogout,
      retryFailed,
      discardFailed,
      resolveConflictKeepRemote,
      resolveConflictKeepLocal,
      refreshStats,
    };
  }, [
    activeSyncEnabled,
    isOnline,
    isSyncing,
    pendingCount,
    failedCount,
    conflictCount,
    schemaNotMigrated,
    lastError,
    unresolvedConflicts,
    failedOperations,
    triggerSync,
    getUnsentCount,
    prepareLogout,
    retryFailed,
    discardFailed,
    resolveConflictKeepRemote,
    resolveConflictKeepLocal,
    refreshStats,
  ]);

  return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>;
}

export function useSync(): SyncContextValue {
  return useContext(SyncContext);
}
