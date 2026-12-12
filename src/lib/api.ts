import type { TimetableConflictDetail } from '../../shared/schemas.ts';

export class ApiError extends Error {
  readonly status: number;
  readonly details?: Array<{ path: string; message: string }>;
  readonly conflicts?: TimetableConflictDetail[];

  constructor(
    status: number,
    message: string,
    details?: Array<{ path: string; message: string }>,
    conflicts?: TimetableConflictDetail[],
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
    this.conflicts = conflicts;
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
}

export async function apiRequest<T>(url: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'XMLHttpRequest',
  };

  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const response = await fetch(url, {
    method: options.method ?? 'GET',
    credentials: 'include',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: options.signal,
  });

  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    const errObj =
      typeof parsed === 'object' && parsed !== null
        ? (parsed as {
            error?: unknown;
            reason?: unknown;
            details?: Array<{ path: string; message: string }>;
            conflicts?: TimetableConflictDetail[];
          })
        : null;
    const message =
      typeof errObj?.error === 'string' && errObj.error
        ? errObj.error
        : typeof errObj?.reason === 'string' && errObj.reason
          ? errObj.reason
          : `Request failed (${response.status})`;
    throw new ApiError(response.status, message, errObj?.details, errObj?.conflicts);
  }

  return parsed as T;
}
