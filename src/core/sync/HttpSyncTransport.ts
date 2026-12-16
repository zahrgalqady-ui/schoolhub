import {
  CursorExpiredError,
  NetworkError,
  type InboundPullPage,
  type OutboundPushResult,
  type SyncConflictRecord,
  type SyncQueueItem,
  type SyncTransport,
} from '../contracts.ts';

export interface HttpSyncTransportOptions {
  /** Base URL prefix (empty string for same-origin browser calls). */
  baseUrl?: string;
  /** Optional custom fetch (useful for tests or platform adapters). */
  fetchFn?: typeof fetch;
  /** Optional request timeout in milliseconds (default 15_000). */
  timeoutMs?: number;
  /** Optional extra headers (e.g. session cookie header in Node integration tests). */
  headers?: () => Record<string, string>;
}

const VALID_CONFLICT_REASONS = new Set<SyncConflictRecord['reason']>([
  'version_mismatch',
  'concurrent_edit',
  'server_deleted',
  'idempotency_conflict',
]);

function parseRetryAfterMs(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined;
  const seconds = Number(headerValue);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000);
  }
  const dateMs = Date.parse(headerValue);
  if (!Number.isNaN(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return undefined;
}

function parseJsonBody(text: string): Record<string, unknown> {
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Real HTTP `SyncTransport` connecting the Dexie `WebSyncEngine` to the
 * Express `/api/sync/*` endpoints using the existing `HttpOnly` cookie session
 * and `X-Requested-With: XMLHttpRequest` CSRF protection header.
 *
 * Throws `NetworkError` exclusively for real connectivity or timeout failures.
 */
export class HttpSyncTransport implements SyncTransport {
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly extraHeaders?: () => Record<string, string>;

  constructor(options?: HttpSyncTransportOptions) {
    this.baseUrl = (options?.baseUrl ?? '').replace(/\/+$/, '');
    this.fetchFn = options?.fetchFn ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = options?.timeoutMs ?? 15_000;
    this.extraHeaders = options?.headers;
  }

  private async requestWithTimeout(
    url: string,
    init: RequestInit,
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      return await this.fetchFn(url, {
        ...init,
        credentials: 'include',
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          ...(this.extraHeaders ? this.extraHeaders() : {}),
          ...(init.headers ?? {}),
        },
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new NetworkError(`Sync request timed out after ${this.timeoutMs}ms`, { cause: err });
      }
      // In fetch(), network disconnection / DNS / connection refused throws TypeError.
      if (err instanceof TypeError) {
        throw new NetworkError(err.message || 'Network request failed', { cause: err });
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  async pushOperation(_userId: string, item: SyncQueueItem): Promise<OutboundPushResult> {
    const payload = JSON.parse(item.payload) as Record<string, unknown>;
    const response = await this.requestWithTimeout(`${this.baseUrl}/api/sync/push`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': item.operation_id,
      },
      body: JSON.stringify({
        operationId: item.operation_id,
        entityType: item.entity_type,
        entityId: item.entity_id,
        operationType: item.operation_type,
        payload,
        baseVersion: item.base_version ?? null,
        clientSchemaVersion: item.client_schema_version,
      }),
    });

    const rawText = await response.text();
    const body = parseJsonBody(rawText);
    const replayed =
      response.headers.get('x-idempotent-replay') === 'true' || Boolean(body.replayed);

    if (response.status === 401) {
      return {
        status: 'unauthorized',
        httpStatus: 401,
        errorMessage: String(body.error ?? body.errorMessage ?? 'Authentication required'),
      };
    }

    if (response.ok) {
      return {
        status: 'ok',
        httpStatus: response.status,
        replayed,
        serverRecord:
          body.serverRecord && typeof body.serverRecord === 'object'
            ? (body.serverRecord as OutboundPushResult['serverRecord'])
            : undefined,
      };
    }

    if (response.status === 409) {
      if (body.status === 'retryable_error') {
        return {
          status: 'retryable_error',
          httpStatus: 409,
          code: typeof body.code === 'string' ? body.code : undefined,
          errorMessage: String(body.errorMessage ?? body.error ?? 'Operation in progress'),
        };
      }
      if (body.status === 'rejected') {
        return {
          status: 'rejected',
          httpStatus: 409,
          code: typeof body.code === 'string' ? body.code : 'UNIQUE_VIOLATION',
          errorMessage: String(body.errorMessage ?? body.error ?? 'Conflict rejected'),
        };
      }
      const rawReason = String(body.reason ?? 'idempotency_conflict');
      const reason = VALID_CONFLICT_REASONS.has(rawReason as SyncConflictRecord['reason'])
        ? (rawReason as SyncConflictRecord['reason'])
        : 'idempotency_conflict';
      return {
        status: 'conflict',
        httpStatus: 409,
        code: typeof body.code === 'string' ? body.code : undefined,
        reason,
        serverRecord:
          body.serverRecord && typeof body.serverRecord === 'object'
            ? (body.serverRecord as OutboundPushResult['serverRecord'])
            : undefined,
        errorMessage: String(body.errorMessage ?? body.error ?? 'Conflict detected'),
      };
    }

    if (response.status === 429) {
      return {
        status: 'retryable_error',
        httpStatus: 429,
        retry_after_ms: parseRetryAfterMs(response.headers.get('retry-after')),
        errorMessage: String(body.errorMessage ?? body.error ?? 'Rate limited'),
      };
    }

    if (response.status >= 500) {
      return {
        status: 'retryable_error',
        httpStatus: response.status,
        code: typeof body.code === 'string' ? body.code : undefined,
        errorMessage: String(body.errorMessage ?? body.error ?? 'Server error'),
      };
    }

    return {
      status: 'rejected',
      httpStatus: response.status,
      code: typeof body.code === 'string' ? body.code : `HTTP_${response.status}`,
      errorMessage: String(body.errorMessage ?? body.error ?? 'Request rejected'),
    };
  }

  async pullChanges(
    _userId: string,
    entityType: string,
    cursor: string | null,
    limit: number,
  ): Promise<InboundPullPage> {
    const params = new URLSearchParams({
      entityType,
      limit: String(limit),
    });
    if (cursor) {
      params.set('cursor', cursor);
    }

    const response = await this.requestWithTimeout(
      `${this.baseUrl}/api/sync/pull?${params.toString()}`,
      { method: 'GET' },
    );

    if (response.status === 401) {
      throw new Error('Authentication required while pulling sync changes');
    }

    const rawText = await response.text();
    const body = parseJsonBody(rawText);

    if (response.status === 410 && body.code === 'CURSOR_EXPIRED') {
      throw new CursorExpiredError(
        String(body.error ?? body.errorMessage ?? 'Sync cursor has expired; full resync required'),
      );
    }

    if (!response.ok) {
      const err = new Error(
        String(body.error ?? body.errorMessage ?? `Inbound sync failed with HTTP ${response.status}`),
      ) as Error & { code?: string; httpStatus?: number };
      if (typeof body.code === 'string') {
        err.code = body.code;
      }
      err.httpStatus = response.status;
      throw err;
    }

    return {
      items: Array.isArray(body.items) ? (body.items as InboundPullPage['items']) : [],
      nextCursor: typeof body.nextCursor === 'string' ? body.nextCursor : null,
      pageEndSeq: typeof body.pageEndSeq === 'string' ? body.pageEndSeq : null,
      minRetainedSeq: typeof body.minRetainedSeq === 'string' ? body.minRetainedSeq : undefined,
      hasMore: Boolean(body.hasMore),
      serverTime: typeof body.serverTime === 'string' ? body.serverTime : undefined,
    };
  }
}
