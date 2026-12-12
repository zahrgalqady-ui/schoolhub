export interface DecodedSyncCursor {
  txid: string;
  changeId: string;
}

const UINT_REGEX = /^[0-9]+$/;

/**
 * Encodes a gap-free change-log cursor in `<xid8>:<change_id>` format.
 * Treated as an opaque string by clients. Never loses precision like JS Date.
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
 * Decodes and validates a change-log cursor. Returns `null` when input is empty.
 * Throws `Error` for malformed cursors so callers return HTTP 400.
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
