const RECEIPTS_STORAGE_KEY = 'baypeloton_rsvp_receipts_v1';

function readReceiptMap(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(RECEIPTS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' && v.length > 0 && v.length <= 128) {
        clean[k] = v;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

function writeReceiptMap(map: Record<string, string>) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(RECEIPTS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota / private mode failures
  }
}

export function saveRsvpReceipt(rsvpId: string, cancelToken: string) {
  if (!rsvpId || !cancelToken) return;
  const map = readReceiptMap();
  map[rsvpId] = cancelToken;
  // Cap map size to most recent 50 entries
  const keys = Object.keys(map);
  if (keys.length > 50) {
    for (const oldKey of keys.slice(0, keys.length - 50)) {
      delete map[oldKey];
    }
  }
  writeReceiptMap(map);
}

export function getRsvpReceipt(rsvpId: string): string | null {
  return readReceiptMap()[rsvpId] ?? null;
}

export function removeRsvpReceipt(rsvpId: string) {
  const map = readReceiptMap();
  if (rsvpId in map) {
    delete map[rsvpId];
    writeReceiptMap(map);
  }
}
