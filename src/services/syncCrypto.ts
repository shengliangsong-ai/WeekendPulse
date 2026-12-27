/**
 * Client-side End-to-End Encryption (AES-256-GCM) for device-to-device transfers.
 * Binary envelope format:
 *   [0..5]   ASCII magic "WPENC1"
 *   [6..17]  12-byte random AES-GCM IV
 *   [18..]   AES-256-GCM ciphertext + 16-byte authentication tag
 *
 * Keys travel ONLY inside the URL #fragment (which browsers never send to the server).
 */

const MAGIC = new Uint8Array([0x57, 0x50, 0x45, 0x4e, 0x43, 0x31]); // "WPENC1"
const IV_BYTES = 12;
const KEY_BYTES = 32; // AES-256

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(b64u: string): Uint8Array {
  const normalized = b64u.trim().replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + '='.repeat(padLen);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function getWebCrypto(): Crypto {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    throw new Error(
      'End-to-end encryption requires a secure browser context (HTTPS or localhost).'
    );
  }
  return crypto;
}

export function generateTransferKeyBase64Url(): string {
  const keyBytes = new Uint8Array(KEY_BYTES);
  getWebCrypto().getRandomValues(keyBytes);
  return bytesToBase64Url(keyBytes);
}

export function generateRandomTokenHex(numBytes = 16): string {
  const bytes = new Uint8Array(numBytes);
  getWebCrypto().getRandomValues(bytes);
  return bytesToHex(bytes);
}

export async function sha256Hex(raw: string): Promise<string> {
  const data = new TextEncoder().encode(raw);
  const digest = await getWebCrypto().subtle.digest('SHA-256', data);
  return bytesToHex(new Uint8Array(digest));
}

export function isEncryptedPayloadBytes(bytes: Uint8Array): boolean {
  if (bytes.length < MAGIC.length + IV_BYTES + 16) return false;
  for (let i = 0; i < MAGIC.length; i++) {
    if (bytes[i] !== MAGIC[i]) return false;
  }
  return true;
}

async function importAesKeyFromBase64Url(keyBase64Url: string): Promise<CryptoKey> {
  const raw = base64UrlToBytes(keyBase64Url);
  if (raw.length !== KEY_BYTES) {
    throw new Error('Invalid encryption key length in sync link.');
  }
  return getWebCrypto().subtle.importKey(
    'raw',
    raw as BufferSource,
    {name: 'AES-GCM'},
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptBlobForTransfer(
  plainBlob: Blob,
  keyBase64Url: string
): Promise<Blob> {
  const key = await importAesKeyFromBase64Url(keyBase64Url);
  const iv = new Uint8Array(IV_BYTES);
  getWebCrypto().getRandomValues(iv);
  const plainBytes = new Uint8Array(await plainBlob.arrayBuffer());
  const cipherBuffer = await getWebCrypto().subtle.encrypt(
    {name: 'AES-GCM', iv},
    key,
    plainBytes as BufferSource
  );
  const cipherBytes = new Uint8Array(cipherBuffer);

  const envelope = new Uint8Array(MAGIC.length + IV_BYTES + cipherBytes.length);
  envelope.set(MAGIC, 0);
  envelope.set(iv, MAGIC.length);
  envelope.set(cipherBytes, MAGIC.length + IV_BYTES);

  return new Blob([envelope], {type: 'application/octet-stream'});
}

export async function decryptTransferBlob(
  encryptedBlob: Blob,
  keyBase64Url: string
): Promise<Blob> {
  const bytes = new Uint8Array(await encryptedBlob.arrayBuffer());
  if (!isEncryptedPayloadBytes(bytes)) {
    throw new Error('Received transfer is missing the expected encrypted header.');
  }
  const key = await importAesKeyFromBase64Url(keyBase64Url);
  const iv = bytes.slice(MAGIC.length, MAGIC.length + IV_BYTES);
  const cipher = bytes.slice(MAGIC.length + IV_BYTES);

  try {
    const plainBuffer = await getWebCrypto().subtle.decrypt(
      {name: 'AES-GCM', iv},
      key,
      cipher as BufferSource
    );
    return new Blob([plainBuffer], {type: 'application/zip'});
  } catch {
    throw new Error(
      'Unable to decrypt transfer. Check that you scanned the complete QR code or pasted the full encrypted link.'
    );
  }
}

export interface ParsedSyncLink {
  kind: 'pair' | 'send';
  id: string; // pairId (16 hex) or code (6 digits)
  key: string | null;
  uploadToken: string | null; // only for kind === 'pair'
  pickupToken: string | null; // only for kind === 'send'
}

/**
 * Parses a Weekend Pulse sync/pairing URL from window.location or a pasted string.
 * Supports:
 *  - Receiver-shows-QR pairing link:  /?pair=<16hex>#k=<key>&u=<uploadToken>
 *  - Sender-shows-QR pickup link:     /?sync=<6digits>#k=<key>&p=<pickupToken>
 *  - Legacy 6-digit sync link/code:   /?sync=<6digits> or "123456"
 */
export function parseSyncLinkInput(rawInput: string): ParsedSyncLink | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  // Bare 6-digit fallback code
  if (/^\d{6}$/.test(trimmed)) {
    return {
      kind: 'send',
      id: trimmed,
      key: null,
      uploadToken: null,
      pickupToken: null,
    };
  }

  let url: URL;
  try {
    url = new URL(trimmed, typeof window !== 'undefined' ? window.location.origin : 'https://localhost');
  } catch {
    return null;
  }

  const hashParams = new URLSearchParams(url.hash.replace(/^#/, ''));
  const rawKey = hashParams.get('k')?.trim() || null;
  const rawUpload = hashParams.get('u')?.trim() || null;
  const rawPickup = hashParams.get('p')?.trim() || null;

  const pairId = url.searchParams.get('pair')?.trim().toLowerCase() ?? '';
  if (/^[a-f0-9]{16}$/.test(pairId)) {
    if (!rawKey || !rawUpload || !/^[a-f0-9]{32,128}$/i.test(rawUpload)) {
      return null;
    }
    return {
      kind: 'pair',
      id: pairId,
      key: rawKey,
      uploadToken: rawUpload,
      pickupToken: null,
    };
  }

  const syncRaw = url.searchParams.get('sync')?.trim() ?? '';
  const digits = syncRaw.replace(/\D/g, '').slice(0, 6);
  if (/^\d{6}$/.test(digits)) {
    return {
      kind: 'send',
      id: digits,
      key: rawKey,
      uploadToken: null,
      pickupToken: rawPickup && /^[a-f0-9]{32,128}$/i.test(rawPickup) ? rawPickup : null,
    };
  }

  return null;
}
