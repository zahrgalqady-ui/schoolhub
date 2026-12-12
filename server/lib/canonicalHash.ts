import crypto from 'node:crypto';

/**
 * Deterministic canonical JSON serializer used for server-side idempotency hashing.
 *
 * Canonicalization rules:
 * - Object keys are sorted lexicographically at every nesting depth.
 * - Object properties whose value is `undefined` are omitted (matching JSON semantics).
 * - Array element ordering is preserved (undefined array entries become null, matching JSON).
 * - `Date` instances are serialized as ISO-8601 UTC strings.
 * - `-0` is normalized to `0`.
 * - Non-finite numbers (`NaN`, `Infinity`, `-Infinity`) are rejected explicitly.
 */
export function canonicalizeJson(value: unknown): string {
  if (value === null) {
    return 'null';
  }

  const valueType = typeof value;

  if (valueType === 'boolean') {
    return value ? 'true' : 'false';
  }

  if (valueType === 'number') {
    const num = value as number;
    if (!Number.isFinite(num)) {
      throw new Error('Cannot canonicalize non-finite number for idempotency hash');
    }
    return Object.is(num, -0) ? '0' : JSON.stringify(num);
  }

  if (valueType === 'string') {
    return JSON.stringify(value);
  }

  if (valueType === 'undefined') {
    return 'null';
  }

  if (value instanceof Date) {
    return JSON.stringify(value.toISOString());
  }

  if (Array.isArray(value)) {
    const serializedItems = value.map((item) => canonicalizeJson(item));
    return `[${serializedItems.join(',')}]`;
  }

  if (valueType === 'object') {
    const record = value as Record<string, unknown>;
    const sortedKeys = Object.keys(record).sort();
    const entries: string[] = [];

    for (const key of sortedKeys) {
      const propValue = record[key];
      if (propValue === undefined) {
        continue;
      }
      entries.push(`${JSON.stringify(key)}:${canonicalizeJson(propValue)}`);
    }

    return `{${entries.join(',')}}`;
  }

  throw new Error(`Unsupported value type "${valueType}" in canonical idempotency payload`);
}

export interface PayloadHashInput {
  entityType: string;
  operationType: string;
  payload: unknown;
}

/**
 * Computes a lowercase SHA-256 hex digest (64 characters) over the canonical
 * representation of an idempotent operation envelope.
 */
export function computePayloadHash(input: PayloadHashInput): string {
  const canonical = canonicalizeJson({
    entityType: input.entityType.trim(),
    operationType: input.operationType.trim().toUpperCase(),
    payload: input.payload,
  });

  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}
