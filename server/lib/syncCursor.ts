export interface DecodedSyncCursor {
  txid: string;
  changeId: string;
}

const UINT_REGEX = /^[0-9]+$/;
const NON_NEG_INT_REGEX = /^(0|[1-9][0-9]*)$/;
const POS_INT_REGEX = /^[1-9][0-9]*$/;
const SEQ_CURSOR_PREFIX = 'seq:';

/**
 * Encodes a Gate E2 serialized outbox `publish_seq` cursor as an opaque string.
 * Preserves full PostgreSQL BIGINT precision by avoiding JavaScript `Number`.
 */
export function encodePublishSeqCursor(publishSeq: string | bigint): string {
  const raw = typeof publishSeq === 'bigint' ? publishSeq.toString() : String(publishSeq).trim();
  if (!POS_INT_REGEX.test(raw)) {
    throw new Error('Malformed sync cursor: publish_seq must be a positive integer');
  }
  return `${SEQ_CURSOR_PREFIX}${raw}`;
}

/**
 * Decodes and validates a Gate E2 `publish_seq` cursor into a `bigint`.
 * Accepts both `"seq:<digits>"` and raw decimal `"<digits>"` forms.
 * Returns `null` when empty. Throws `Error` starting with `"Malformed sync cursor"`
 * for invalid inputs so callers return HTTP 400.
 */
export function decodePublishSeqCursor(raw: string | null | undefined): bigint | null {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return null;
  }

  const value = trimmed.startsWith(SEQ_CURSOR_PREFIX)
    ? trimmed.slice(SEQ_CURSOR_PREFIX.length)
    : trimmed;

  if (!NON_NEG_INT_REGEX.test(value)) {
    throw new Error('Malformed sync cursor: expected positive integer publish_seq');
  }

  return BigInt(value);
}

/**
 * Evaluates whether a client's last processed `publish_seq` cursor has expired
 * past the server's retained event window (`sync_publish_state.min_retained_seq`).
 *
 * Exact non-false-positive semantics:
 * - When `minRetainedSeq <= 1n`, no events have been purged; every cursor is valid.
 * - When `minRetainedSeq > 1n`, a client at `cursorSeq = minRetainedSeq - 1n` already
 *   received the last purged event and needs `minRetainedSeq` (which IS retained),
 *   so it is still valid. Only `cursorSeq < minRetainedSeq - 1n` is expired.
 */
export function isCursorExpired(cursorSeq: bigint, minRetainedSeq: bigint): boolean {
  return minRetainedSeq > 1n && cursorSeq < minRetainedSeq - 1n;
}

/**
 * @deprecated Legacy `<xid8>:<change_id>` cursor encoder retained only for
 * compatibility with unmigrated Gate 3 test scripts. Use `encodePublishSeqCursor`.
 */
export function encodeSyncCursor(txid: string | number | bigint, changeId: string | number | bigint): string {
  const txidStr = String(txid).trim();
  const changeIdStr = String(changeId).trim();
  if (!UINT_REGEX.test(txidStr) || !UINT_REGEX.test(changeIdStr)) {
    throw new Error('Malformed sync cursor: components must be non-negative integers');
  }
  return `${txidStr}:${changeIdStr}`;
}

/**
 * @deprecated Legacy `<xid8>:<change_id>` cursor decoder retained only for
 * compatibility with unmigrated Gate 3 test scripts. Use `decodePublishSeqCursor`.
 */
export function decodeSyncCursor(raw: string | null | undefined): DecodedSyncCursor | null {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return null;
  }

  const sepIdx = trimmed.indexOf(':');
  if (sepIdx === -1 || trimmed.indexOf(':', sepIdx + 1) !== -1) {
    throw new Error('Malformed sync cursor: expected "<txid>:<changeId>"');
  }

  const txid = trimmed.slice(0, sepIdx);
  const changeId = trimmed.slice(sepIdx + 1);

  if (!UINT_REGEX.test(txid) || !UINT_REGEX.test(changeId)) {
    throw new Error('Malformed sync cursor: invalid numeric component');
  }

  return { txid, changeId };
}
