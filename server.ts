import crypto from 'crypto';
import dns from 'dns/promises';
import dotenv from 'dotenv';
import express from 'express';
import fs from 'fs';
import http from 'http';
import net from 'net';
import path from 'path';
import {fileURLToPath} from 'url';
import {createServer as createViteServer} from 'vite';
import {WebSocket, WebSocketServer} from 'ws';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.resolve(__dirname, 'data');
const SYNC_RELAY_DIR = path.resolve(DATA_DIR, 'sync-relay');

let APP_VERSION = '1.0.0';
let APP_BUILD_TIME: string | null = null;
try {
  const pkg = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8')
  ) as {version?: string};
  if (pkg.version) APP_VERSION = pkg.version;
} catch {
  // Keep fallback version
}
try {
  const metaPath = path.resolve(__dirname, 'dist', 'build-meta.json');
  if (fs.existsSync(metaPath)) {
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as {
      version?: string;
      buildTime?: string;
    };
    if (meta.version) APP_VERSION = meta.version;
    if (meta.buildTime) APP_BUILD_TIME = meta.buildTime;
  }
} catch {
  // Ignore missing build-meta.json in dev
}

const RELAY_TTL_MS = 30 * 60 * 1000;
const PAIR_TTL_MS = 15 * 60 * 1000;
const MAX_RELAY_SLOTS = 20;
const MAX_FAILED_AUTH_ATTEMPTS = 5;
const MAX_RELAY_SINGLE_LIMIT = '60mb';
const MAX_RELAY_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MB per chunk ceiling
const MAX_RELAY_TOTAL_BYTES = 250 * 1024 * 1024; // 250 MB total archive ceiling

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const PAIR_ID_RE = /^[a-f0-9]{16}$/;
const RELAY_CODE_RE = /^\d{6}$/;

function resolveInside(baseDir: string, fileName: string): string | null {
  const resolved = path.resolve(baseDir, fileName);
  if (!resolved.startsWith(baseDir + path.sep)) {
    return null;
  }
  return resolved;
}

function isZipMagicBytes(buf: Buffer): boolean {
  return (
    buf.length >= 4 &&
    buf[0] === 0x50 &&
    buf[1] === 0x4b &&
    buf[2] === 0x03 &&
    buf[3] === 0x04
  );
}

// WPENC1 envelope header: 6-byte ASCII magic + 12-byte IV + AES-256-GCM ciphertext + 16-byte tag
function isEncryptedEnvelope(buf: Buffer): boolean {
  return (
    buf.length >= 34 &&
    buf[0] === 0x57 && // W
    buf[1] === 0x50 && // P
    buf[2] === 0x45 && // E
    buf[3] === 0x4e && // N
    buf[4] === 0x43 && // C
    buf[5] === 0x31 // 1
  );
}

function isValidRelayPayloadHeader(buf: Buffer): boolean {
  return isEncryptedEnvelope(buf) || isZipMagicBytes(buf);
}

function hashRelayToken(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

function verifyRelayToken(expectedHash: string | undefined, providedRaw: string): boolean {
  if (!expectedHash) return true;
  if (!providedRaw || providedRaw.length > 256 || !SHA256_HEX_RE.test(expectedHash)) {
    return false;
  }
  const actualBuf = Buffer.from(hashRelayToken(providedRaw), 'hex');
  const expectedBuf = Buffer.from(expectedHash, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

interface RelayMeta {
  code: string;
  kind?: 'send' | 'pair';
  createdAt: number;
  expiresAt: number;
  bytes: number;
  status: 'waiting' | 'uploading' | 'ready';
  encrypted?: boolean;
  uploadTokenHash?: string;
  pickupTokenHash?: string;
  failedAttempts?: number;
  totalChunks?: number;
  expectedBytes?: number;
  receivedChunks?: number[];
}

function deleteRelaySlot(id: string): void {
  const m = resolveInside(SYNC_RELAY_DIR, `${id}.json`);
  const z = resolveInside(SYNC_RELAY_DIR, `${id}.zip`);
  const e = resolveInside(SYNC_RELAY_DIR, `${id}.enc`);
  const t = resolveInside(SYNC_RELAY_DIR, `${id}.enc.tmp`);
  const zt = resolveInside(SYNC_RELAY_DIR, `${id}.zip.tmp`);
  const p = resolveInside(SYNC_RELAY_DIR, `${id}.parts`);
  if (m) fs.rmSync(m, {force: true});
  if (z) fs.rmSync(z, {force: true});
  if (e) fs.rmSync(e, {force: true});
  if (t) fs.rmSync(t, {force: true});
  if (zt) fs.rmSync(zt, {force: true});
  if (p) fs.rmSync(p, {recursive: true, force: true});
}

function getRelayBlobPath(id: string, meta: RelayMeta): string | null {
  return resolveInside(SYNC_RELAY_DIR, meta.encrypted ? `${id}.enc` : `${id}.zip`);
}

function pruneExpiredRelays(): void {
  fs.mkdirSync(SYNC_RELAY_DIR, {recursive: true});
  const now = Date.now();
  const entries = fs.readdirSync(SYNC_RELAY_DIR).filter((f) => f.endsWith('.json'));
  const active: Array<{code: string; createdAt: number}> = [];

  for (const mf of entries) {
    const code = mf.replace(/\.json$/, '');
    const metaPath = resolveInside(SYNC_RELAY_DIR, mf);
    if (!metaPath) continue;
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as Partial<RelayMeta>;
      const blobPath = meta.encrypted
        ? resolveInside(SYNC_RELAY_DIR, `${code}.enc`)
        : resolveInside(SYNC_RELAY_DIR, `${code}.zip`);
      const missingBlob = meta.status === 'ready' && (!blobPath || !fs.existsSync(blobPath));
      if (!meta.expiresAt || meta.expiresAt <= now || missingBlob) {
        deleteRelaySlot(code);
      } else {
        active.push({code, createdAt: meta.createdAt ?? 0});
      }
    } catch {
      deleteRelaySlot(code);
    }
  }

  if (active.length > MAX_RELAY_SLOTS) {
    active.sort((a, b) => a.createdAt - b.createdAt);
    for (const stale of active.slice(0, active.length - MAX_RELAY_SLOTS)) {
      deleteRelaySlot(stale.code);
    }
  }
}

function generateRelayCode(): string {
  for (let attempt = 0; attempt < 16; attempt++) {
    const candidate = String(crypto.randomInt(100_000, 999_999));
    const metaCheck = resolveInside(SYNC_RELAY_DIR, `${candidate}.json`);
    if (metaCheck && !fs.existsSync(metaCheck)) {
      return candidate;
    }
  }
  return '';
}

function generatePairId(): string {
  for (let attempt = 0; attempt < 8; attempt++) {
    const candidate = crypto.randomBytes(8).toString('hex');
    const metaCheck = resolveInside(SYNC_RELAY_DIR, `${candidate}.json`);
    if (metaCheck && !fs.existsSync(metaCheck)) {
      return candidate;
    }
  }
  return '';
}

async function startServer() {
  fs.mkdirSync(SYNC_RELAY_DIR, {recursive: true});

  const app = express();
  app.use(express.json({limit: '2mb'}));

  // Allow cross-origin /api/* calls strictly from native Capacitor shells (iOS/Android)
  const CAPACITOR_ORIGINS = new Set([
    'capacitor://localhost',
    'ionic://localhost',
    'https://localhost',
  ]);
  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && CAPACITOR_ORIGINS.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, X-Upload-Token, X-Upload-Token-Hash, X-Pickup-Token, X-Pickup-Token-Hash'
      );
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      app: 'weekend-pulse',
      version: APP_VERSION,
      buildTime: APP_BUILD_TIME,
    });
  });

  // Cached Google Elevation API proxy & diagnostic endpoint (bounded LRU-style cache)
  const MAX_ELEVATION_CACHE_ENTRIES = 500;
  const elevationProxyCache = new Map<
    string,
    {elevationM: number; resolutionM?: number; expiresAt: number}
  >();

  const readRelayMeta = (metaPath: string): RelayMeta | null => {
    try {
      const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as Partial<RelayMeta>;
      if (!parsed || typeof parsed !== 'object' || typeof parsed.status !== 'string') {
        return null;
      }
      return parsed as RelayMeta;
    } catch {
      return null;
    }
  };

  const listReceivedChunkIndices = (partDir: string): number[] => {
    try {
      return fs
        .readdirSync(partDir)
        .map((name) => {
          const match = /^chunk-(\d{4})\.part$/.exec(name);
          return match ? Number(match[1]) : -1;
        })
        .filter((idx) => Number.isInteger(idx) && idx >= 0)
        .sort((a, b) => a - b);
    } catch {
      return [];
    }
  };

  app.get('/api/elevation', async (req, res) => {
    const isDiagnostic = req.query.diagnostic === '1';
    const rawLat = req.query.lat !== undefined ? Number(req.query.lat) : isDiagnostic ? 37.8267 : NaN;
    const rawLng = req.query.lng !== undefined ? Number(req.query.lng) : isDiagnostic ? -122.4994 : NaN;

    if (
      !Number.isFinite(rawLat) ||
      !Number.isFinite(rawLng) ||
      rawLat < -90 ||
      rawLat > 90 ||
      rawLng < -180 ||
      rawLng > 180
    ) {
      res.status(400).json({
        ok: false,
        status: 'INVALID_REQUEST',
        error: 'Valid lat and lng query parameters are required.',
      });
      return;
    }

    const cacheKey = `${rawLat.toFixed(3)},${rawLng.toFixed(3)}`;
    const now = Date.now();
    const cached = elevationProxyCache.get(cacheKey);
    if (!isDiagnostic && cached && cached.expiresAt > now) {
      res.json({
        ok: true,
        status: 'OK',
        cached: true,
        elevationM: cached.elevationM,
        resolutionM: cached.resolutionM,
      });
      return;
    }

    const apiKey = (
      process.env.GOOGLE_MAPS_API_KEY ||
      process.env.VITE_GOOGLE_MAPS_API_KEY ||
      ''
    ).trim();

    if (!apiKey) {
      res.json({
        ok: false,
        status: 'MISSING_KEY',
        error:
          'No GOOGLE_MAPS_API_KEY or VITE_GOOGLE_MAPS_API_KEY is configured in environment variables.',
      });
      return;
    }

    try {
      const endpoint =
        `https://maps.googleapis.com/maps/api/elevation/json?locations=${encodeURIComponent(
          `${rawLat.toFixed(5)},${rawLng.toFixed(5)}`
        )}&key=${encodeURIComponent(apiKey)}&solution_id=gmp_mcp_codeassist_v1_aistudio`;

      const apiRes = await fetch(endpoint, {
        headers: {
          'X-Goog-Maps-Solution-ID': 'gmp_mcp_codeassist_v1_aistudio',
        },
      });

      const data = (await apiRes.json()) as {
        status?: string;
        error_message?: string;
        results?: Array<{elevation?: number; resolution?: number}>;
      };

      if (data.status === 'OK' && typeof data.results?.[0]?.elevation === 'number') {
        const elevationM = Number(data.results[0].elevation.toFixed(1));
        const resolutionM =
          typeof data.results[0].resolution === 'number'
            ? Number(data.results[0].resolution.toFixed(1))
            : undefined;
        if (elevationProxyCache.size >= MAX_ELEVATION_CACHE_ENTRIES) {
          for (const [k, v] of elevationProxyCache.entries()) {
            if (v.expiresAt <= now) elevationProxyCache.delete(k);
          }
          if (elevationProxyCache.size >= MAX_ELEVATION_CACHE_ENTRIES) {
            const oldestKey = elevationProxyCache.keys().next().value;
            if (oldestKey !== undefined) elevationProxyCache.delete(oldestKey);
          }
        }
        elevationProxyCache.set(cacheKey, {
          elevationM,
          resolutionM,
          expiresAt: now + 15 * 60 * 1000,
        });
        res.json({
          ok: true,
          status: 'OK',
          cached: false,
          elevationM,
          resolutionM,
        });
        return;
      }

      res.json({
        ok: false,
        status: data.status || 'REQUEST_DENIED',
        error:
          data.error_message ||
          'Google Elevation API denied or returned no elevation results. Check API enablement, billing, or key restrictions.',
      });
    } catch (err) {
      res.json({
        ok: false,
        status: 'NETWORK_ERROR',
        error: err instanceof Error ? err.message : 'Failed to reach Google Elevation API.',
      });
    }
  });

  // Hardened Device-to-Device Encrypted Transfer Relay (rate-limited, one-time auto-delete)
  const relayUploadHits = new Map<string, number[]>();
  const relayDownloadHits = new Map<string, number[]>();
  const relayPollHits = new Map<string, number[]>();
  const relayReceiptAcks = new Map<
    string,
    {acknowledgedAt: number; uploadTokenHash: string; expiresAt: number}
  >();
  const MAX_RECEIPT_ACKS = 500;
  const RECEIPT_TTL_MS = 15 * 60 * 1000;
  const recordRelayReceipt = (kind: 'relay' | 'pair', id: string, uploadTokenHash?: string) => {
    if (!uploadTokenHash) return;
    const now = Date.now();
    if (relayReceiptAcks.size >= MAX_RECEIPT_ACKS) {
      for (const [k, v] of relayReceiptAcks.entries()) {
        if (v.expiresAt <= now) relayReceiptAcks.delete(k);
      }
      if (relayReceiptAcks.size >= MAX_RECEIPT_ACKS) {
        const oldestKey = relayReceiptAcks.keys().next().value;
        if (oldestKey) relayReceiptAcks.delete(oldestKey);
      }
    }
    relayReceiptAcks.set(`${kind}:${id}`, {
      acknowledgedAt: now,
      uploadTokenHash,
      expiresAt: now + RECEIPT_TTL_MS,
    });
  };
  const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
  const isRateLimited = (
    bucket: Map<string, number[]>,
    ipKey: string,
    maxPerWindow: number,
    windowMs = RATE_LIMIT_WINDOW_MS
  ): boolean => {
    const now = Date.now();
    const recent = (bucket.get(ipKey) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= maxPerWindow) {
      bucket.set(ipKey, recent);
      return true;
    }
    recent.push(now);
    bucket.set(ipKey, recent);
    return false;
  };

  const pruneRateLimitBuckets = () => {
    const now = Date.now();
    for (const [k, v] of relayReceiptAcks.entries()) {
      if (v.expiresAt <= now) relayReceiptAcks.delete(k);
    }
    for (const bucket of [relayUploadHits, relayDownloadHits, relayPollHits]) {
      for (const [ip, hits] of bucket.entries()) {
        const fresh = hits.filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
        if (fresh.length === 0) {
          bucket.delete(ip);
        } else if (fresh.length !== hits.length) {
          bucket.set(ip, fresh);
        }
      }
    }
  };
  const ratePruneTimer = setInterval(pruneRateLimitBuckets, 10 * 60 * 1000);
  ratePruneTimer.unref?.();

  const assembleChunkedArchive = async (
    partDir: string,
    blobPath: string,
    totalChunks: number
  ): Promise<number> => {
    const tmpPath = `${blobPath}.tmp`;
    const outStream = fs.createWriteStream(tmpPath);
    let totalBytes = 0;

    const cleanupTmp = () => {
      outStream.destroy();
      try {
        fs.rmSync(tmpPath, {force: true});
      } catch {
        // Ignore cleanup failure
      }
    };

    try {
      for (let i = 0; i < totalChunks; i++) {
        const chunkPath = resolveInside(partDir, `chunk-${String(i).padStart(4, '0')}.part`);
        if (!chunkPath || !fs.existsSync(chunkPath)) {
          throw new Error(`Missing chunk ${i}.`);
        }
        const stat = await fs.promises.stat(chunkPath);
        totalBytes += stat.size;
        if (totalBytes > MAX_RELAY_TOTAL_BYTES) {
          throw new Error('Archive exceeds maximum allowed size.');
        }
        await new Promise<void>((resolve, reject) => {
          const rs = fs.createReadStream(chunkPath);
          const onError = (err: Error) => {
            rs.destroy();
            reject(err);
          };
          const onEnd = () => {
            outStream.removeListener('error', onError);
            resolve();
          };
          outStream.once('error', onError);
          rs.once('error', onError);
          rs.once('end', onEnd);
          rs.pipe(outStream, {end: false});
        });
      }
      await new Promise<void>((resolve, reject) => {
        outStream.once('error', reject);
        outStream.once('finish', resolve);
        outStream.end();
      });
      await fs.promises.rename(tmpPath, blobPath);
      return totalBytes;
    } catch (err) {
      cleanupTmp();
      throw err;
    }
  };

  const getHeaderString = (req: express.Request, name: string): string => {
    const raw = req.headers[name.toLowerCase()];
    return typeof raw === 'string' ? raw.trim() : '';
  };

  const recordFailedAuthAndCheckLockout = (
    id: string,
    metaPath: string,
    meta: RelayMeta
  ): boolean => {
    const nextCount = (meta.failedAttempts ?? 0) + 1;
    if (nextCount >= MAX_FAILED_AUTH_ATTEMPTS) {
      deleteRelaySlot(id);
      return true;
    }
    meta.failedAttempts = nextCount;
    try {
      fs.writeFileSync(metaPath, JSON.stringify(meta), 'utf8');
    } catch {
      // Ignore write errors
    }
    return false;
  };

  // Single-request upload (fast path for archives <= 60 MB; supports E2EE WPENC1 or legacy ZIP)
  app.post(
    '/api/sync-relay',
    express.raw({
      type: ['application/zip', 'application/octet-stream'],
      limit: MAX_RELAY_SINGLE_LIMIT,
    }),
    (req, res) => {
      const ipKey = req.ip || req.socket.remoteAddress || 'local';
      if (isRateLimited(relayUploadHits, ipKey, 30)) {
        res.status(429).json({
          error: 'Too many transfer uploads. Please wait a few minutes and try again.',
        });
        return;
      }

      const buf = Buffer.isBuffer(req.body) ? req.body : null;
      if (!buf || buf.length < 30 || !isValidRelayPayloadHeader(buf)) {
        res.status(400).json({error: 'Valid encrypted or ZIP trip archive binary is required.'});
        return;
      }

      const encrypted = isEncryptedEnvelope(buf);
      const rawPickupHash = getHeaderString(req, 'x-pickup-token-hash').toLowerCase();
      const rawUploadHash = getHeaderString(req, 'x-upload-token-hash').toLowerCase();
      const pickupTokenHash = rawPickupHash && SHA256_HEX_RE.test(rawPickupHash) ? rawPickupHash : undefined;
      const uploadTokenHash = rawUploadHash && SHA256_HEX_RE.test(rawUploadHash) ? rawUploadHash : undefined;

      pruneExpiredRelays();
      const code = generateRelayCode();
      if (!code) {
        res.status(503).json({error: 'Transfer relay busy. Please retry.'});
        return;
      }

      const blobPath = resolveInside(SYNC_RELAY_DIR, encrypted ? `${code}.enc` : `${code}.zip`);
      const metaPath = resolveInside(SYNC_RELAY_DIR, `${code}.json`);
      if (!blobPath || !metaPath) {
        res.status(500).json({error: 'Invalid transfer relay path.'});
        return;
      }

      const now = Date.now();
      const expiresAt = now + RELAY_TTL_MS;
      fs.writeFileSync(blobPath, buf);
      const meta: RelayMeta = {
        code,
        kind: 'send',
        createdAt: now,
        expiresAt,
        bytes: buf.length,
        status: 'ready',
        encrypted,
        uploadTokenHash,
        pickupTokenHash,
        failedAttempts: 0,
      };
      fs.writeFileSync(metaPath, JSON.stringify(meta), 'utf8');

      res.setHeader('Cache-Control', 'no-store');
      res.status(201).json({
        code,
        expiresAt,
        bytes: buf.length,
        encrypted,
      });
    }
  );

  // Chunked upload endpoints (supports large video archives up to 250 MB)
  app.post('/api/sync-relay/init', (req, res) => {
    const ipKey = req.ip || req.socket.remoteAddress || 'local';
    if (isRateLimited(relayUploadHits, ipKey, 30)) {
      res.status(429).json({
        error: 'Too many transfer sessions. Please wait a few minutes and try again.',
      });
      return;
    }

    const body = req.body as {
      totalBytes?: number;
      totalChunks?: number;
      encrypted?: boolean;
      uploadTokenHash?: string;
      pickupTokenHash?: string;
    };
    const totalBytes = Number(body?.totalBytes);
    const totalChunks = Number(body?.totalChunks);
    const encrypted = Boolean(body?.encrypted);
    const rawUploadHash = typeof body?.uploadTokenHash === 'string' ? body.uploadTokenHash.trim().toLowerCase() : '';
    const rawPickupHash = typeof body?.pickupTokenHash === 'string' ? body.pickupTokenHash.trim().toLowerCase() : '';

    if (
      !Number.isFinite(totalBytes) ||
      totalBytes < 30 ||
      totalBytes > MAX_RELAY_TOTAL_BYTES
    ) {
      res.status(400).json({
        error: `Archive size must be between 30 bytes and ${Math.round(
          MAX_RELAY_TOTAL_BYTES / (1024 * 1024)
        )} MB.`,
      });
      return;
    }
    if (!Number.isInteger(totalChunks) || totalChunks < 1 || totalChunks > 128) {
      res.status(400).json({error: 'Invalid chunk count.'});
      return;
    }

    const uploadTokenHash = rawUploadHash && SHA256_HEX_RE.test(rawUploadHash) ? rawUploadHash : undefined;
    const pickupTokenHash = rawPickupHash && SHA256_HEX_RE.test(rawPickupHash) ? rawPickupHash : undefined;

    pruneExpiredRelays();
    const code = generateRelayCode();
    if (!code) {
      res.status(503).json({error: 'Transfer relay busy. Please retry.'});
      return;
    }

    const metaPath = resolveInside(SYNC_RELAY_DIR, `${code}.json`);
    const partDir = resolveInside(SYNC_RELAY_DIR, `${code}.parts`);
    if (!metaPath || !partDir) {
      res.status(500).json({error: 'Invalid transfer relay path.'});
      return;
    }

    fs.mkdirSync(partDir, {recursive: true});
    const now = Date.now();
    const expiresAt = now + RELAY_TTL_MS;
    const meta: RelayMeta = {
      code,
      kind: 'send',
      createdAt: now,
      expiresAt,
      bytes: 0,
      status: 'uploading',
      encrypted,
      uploadTokenHash,
      pickupTokenHash,
      failedAttempts: 0,
      totalChunks,
      expectedBytes: totalBytes,
      receivedChunks: [],
    };
    fs.writeFileSync(metaPath, JSON.stringify(meta), 'utf8');

    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json({code, expiresAt});
  });

  app.post(
    '/api/sync-relay/:code/chunk',
    express.raw({type: ['application/octet-stream'], limit: '8mb'}),
    (req, res) => {
      const code = String(req.params.code ?? '').trim();
      const index = Number(req.query.index);
      if (!RELAY_CODE_RE.test(code)) {
        res.status(400).json({error: 'Invalid transfer code.'});
        return;
      }

      const metaPath = resolveInside(SYNC_RELAY_DIR, `${code}.json`);
      const partDir = resolveInside(SYNC_RELAY_DIR, `${code}.parts`);
      if (!metaPath || !partDir || !fs.existsSync(metaPath)) {
        res.status(404).json({error: 'Upload session not found or expired.'});
        return;
      }

      const meta = readRelayMeta(metaPath);
      if (!meta || meta.kind === 'pair') {
        res.status(404).json({error: 'Upload session metadata is missing or corrupted.'});
        return;
      }
      if (!verifyRelayToken(meta.uploadTokenHash, getHeaderString(req, 'x-upload-token'))) {
        const locked = recordFailedAuthAndCheckLockout(code, metaPath, meta);
        res.status(locked ? 410 : 403).json({
          error: locked
            ? 'Upload cancelled after repeated invalid security tokens.'
            : 'Invalid upload security token.',
        });
        return;
      }
      if (meta.status !== 'uploading' || !meta.totalChunks) {
        res.status(409).json({error: 'Upload session is already finalized.'});
        return;
      }
      if (!Number.isInteger(index) || index < 0 || index >= meta.totalChunks) {
        res.status(400).json({error: 'Invalid chunk index.'});
        return;
      }

      const buf = Buffer.isBuffer(req.body) ? req.body : null;
      if (!buf || buf.length === 0 || buf.length > MAX_RELAY_CHUNK_BYTES) {
        res.status(400).json({error: 'Invalid chunk payload.'});
        return;
      }
      if (index === 0) {
        const valid = meta.encrypted ? isEncryptedEnvelope(buf) : isValidRelayPayloadHeader(buf);
        if (!valid) {
          res.status(400).json({error: 'Uploaded data is not a valid archive.'});
          return;
        }
      }

      const chunkPath = resolveInside(partDir, `chunk-${String(index).padStart(4, '0')}.part`);
      if (!chunkPath) {
        res.status(500).json({error: 'Invalid chunk path.'});
        return;
      }

      fs.writeFileSync(chunkPath, buf);
      const receivedChunks = listReceivedChunkIndices(partDir);
      meta.receivedChunks = receivedChunks;
      fs.writeFileSync(metaPath, JSON.stringify(meta), 'utf8');

      res.json({
        ok: true,
        receivedCount: receivedChunks.length,
        totalChunks: meta.totalChunks,
      });
    }
  );

  app.post('/api/sync-relay/:code/complete', async (req, res) => {
    const code = String(req.params.code ?? '').trim();
    if (!RELAY_CODE_RE.test(code)) {
      res.status(400).json({error: 'Invalid transfer code.'});
      return;
    }

    const metaPath = resolveInside(SYNC_RELAY_DIR, `${code}.json`);
    const partDir = resolveInside(SYNC_RELAY_DIR, `${code}.parts`);
    if (!metaPath || !partDir || !fs.existsSync(metaPath)) {
      res.status(404).json({error: 'Upload session not found or expired.'});
      return;
    }

    const meta = readRelayMeta(metaPath);
    if (!meta || meta.kind === 'pair') {
      res.status(404).json({error: 'Upload session metadata is missing or corrupted.'});
      return;
    }
    if (!verifyRelayToken(meta.uploadTokenHash, getHeaderString(req, 'x-upload-token'))) {
      const locked = recordFailedAuthAndCheckLockout(code, metaPath, meta);
      res.status(locked ? 410 : 403).json({
        error: locked
          ? 'Upload cancelled after repeated invalid security tokens.'
          : 'Invalid upload security token.',
      });
      return;
    }
    const blobPath = getRelayBlobPath(code, meta);
    if (!blobPath) {
      res.status(500).json({error: 'Invalid relay path.'});
      return;
    }

    const totalChunks = meta.totalChunks ?? 0;
    const received = new Set(listReceivedChunkIndices(partDir));
    if (meta.status !== 'uploading' || totalChunks < 1 || received.size !== totalChunks) {
      res.status(400).json({error: 'Upload is missing one or more chunks.'});
      return;
    }

    let totalBytes = 0;
    try {
      totalBytes = await assembleChunkedArchive(partDir, blobPath, totalChunks);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed assembling archive.',
      });
      return;
    }
    await fs.promises.rm(partDir, {recursive: true, force: true}).catch(() => {});

    const now = Date.now();
    const updated: RelayMeta = {
      code,
      kind: 'send',
      createdAt: meta.createdAt,
      expiresAt: now + RELAY_TTL_MS,
      bytes: totalBytes,
      status: 'ready',
      encrypted: meta.encrypted,
      uploadTokenHash: meta.uploadTokenHash,
      pickupTokenHash: meta.pickupTokenHash,
      failedAttempts: 0,
    };
    fs.writeFileSync(metaPath, JSON.stringify(updated), 'utf8');

    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json({
      code,
      expiresAt: updated.expiresAt,
      bytes: totalBytes,
      encrypted: Boolean(meta.encrypted),
    });
  });

  const serveRelayBlob = (
    req: express.Request,
    res: express.Response,
    slotId: string,
    blobPath: string,
    meta: RelayMeta,
    downloadFilename: string,
    isEncrypted: boolean
  ): void => {
    let fileSize = 0;
    try {
      fileSize = fs.statSync(blobPath).size;
    } catch {
      res.status(404).json({error: 'Transfer payload missing or already deleted.'});
      return;
    }
    if (fileSize <= 0) {
      res.status(404).json({error: 'Transfer payload is empty.'});
      return;
    }

    const rawOffset = req.query.offset;
    const rawLength = req.query.length;
    const isRanged = rawOffset !== undefined || rawLength !== undefined;

    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', isEncrypted ? 'application/octet-stream' : 'application/zip');
    res.setHeader('X-WP-Encrypted', isEncrypted ? '1' : '0');
    res.setHeader('X-WP-Bytes', String(fileSize));
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${downloadFilename}"`
    );

    if (isRanged) {
      const offset = Number(rawOffset ?? 0);
      const maxLen = MAX_RELAY_CHUNK_BYTES;
      const requestedLen = rawLength !== undefined ? Number(rawLength) : maxLen;
      if (
        !Number.isInteger(offset) ||
        offset < 0 ||
        offset >= fileSize ||
        !Number.isInteger(requestedLen) ||
        requestedLen <= 0 ||
        requestedLen > maxLen
      ) {
        res.status(400).json({error: 'Invalid download slice range.'});
        return;
      }
      const end = Math.min(fileSize - 1, offset + requestedLen - 1);
      const sliceLen = end - offset + 1;
      res.setHeader('Content-Length', String(sliceLen));
      res.setHeader('X-WP-Slice-Start', String(offset));
      res.setHeader('X-WP-Slice-End', String(end));

      const stream = fs.createReadStream(blobPath, {start: offset, end});
      stream.once('error', (err) => {
        console.error(`Relay slice stream error (${slotId}):`, err);
        if (!res.headersSent) {
          res.status(500).json({error: 'Failed reading transfer slice from relay.'});
        } else {
          res.destroy(err);
        }
      });
      stream.pipe(res);
      return;
    }

    res.setHeader('Content-Length', String(fileSize));
    let streamFailed = false;
    const stream = fs.createReadStream(blobPath);
    stream.once('error', (err) => {
      streamFailed = true;
      console.error(`Relay download stream error (${slotId}):`, err);
      if (!res.headersSent) {
        res.status(500).json({error: 'Failed reading encrypted transfer from relay.'});
      } else {
        res.destroy(err);
      }
    });
    res.once('finish', () => {
      if (!streamFailed && res.statusCode === 200 && !req.aborted) {
        recordRelayReceipt(meta.kind === 'pair' ? 'pair' : 'relay', slotId, meta.uploadTokenHash);
        deleteRelaySlot(slotId);
      }
    });
    req.once('close', () => {
      if (!res.writableFinished) {
        stream.destroy();
      }
    });
    stream.pipe(res);
  };

  app.get('/api/sync-relay/:code', (req, res) => {
    const ipKey = req.ip || req.socket.remoteAddress || 'local';
    if (isRateLimited(relayDownloadHits, ipKey, 80)) {
      res.status(429).json({
        error: 'Too many transfer download attempts. Please wait a few minutes and try again.',
      });
      return;
    }

    const code = String(req.params.code ?? '').trim();
    if (!RELAY_CODE_RE.test(code)) {
      res.status(400).json({error: 'Transfer code must be 6 digits.'});
      return;
    }

    pruneExpiredRelays();

    const metaPath = resolveInside(SYNC_RELAY_DIR, `${code}.json`);
    if (!metaPath || !fs.existsSync(metaPath)) {
      res.status(404).json({
        error: 'Transfer code not found, already picked up, or expired. Generate a new code on the sending device.',
      });
      return;
    }

    const meta = readRelayMeta(metaPath);
    if (!meta || meta.kind === 'pair') {
      res.status(404).json({
        error: 'Transfer code not found or expired.',
      });
      return;
    }
    if (!verifyRelayToken(meta.pickupTokenHash, getHeaderString(req, 'x-pickup-token'))) {
      const locked = recordFailedAuthAndCheckLockout(code, metaPath, meta);
      res.status(locked ? 410 : 403).json({
        error: locked
          ? 'Transfer deleted after too many incorrect security keys. Start a new sync.'
          : 'Incorrect security key for this transfer.',
      });
      return;
    }
    if (meta.status === 'uploading') {
      res.status(409).json({
        error: 'Upload is still in progress on the sending device. Try again in a moment.',
      });
      return;
    }

    const blobPath = getRelayBlobPath(code, meta);
    if (!blobPath || !fs.existsSync(blobPath)) {
      deleteRelaySlot(code);
      res.status(404).json({error: 'Transfer payload missing or already deleted.'});
      return;
    }

    serveRelayBlob(
      req,
      res,
      code,
      blobPath,
      meta,
      `weekend-pulse-sync-${code}.${meta.encrypted ? 'wpenc' : 'zip'}`,
      Boolean(meta.encrypted)
    );
  });

  app.post('/api/sync-relay/:code/ack', (req, res) => {
    const code = String(req.params.code ?? '').trim();
    if (!RELAY_CODE_RE.test(code)) {
      res.status(400).json({error: 'Transfer code must be 6 digits.'});
      return;
    }
    const metaPath = resolveInside(SYNC_RELAY_DIR, `${code}.json`);
    if (!metaPath || !fs.existsSync(metaPath)) {
      res.json({ok: true});
      return;
    }
    const meta = readRelayMeta(metaPath);
    if (!meta || meta.kind === 'pair') {
      res.status(404).json({error: 'Transfer not found.'});
      return;
    }
    if (meta.pickupTokenHash && !verifyRelayToken(meta.pickupTokenHash, getHeaderString(req, 'x-pickup-token'))) {
      res.status(403).json({error: 'Invalid pickup security token.'});
      return;
    }
    recordRelayReceipt('relay', code, meta.uploadTokenHash);
    deleteRelaySlot(code);
    res.json({ok: true});
  });

  app.get('/api/sync-relay/:code/receipt', (req, res) => {
    const ipKey = req.ip || req.socket.remoteAddress || 'local';
    if (isRateLimited(relayPollHits, ipKey, 180)) {
      res.status(429).json({error: 'Too many status requests.'});
      return;
    }
    const code = String(req.params.code ?? '').trim();
    if (!RELAY_CODE_RE.test(code)) {
      res.status(400).json({error: 'Transfer code must be 6 digits.'});
      return;
    }
    const token = getHeaderString(req, 'x-upload-token');
    const receipt = relayReceiptAcks.get(`relay:${code}`);
    if (receipt && receipt.expiresAt > Date.now()) {
      if (!verifyRelayToken(receipt.uploadTokenHash, token)) {
        res.status(403).json({error: 'Invalid upload security token.'});
        return;
      }
      res.setHeader('Cache-Control', 'no-store');
      res.json({received: true, acknowledgedAt: receipt.acknowledgedAt});
      return;
    }
    const metaPath = resolveInside(SYNC_RELAY_DIR, `${code}.json`);
    if (!metaPath || !fs.existsSync(metaPath)) {
      res.status(404).json({received: false, expired: true, error: 'Transfer expired or not found.'});
      return;
    }
    const meta = readRelayMeta(metaPath);
    if (!meta || meta.kind === 'pair') {
      res.status(404).json({received: false, expired: true, error: 'Transfer not found.'});
      return;
    }
    if (!verifyRelayToken(meta.uploadTokenHash, token)) {
      res.status(403).json({error: 'Invalid upload security token.'});
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({received: false, acknowledgedAt: null});
  });

  app.delete('/api/sync-relay/:code', (req, res) => {
    const code = String(req.params.code ?? '').trim();
    if (!RELAY_CODE_RE.test(code)) {
      res.status(400).json({error: 'Invalid transfer code.'});
      return;
    }
    const metaPath = resolveInside(SYNC_RELAY_DIR, `${code}.json`);
    if (!metaPath || !fs.existsSync(metaPath)) {
      res.json({ok: true});
      return;
    }
    const meta = readRelayMeta(metaPath);
    if (!meta || meta.kind === 'pair') {
      res.status(404).json({error: 'Transfer not found.'});
      return;
    }
    if (!meta.uploadTokenHash) {
      res.status(403).json({error: 'Transfer cannot be revoked without an upload token.'});
      return;
    }
    if (!verifyRelayToken(meta.uploadTokenHash, getHeaderString(req, 'x-upload-token'))) {
      res.status(403).json({error: 'Invalid upload security token.'});
      return;
    }
    deleteRelaySlot(code);
    res.json({ok: true});
  });

  // === Receiver-Shows-QR Bidirectional Pairing (E2EE one-time relay for all 4 directions) ===
  app.post('/api/sync-pair', (req, res) => {
    const ipKey = req.ip || req.socket.remoteAddress || 'local';
    if (isRateLimited(relayUploadHits, ipKey, 30)) {
      res.status(429).json({
        error: 'Too many pairing sessions. Please wait a few minutes and try again.',
      });
      return;
    }

    const body = req.body as {uploadTokenHash?: string; pickupTokenHash?: string};
    const uploadTokenHash =
      typeof body?.uploadTokenHash === 'string' ? body.uploadTokenHash.trim().toLowerCase() : '';
    const pickupTokenHash =
      typeof body?.pickupTokenHash === 'string' ? body.pickupTokenHash.trim().toLowerCase() : '';
    if (!SHA256_HEX_RE.test(uploadTokenHash) || !SHA256_HEX_RE.test(pickupTokenHash)) {
      res.status(400).json({error: 'Valid SHA-256 pairing token hashes are required.'});
      return;
    }

    pruneExpiredRelays();
    const pairId = generatePairId();
    if (!pairId) {
      res.status(503).json({error: 'Pairing relay busy. Please retry.'});
      return;
    }
    const metaPath = resolveInside(SYNC_RELAY_DIR, `${pairId}.json`);
    if (!metaPath) {
      res.status(500).json({error: 'Invalid pairing path.'});
      return;
    }

    const now = Date.now();
    const expiresAt = now + PAIR_TTL_MS;
    const meta: RelayMeta = {
      code: pairId,
      kind: 'pair',
      createdAt: now,
      expiresAt,
      bytes: 0,
      status: 'waiting',
      encrypted: true,
      uploadTokenHash,
      pickupTokenHash,
      failedAttempts: 0,
    };
    fs.writeFileSync(metaPath, JSON.stringify(meta), 'utf8');

    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json({pairId, expiresAt});
  });

  app.get('/api/sync-pair/:pairId/info', (req, res) => {
    const ipKey = req.ip || req.socket.remoteAddress || 'local';
    if (isRateLimited(relayPollHits, ipKey, 180)) {
      res.status(429).json({error: 'Too many requests.'});
      return;
    }

    const pairId = String(req.params.pairId ?? '').trim().toLowerCase();
    if (!PAIR_ID_RE.test(pairId)) {
      res.status(400).json({error: 'Invalid pairing ID.'});
      return;
    }

    pruneExpiredRelays();
    const metaPath = resolveInside(SYNC_RELAY_DIR, `${pairId}.json`);
    if (!metaPath || !fs.existsSync(metaPath)) {
      res.status(404).json({error: 'Pairing session expired or cancelled. Show a fresh QR code on the receiving device.'});
      return;
    }
    const meta = readRelayMeta(metaPath);
    if (!meta || meta.kind !== 'pair') {
      res.status(404).json({error: 'Pairing session not found.'});
      return;
    }
    if (!verifyRelayToken(meta.uploadTokenHash, getHeaderString(req, 'x-upload-token'))) {
      const locked = recordFailedAuthAndCheckLockout(pairId, metaPath, meta);
      res.status(locked ? 410 : 403).json({
        error: locked ? 'Pairing cancelled after repeated invalid tokens.' : 'Invalid pairing upload token.',
      });
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({status: meta.status, expiresAt: meta.expiresAt});
  });

  app.post(
    '/api/sync-pair/:pairId/upload',
    express.raw({
      type: ['application/octet-stream'],
      limit: MAX_RELAY_SINGLE_LIMIT,
    }),
    (req, res) => {
      const ipKey = req.ip || req.socket.remoteAddress || 'local';
      if (isRateLimited(relayUploadHits, ipKey, 30)) {
        res.status(429).json({error: 'Too many transfer uploads. Please wait and retry.'});
        return;
      }

      const pairId = String(req.params.pairId ?? '').trim().toLowerCase();
      if (!PAIR_ID_RE.test(pairId)) {
        res.status(400).json({error: 'Invalid pairing ID.'});
        return;
      }

      pruneExpiredRelays();
      const metaPath = resolveInside(SYNC_RELAY_DIR, `${pairId}.json`);
      const blobPath = resolveInside(SYNC_RELAY_DIR, `${pairId}.enc`);
      if (!metaPath || !blobPath || !fs.existsSync(metaPath)) {
        res.status(404).json({error: 'Pairing session expired or cancelled.'});
        return;
      }
      const meta = readRelayMeta(metaPath);
      if (!meta || meta.kind !== 'pair') {
        res.status(404).json({error: 'Pairing session not found.'});
        return;
      }
      if (!verifyRelayToken(meta.uploadTokenHash, getHeaderString(req, 'x-upload-token'))) {
        const locked = recordFailedAuthAndCheckLockout(pairId, metaPath, meta);
        res.status(locked ? 410 : 403).json({
          error: locked ? 'Pairing cancelled after repeated invalid tokens.' : 'Invalid pairing upload token.',
        });
        return;
      }
      if (meta.status !== 'waiting') {
        res.status(409).json({error: 'This pairing session already received a transfer.'});
        return;
      }

      const buf = Buffer.isBuffer(req.body) ? req.body : null;
      if (!buf || !isEncryptedEnvelope(buf)) {
        res.status(400).json({error: 'Encrypted WPENC1 payload is required.'});
        return;
      }

      fs.writeFileSync(blobPath, buf);
      meta.status = 'ready';
      meta.bytes = buf.length;
      meta.encrypted = true;
      meta.expiresAt = Date.now() + PAIR_TTL_MS;
      fs.writeFileSync(metaPath, JSON.stringify(meta), 'utf8');

      res.setHeader('Cache-Control', 'no-store');
      res.status(201).json({ok: true, bytes: buf.length, expiresAt: meta.expiresAt});
    }
  );

  app.post('/api/sync-pair/:pairId/init', (req, res) => {
    const ipKey = req.ip || req.socket.remoteAddress || 'local';
    if (isRateLimited(relayUploadHits, ipKey, 30)) {
      res.status(429).json({error: 'Too many transfer uploads. Please wait and retry.'});
      return;
    }

    const pairId = String(req.params.pairId ?? '').trim().toLowerCase();
    if (!PAIR_ID_RE.test(pairId)) {
      res.status(400).json({error: 'Invalid pairing ID.'});
      return;
    }

    const metaPath = resolveInside(SYNC_RELAY_DIR, `${pairId}.json`);
    const partDir = resolveInside(SYNC_RELAY_DIR, `${pairId}.parts`);
    if (!metaPath || !partDir || !fs.existsSync(metaPath)) {
      res.status(404).json({error: 'Pairing session expired or cancelled.'});
      return;
    }
    const meta = readRelayMeta(metaPath);
    if (!meta || meta.kind !== 'pair') {
      res.status(404).json({error: 'Pairing session not found.'});
      return;
    }
    if (!verifyRelayToken(meta.uploadTokenHash, getHeaderString(req, 'x-upload-token'))) {
      const locked = recordFailedAuthAndCheckLockout(pairId, metaPath, meta);
      res.status(locked ? 410 : 403).json({
        error: locked ? 'Pairing cancelled after repeated invalid tokens.' : 'Invalid pairing upload token.',
      });
      return;
    }
    if (meta.status !== 'waiting') {
      res.status(409).json({error: 'Pairing session is already uploading or ready.'});
      return;
    }

    const body = req.body as {totalBytes?: number; totalChunks?: number};
    const totalBytes = Number(body?.totalBytes);
    const totalChunks = Number(body?.totalChunks);
    if (!Number.isFinite(totalBytes) || totalBytes < 34 || totalBytes > MAX_RELAY_TOTAL_BYTES) {
      res.status(400).json({error: 'Archive size exceeds allowed limits.'});
      return;
    }
    if (!Number.isInteger(totalChunks) || totalChunks < 1 || totalChunks > 128) {
      res.status(400).json({error: 'Invalid chunk count.'});
      return;
    }

    fs.mkdirSync(partDir, {recursive: true});
    meta.status = 'uploading';
    meta.expectedBytes = totalBytes;
    meta.totalChunks = totalChunks;
    meta.receivedChunks = [];
    meta.encrypted = true;
    meta.expiresAt = Date.now() + PAIR_TTL_MS;
    fs.writeFileSync(metaPath, JSON.stringify(meta), 'utf8');

    res.setHeader('Cache-Control', 'no-store');
    res.json({ok: true, pairId, expiresAt: meta.expiresAt});
  });

  app.post(
    '/api/sync-pair/:pairId/chunk',
    express.raw({type: ['application/octet-stream'], limit: '8mb'}),
    (req, res) => {
      const pairId = String(req.params.pairId ?? '').trim().toLowerCase();
      const index = Number(req.query.index);
      if (!PAIR_ID_RE.test(pairId)) {
        res.status(400).json({error: 'Invalid pairing ID.'});
        return;
      }

      const metaPath = resolveInside(SYNC_RELAY_DIR, `${pairId}.json`);
      const partDir = resolveInside(SYNC_RELAY_DIR, `${pairId}.parts`);
      if (!metaPath || !partDir || !fs.existsSync(metaPath)) {
        res.status(404).json({error: 'Pairing session expired or cancelled.'});
        return;
      }
      const meta = readRelayMeta(metaPath);
      if (!meta || meta.kind !== 'pair') {
        res.status(404).json({error: 'Pairing session not found.'});
        return;
      }
      if (!verifyRelayToken(meta.uploadTokenHash, getHeaderString(req, 'x-upload-token'))) {
        const locked = recordFailedAuthAndCheckLockout(pairId, metaPath, meta);
        res.status(locked ? 410 : 403).json({
          error: locked ? 'Pairing cancelled after repeated invalid tokens.' : 'Invalid pairing upload token.',
        });
        return;
      }
      if (meta.status !== 'uploading' || !meta.totalChunks) {
        res.status(409).json({error: 'Pairing session is not accepting chunks.'});
        return;
      }
      if (!Number.isInteger(index) || index < 0 || index >= meta.totalChunks) {
        res.status(400).json({error: 'Invalid chunk index.'});
        return;
      }
      const buf = Buffer.isBuffer(req.body) ? req.body : null;
      if (!buf || buf.length === 0 || buf.length > MAX_RELAY_CHUNK_BYTES) {
        res.status(400).json({error: 'Invalid chunk payload.'});
        return;
      }
      if (index === 0 && !isEncryptedEnvelope(buf)) {
        res.status(400).json({error: 'Encrypted WPENC1 payload is required.'});
        return;
      }

      const chunkPath = resolveInside(partDir, `chunk-${String(index).padStart(4, '0')}.part`);
      if (!chunkPath) {
        res.status(500).json({error: 'Invalid chunk path.'});
        return;
      }
      fs.writeFileSync(chunkPath, buf);
      const receivedChunks = listReceivedChunkIndices(partDir);
      meta.receivedChunks = receivedChunks;
      fs.writeFileSync(metaPath, JSON.stringify(meta), 'utf8');

      res.json({ok: true, receivedCount: receivedChunks.length, totalChunks: meta.totalChunks});
    }
  );

  app.post('/api/sync-pair/:pairId/complete', async (req, res) => {
    const pairId = String(req.params.pairId ?? '').trim().toLowerCase();
    if (!PAIR_ID_RE.test(pairId)) {
      res.status(400).json({error: 'Invalid pairing ID.'});
      return;
    }

    const metaPath = resolveInside(SYNC_RELAY_DIR, `${pairId}.json`);
    const partDir = resolveInside(SYNC_RELAY_DIR, `${pairId}.parts`);
    const blobPath = resolveInside(SYNC_RELAY_DIR, `${pairId}.enc`);
    if (!metaPath || !partDir || !blobPath || !fs.existsSync(metaPath)) {
      res.status(404).json({error: 'Pairing session expired or cancelled.'});
      return;
    }
    const meta = readRelayMeta(metaPath);
    if (!meta || meta.kind !== 'pair') {
      res.status(404).json({error: 'Pairing session not found.'});
      return;
    }
    if (!verifyRelayToken(meta.uploadTokenHash, getHeaderString(req, 'x-upload-token'))) {
      const locked = recordFailedAuthAndCheckLockout(pairId, metaPath, meta);
      res.status(locked ? 410 : 403).json({
        error: locked ? 'Pairing cancelled after repeated invalid tokens.' : 'Invalid pairing upload token.',
      });
      return;
    }
    const totalChunks = meta.totalChunks ?? 0;
    const received = new Set(listReceivedChunkIndices(partDir));
    if (meta.status !== 'uploading' || totalChunks < 1 || received.size !== totalChunks) {
      res.status(400).json({error: 'Upload is missing one or more chunks.'});
      return;
    }

    let totalBytes = 0;
    try {
      totalBytes = await assembleChunkedArchive(partDir, blobPath, totalChunks);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed assembling encrypted archive.',
      });
      return;
    }
    await fs.promises.rm(partDir, {recursive: true, force: true}).catch(() => {});

    meta.status = 'ready';
    meta.bytes = totalBytes;
    meta.expiresAt = Date.now() + PAIR_TTL_MS;
    fs.writeFileSync(metaPath, JSON.stringify(meta), 'utf8');

    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json({ok: true, bytes: totalBytes, expiresAt: meta.expiresAt});
  });

  app.get('/api/sync-pair/:pairId/status', (req, res) => {
    const ipKey = req.ip || req.socket.remoteAddress || 'local';
    if (isRateLimited(relayPollHits, ipKey, 180)) {
      res.status(429).json({error: 'Too many status requests.'});
      return;
    }

    const pairId = String(req.params.pairId ?? '').trim().toLowerCase();
    if (!PAIR_ID_RE.test(pairId)) {
      res.status(400).json({error: 'Invalid pairing ID.'});
      return;
    }

    pruneExpiredRelays();
    const metaPath = resolveInside(SYNC_RELAY_DIR, `${pairId}.json`);
    if (!metaPath || !fs.existsSync(metaPath)) {
      res.status(404).json({error: 'Pairing session expired or deleted.'});
      return;
    }
    const meta = readRelayMeta(metaPath);
    if (!meta || meta.kind !== 'pair') {
      res.status(404).json({error: 'Pairing session not found.'});
      return;
    }
    if (!verifyRelayToken(meta.pickupTokenHash, getHeaderString(req, 'x-pickup-token'))) {
      const locked = recordFailedAuthAndCheckLockout(pairId, metaPath, meta);
      res.status(locked ? 410 : 403).json({
        error: locked ? 'Pairing deleted after invalid token attempts.' : 'Invalid receiver token.',
      });
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      status: meta.status,
      bytes: meta.bytes,
      expectedBytes: meta.expectedBytes ?? 0,
      receivedCount: meta.receivedChunks?.length ?? 0,
      totalChunks: meta.totalChunks ?? 0,
      expiresAt: meta.expiresAt,
    });
  });

  app.get('/api/sync-pair/:pairId/download', (req, res) => {
    const ipKey = req.ip || req.socket.remoteAddress || 'local';
    if (isRateLimited(relayDownloadHits, ipKey, 80)) {
      res.status(429).json({error: 'Too many download attempts.'});
      return;
    }

    const pairId = String(req.params.pairId ?? '').trim().toLowerCase();
    if (!PAIR_ID_RE.test(pairId)) {
      res.status(400).json({error: 'Invalid pairing ID.'});
      return;
    }

    pruneExpiredRelays();
    const metaPath = resolveInside(SYNC_RELAY_DIR, `${pairId}.json`);
    const blobPath = resolveInside(SYNC_RELAY_DIR, `${pairId}.enc`);
    if (!metaPath || !blobPath || !fs.existsSync(metaPath)) {
      res.status(404).json({error: 'Pairing transfer not found or already picked up.'});
      return;
    }
    const meta = readRelayMeta(metaPath);
    if (!meta || meta.kind !== 'pair') {
      res.status(404).json({error: 'Pairing session not found.'});
      return;
    }
    if (!verifyRelayToken(meta.pickupTokenHash, getHeaderString(req, 'x-pickup-token'))) {
      const locked = recordFailedAuthAndCheckLockout(pairId, metaPath, meta);
      res.status(locked ? 410 : 403).json({
        error: locked ? 'Pairing deleted after invalid token attempts.' : 'Invalid receiver token.',
      });
      return;
    }
    if (meta.status !== 'ready' || !fs.existsSync(blobPath)) {
      res.status(409).json({error: 'Transfer is not ready yet.'});
      return;
    }

    serveRelayBlob(
      req,
      res,
      pairId,
      blobPath,
      meta,
      `weekend-pulse-pair-${pairId}.wpenc`,
      true
    );
  });

  app.post('/api/sync-pair/:pairId/ack', (req, res) => {
    const pairId = String(req.params.pairId ?? '').trim().toLowerCase();
    if (!PAIR_ID_RE.test(pairId)) {
      res.status(400).json({error: 'Invalid pairing ID.'});
      return;
    }
    const metaPath = resolveInside(SYNC_RELAY_DIR, `${pairId}.json`);
    if (!metaPath || !fs.existsSync(metaPath)) {
      res.json({ok: true});
      return;
    }
    const meta = readRelayMeta(metaPath);
    if (!meta || meta.kind !== 'pair') {
      res.status(404).json({error: 'Pairing session not found.'});
      return;
    }
    if (!verifyRelayToken(meta.pickupTokenHash, getHeaderString(req, 'x-pickup-token'))) {
      res.status(403).json({error: 'Invalid receiver token.'});
      return;
    }
    recordRelayReceipt('pair', pairId, meta.uploadTokenHash);
    deleteRelaySlot(pairId);
    res.json({ok: true});
  });

  app.get('/api/sync-pair/:pairId/receipt', (req, res) => {
    const ipKey = req.ip || req.socket.remoteAddress || 'local';
    if (isRateLimited(relayPollHits, ipKey, 180)) {
      res.status(429).json({error: 'Too many status requests.'});
      return;
    }
    const pairId = String(req.params.pairId ?? '').trim().toLowerCase();
    if (!PAIR_ID_RE.test(pairId)) {
      res.status(400).json({error: 'Invalid pairing ID.'});
      return;
    }
    const token = getHeaderString(req, 'x-upload-token');
    const receipt = relayReceiptAcks.get(`pair:${pairId}`);
    if (receipt && receipt.expiresAt > Date.now()) {
      if (!verifyRelayToken(receipt.uploadTokenHash, token)) {
        res.status(403).json({error: 'Invalid upload security token.'});
        return;
      }
      res.setHeader('Cache-Control', 'no-store');
      res.json({received: true, acknowledgedAt: receipt.acknowledgedAt});
      return;
    }
    const metaPath = resolveInside(SYNC_RELAY_DIR, `${pairId}.json`);
    if (!metaPath || !fs.existsSync(metaPath)) {
      res.status(404).json({received: false, expired: true, error: 'Pairing session expired or not found.'});
      return;
    }
    const meta = readRelayMeta(metaPath);
    if (!meta || meta.kind !== 'pair') {
      res.status(404).json({received: false, expired: true, error: 'Pairing session not found.'});
      return;
    }
    if (!verifyRelayToken(meta.uploadTokenHash, token)) {
      res.status(403).json({error: 'Invalid upload security token.'});
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({received: false, acknowledgedAt: null});
  });

  app.delete('/api/sync-pair/:pairId', (req, res) => {
    const pairId = String(req.params.pairId ?? '').trim().toLowerCase();
    if (!PAIR_ID_RE.test(pairId)) {
      res.status(400).json({error: 'Invalid pairing ID.'});
      return;
    }
    const metaPath = resolveInside(SYNC_RELAY_DIR, `${pairId}.json`);
    if (!metaPath || !fs.existsSync(metaPath)) {
      res.json({ok: true});
      return;
    }
    const meta = readRelayMeta(metaPath);
    if (!meta || meta.kind !== 'pair') {
      res.status(404).json({error: 'Pairing session not found.'});
      return;
    }
    if (!verifyRelayToken(meta.pickupTokenHash, getHeaderString(req, 'x-pickup-token'))) {
      res.status(403).json({error: 'Invalid receiver token.'});
      return;
    }
    deleteRelaySlot(pairId);
    res.json({ok: true});
  });

  // === BayPeloton / Weekend Pulse Crew Federation (Read-Only + Safe Outbound Proxy) ===
  function isPrivateOrReservedIp(ip: string): boolean {
    if (net.isIPv4(ip)) {
      const parts = ip.split('.').map(Number);
      if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
      const [a, b] = parts;
      if (a === 0 || a === 10 || a === 127) return true;
      if (a === 169 && b === 254) return true;
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 192 && b === 168) return true;
      if (a === 100 && b >= 64 && b <= 127) return true;
      if (a >= 224) return true;
      return false;
    }
    if (net.isIPv6(ip)) {
      const norm = ip.toLowerCase();
      if (norm === '::1' || norm === '::' || norm.startsWith('fc') || norm.startsWith('fd')) {
        return true;
      }
      if (
        norm.startsWith('fe80:') ||
        norm.startsWith('::ffff:') ||
        norm.startsWith('64:ff9b:')
      ) {
        return true;
      }
      return false;
    }
    return true;
  }

  async function validatePublicCrewUrl(rawUrl: string): Promise<URL> {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl.trim());
    } catch {
      throw new Error('Enter a valid https:// website URL.');
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('Only http:// and https:// URLs are supported.');
    }
    const host = parsed.hostname.toLowerCase();
    if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
      throw new Error('Local or private network URLs are not allowed.');
    }
    if (net.isIP(host)) {
      if (isPrivateOrReservedIp(host)) {
        throw new Error('Private or reserved IP addresses are not allowed.');
      }
    } else {
      const addrs = await dns.lookup(host, {all: true, verbatim: true}).catch(() => []);
      if (addrs.length === 0) {
        throw new Error('Could not resolve teammate hostname.');
      }
      for (const entry of addrs) {
        if (isPrivateOrReservedIp(entry.address)) {
          throw new Error('Teammate URL resolves to a private network address.');
        }
      }
    }
    parsed.hash = '';
    parsed.search = '';
    return parsed;
  }

  app.get('/api/team/feed', (_req, res) => {
    res.json({
      schema: 'bay-peloton-feed-v1',
      owner: {
        name: 'Weekend Pulse Node',
        tagline: 'Local-first offline GPS, analytics, video & crew comms',
      },
      summary: {
        totalDistanceMi: 0,
        totalElevationFt: 0,
        totalCompletedEvents: 0,
        totalRiders: 1,
      },
      recentEvents: [],
      routes: [],
      appVersion: APP_VERSION,
      generatedAt: new Date().toISOString(),
    });
  });

  app.post('/api/crew/sync', express.json({limit: '16kb'}), async (req, res) => {
    const rawUrl = String((req.body as {url?: unknown})?.url ?? '');
    try {
      const base = await validatePublicCrewUrl(rawUrl);
      const feedUrl = new URL('/api/team/feed', base.origin);
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8000);
      try {
        const upstream = await fetch(feedUrl.toString(), {
          signal: ctrl.signal,
          redirect: 'manual',
          headers: {Accept: 'application/json'},
        });
        if (!upstream.ok) {
          res.status(502).json({error: `Teammate site responded with HTTP ${upstream.status}.`});
          return;
        }
        const text = await upstream.text();
        if (text.length > 512 * 1024) {
          res.status(502).json({error: 'Teammate feed response is too large.'});
          return;
        }
        const data = JSON.parse(text) as {
          schema?: string;
          owner?: {name?: string};
          summary?: {
            totalDistanceMi?: number;
            totalElevationFt?: number;
            totalCompletedEvents?: number;
          };
          routes?: Array<{
            id?: string;
            name?: string;
            activityType?: string;
            region?: string;
            distanceMi?: number;
            elevationGainFt?: number;
          }>;
        };
        if (data.schema !== 'bay-peloton-feed-v1') {
          res.status(502).json({error: 'Endpoint is not a compatible BayPeloton / Weekend Pulse feed.'});
          return;
        }
        const routes = Array.isArray(data.routes)
          ? data.routes
              .filter((r) => r && typeof r.id === 'string' && typeof r.name === 'string')
              .slice(0, 12)
              .map((r) => ({
                id: String(r.id).slice(0, 80),
                name: String(r.name).slice(0, 80),
                activityType: typeof r.activityType === 'string' ? r.activityType.slice(0, 24) : undefined,
                region: typeof r.region === 'string' ? r.region.slice(0, 40) : undefined,
                distanceMi: typeof r.distanceMi === 'number' && Number.isFinite(r.distanceMi) ? r.distanceMi : undefined,
                elevationGainFt: typeof r.elevationGainFt === 'number' && Number.isFinite(r.elevationGainFt) ? r.elevationGainFt : undefined,
              }))
          : [];
        res.json({
          ownerName: typeof data.owner?.name === 'string' ? data.owner.name.slice(0, 60) : base.hostname,
          origin: base.origin,
          totalDistanceMi: Number(data.summary?.totalDistanceMi ?? 0) || 0,
          totalElevationFt: Math.round(Number(data.summary?.totalElevationFt ?? 0) || 0),
          totalCompletedEvents: Math.round(Number(data.summary?.totalCompletedEvents ?? 0) || 0),
          routes,
        });
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      res.status(400).json({error: err instanceof Error ? err.message : 'Unable to sync teammate URL.'});
    }
  });

  app.post('/api/crew/clone-route', express.json({limit: '16kb'}), async (req, res) => {
    const body = req.body as {url?: unknown; routeId?: unknown};
    const rawUrl = String(body?.url ?? '');
    const routeId = String(body?.routeId ?? '').trim();
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(routeId)) {
      res.status(400).json({error: 'Invalid route ID.'});
      return;
    }
    try {
      const base = await validatePublicCrewUrl(rawUrl);
      const routeUrl = new URL(`/api/routes/${encodeURIComponent(routeId)}`, base.origin);
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8000);
      try {
        const upstream = await fetch(routeUrl.toString(), {
          signal: ctrl.signal,
          redirect: 'manual',
          headers: {Accept: 'application/json'},
        });
        if (!upstream.ok) {
          res.status(502).json({error: `Could not fetch route (HTTP ${upstream.status}).`});
          return;
        }
        const text = await upstream.text();
        if (text.length > 1024 * 1024) {
          res.status(502).json({error: 'Route payload exceeds 1 MB limit.'});
          return;
        }
        const data = JSON.parse(text) as {
          id?: string;
          name?: string;
          distanceMi?: number;
          elevationGainFt?: number;
          estimatedDurationMin?: number;
          path?: Array<{lat?: number; lng?: number}>;
          elevationProfile?: Array<{lat?: number; lng?: number; elevationFt?: number; distanceMi?: number}>;
        };
        const rawPath = Array.isArray(data.elevationProfile) && data.elevationProfile.length >= 2
          ? data.elevationProfile.map((p) => ({
              lat: Number(p.lat),
              lng: Number(p.lng),
              elevM: typeof p.elevationFt === 'number' && Number.isFinite(p.elevationFt)
                ? Number((p.elevationFt * 0.3048).toFixed(1))
                : null,
            }))
          : Array.isArray(data.path)
            ? data.path.map((p) => ({
                lat: Number(p.lat),
                lng: Number(p.lng),
                elevM: null,
              }))
            : [];
        const cleanPath = rawPath
          .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180)
          .slice(0, 600);
        if (cleanPath.length < 2) {
          res.status(502).json({error: 'Teammate route did not include valid GPS coordinates.'});
          return;
        }
        res.json({
          id: routeId,
          name: typeof data.name === 'string' ? data.name.slice(0, 80) : 'Crew Route',
          distanceMi: Number(data.distanceMi ?? 0) || 0,
          elevationGainFt: Math.round(Number(data.elevationGainFt ?? 0) || 0),
          estimatedDurationMin: Math.round(Number(data.estimatedDurationMin ?? 60) || 60),
          points: cleanPath,
        });
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      res.status(400).json({error: err instanceof Error ? err.message : 'Unable to clone route.'});
    }
  });

  const httpServer = http.createServer(app);
  attachLiveRoomWebSocketServer(httpServer);

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : {server: httpServer},
        ws: {server: httpServer},
        watch: process.env.DISABLE_HMR === 'true' ? null : undefined,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.all('/api/*', (_req, res) => {
      res.status(404).json({ok: false, error: 'API endpoint not found.'});
    });
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const PORT = Number(process.env.PORT ?? 3000);
  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Weekend Pulse server running on http://localhost:${PORT}`);
  });
}

// === Real-Time Live Room Hub (Push-to-Talk + Queue + Chat + 4-Angle WebRTC Signaling) ===
const LIVE_WS_PATH = '/ws/live-room';
const MAX_LIVE_ROOMS = 40;
const MAX_PEERS_PER_ROOM = 100;
const MAX_VIDEO_STREAMS_PER_ROOM = 4;
const MAX_CHAT_HISTORY = 100;
const MAX_CHAT_TEXT_LEN = 500;
const MAX_DISPLAY_NAME_LEN = 32;
const MAX_PTT_LEASE_MS = 60_000;
const MAX_AUDIO_FRAME_BYTES = 16_384;
const MAX_AUDIO_PACKETS_PER_SEC = 20;
const MAX_WS_PAYLOAD_BYTES = 128 * 1024;
const PEER_COLORS = [
  '#D97706',
  '#0284C7',
  '#059669',
  '#E11D48',
  '#7C3AED',
  '#0F766E',
  '#EA580C',
  '#4F46E5',
];

interface PeerLiveStatsData {
  distanceM: number;
  speedMps: number;
  avgSpeedMps: number;
  elevationGainM: number;
  elapsedSec: number;
  status: 'IDLE' | 'RECORDING' | 'PAUSED';
  groupLabel?: string;
  updatedAt: number;
}

interface LiveEventStartData {
  startAtMs: number;
  triggeredByPeerId: string;
  triggeredByName: string;
  label: string;
}

interface LivePeerConn {
  id: string;
  name: string;
  color: string;
  joinedAt: number;
  ws: WebSocket;
  roomId: string;
  isAlive: boolean;
  chatTimestamps: number[];
  audioTimestamps: number[];
  lastLocationAt: number;
  location: {lat: number; lng: number; updatedAt: number; accuracyM?: number} | null;
  lastStatsAt: number;
  stats: PeerLiveStatsData | null;
}

interface LiveRoomData {
  id: string;
  peers: Map<string, LivePeerConn>;
  activeSpeakerId: string | null;
  speakerStartedAt: number | null;
  pttQueue: string[];
  speakerTimer: NodeJS.Timeout | null;
  videoStreams: Map<string, {ownerPeerId: string; ownerName: string; ownerColor: string; startedAt: number}>;
  messages: Array<{
    id: string;
    peerId: string;
    peerName: string;
    peerColor: string;
    text: string;
    timestamp: number;
  }>;
  messageIds: Set<string>;
  eventStart: LiveEventStartData | null;
  lastEventStartAt: number;
}

function normalizeRoomId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
  if (cleaned.length < 3 || cleaned.length > 24) return null;
  return cleaned;
}

function sanitizeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, maxLen);
}

function sendJson(ws: WebSocket, payload: unknown): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function serializePeers(room: LiveRoomData) {
  return Array.from(room.peers.values()).map((p) => ({
    id: p.id,
    name: p.name,
    color: p.color,
    joinedAt: p.joinedAt,
    isSharingVideo: room.videoStreams.has(p.id),
    location: p.location,
    stats: p.stats,
  }));
}

function serializeVideoStreams(room: LiveRoomData) {
  return Array.from(room.videoStreams.values());
}

function broadcastJson(room: LiveRoomData, payload: unknown, excludePeerId?: string): void {
  const serialized = JSON.stringify(payload);
  for (const peer of room.peers.values()) {
    if (peer.id !== excludePeerId && peer.ws.readyState === WebSocket.OPEN) {
      peer.ws.send(serialized);
    }
  }
}

function broadcastPttState(room: LiveRoomData): void {
  broadcastJson(room, {
    type: 'ptt:state',
    activeSpeakerId: room.activeSpeakerId,
    speakerStartedAt: room.speakerStartedAt,
    speakerLeaseMs: MAX_PTT_LEASE_MS,
    pttQueue: room.pttQueue,
  });
}

function clearSpeakerTimer(room: LiveRoomData): void {
  if (room.speakerTimer) {
    clearTimeout(room.speakerTimer);
    room.speakerTimer = null;
  }
}

function grantFloorToPeer(room: LiveRoomData, peerId: string): void {
  clearSpeakerTimer(room);
  room.activeSpeakerId = peerId;
  room.speakerStartedAt = Date.now();
  room.pttQueue = room.pttQueue.filter((id) => id !== peerId);
  room.speakerTimer = setTimeout(() => {
    if (room.activeSpeakerId === peerId) {
      releaseFloor(room, peerId);
    }
  }, MAX_PTT_LEASE_MS);
  broadcastPttState(room);
}

function releaseFloor(room: LiveRoomData, peerId: string): void {
  if (room.activeSpeakerId !== peerId) return;
  clearSpeakerTimer(room);
  room.activeSpeakerId = null;
  room.speakerStartedAt = null;

  // Hand floor to the next still-connected peer waiting in queue
  while (room.pttQueue.length > 0) {
    const nextId = room.pttQueue.shift()!;
    if (room.peers.has(nextId)) {
      grantFloorToPeer(room, nextId);
      return;
    }
  }
  broadcastPttState(room);
}

function attachLiveRoomWebSocketServer(httpServer: http.Server): void {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WS_PAYLOAD_BYTES,
  });
  const rooms = new Map<string, LiveRoomData>();

  const removePeerFromRoom = (peer: LivePeerConn) => {
    const room = rooms.get(peer.roomId);
    if (!room) return;
    const current = room.peers.get(peer.id);
    if (!current || current.ws !== peer.ws) return;

    room.peers.delete(peer.id);
    room.pttQueue = room.pttQueue.filter((id) => id !== peer.id);
    if (room.activeSpeakerId === peer.id) {
      releaseFloor(room, peer.id);
    } else {
      broadcastPttState(room);
    }

    const removedVideo = room.videoStreams.delete(peer.id);
    if (removedVideo) {
      broadcastJson(room, {
        type: 'video:streams',
        videoStreams: serializeVideoStreams(room),
      });
    }

    if (room.peers.size === 0) {
      clearSpeakerTimer(room);
      rooms.delete(room.id);
      return;
    }

    broadcastJson(room, {
      type: 'room:presence',
      peers: serializePeers(room),
    });
  };

  const SAFETY_WS_PATH = '/ws/safety';
  const MAX_SAFETY_ROOMS = 60;
  const MAX_SAFETY_BREADCRUMBS = 200;
  const MAX_SAFETY_AUDIO_CLIPS = 12;
  const MAX_SAFETY_AUDIO_BASE64_LEN = 520_000; // ~380 KB binary (~15s opus/aac)
  const SAFETY_ROOM_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
  const ALLOWED_SAFETY_AUDIO_MIMES = new Set([
    'audio/webm',
    'audio/mp4',
    'audio/ogg',
    'audio/aac',
    'audio/mpeg',
    'audio/wav',
  ]);

  interface SafetyMember {
    ws: WebSocket;
    role: 'child' | 'parent';
    name: string;
    code: string;
    isAlive: boolean;
    lastLocationAt: number;
    audioTimestamps: number[];
  }

  interface SafetyRoomRecord {
    code: string;
    members: Set<SafetyMember>;
    lastActivityAt: number;
    state: {
      code: string;
      active: boolean;
      triggeredAt: number | null;
      acknowledgedAt: number | null;
      acknowledgedBy: string | null;
      childName: string;
      batteryPct: number | null;
      audioRecordingActive: boolean;
      latestLocation: {lat: number; lng: number; accuracyM?: number; timestamp: number} | null;
      breadcrumbs: Array<{lat: number; lng: number; accuracyM?: number; timestamp: number}>;
      audioClips: Array<{
        id: string;
        mimeType: string;
        dataBase64: string;
        durationSec: number;
        sizeBytes: number;
        createdAt: number;
      }>;
      note: string | null;
    };
  }

  const safetyWss = new WebSocketServer({
    noServer: true,
    maxPayload: 768 * 1024,
  });
  const safetyRooms = new Map<string, SafetyRoomRecord>();

  const normalizeSafetyCode = (raw: unknown): string | null => {
    if (typeof raw !== 'string') return null;
    const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
    if (cleaned.length < 4 || cleaned.length > 24) return null;
    return cleaned;
  };

  const countSafetyParents = (room: SafetyRoomRecord): number => {
    let n = 0;
    for (const m of room.members) {
      if (m.role === 'parent') n += 1;
    }
    return n;
  };

  const haversineMeters = (
    lat1: number,
    lng1: number,
    lat2: number,
    lng2: number
  ): number => {
    const R = 6_371_000;
    const toRad = (d: number) => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  };

  const pushSafetyBreadcrumb = (
    room: SafetyRoomRecord,
    crumb: {lat: number; lng: number; accuracyM?: number; timestamp: number}
  ): void => {
    room.state.latestLocation = crumb;
    const prev = room.state.breadcrumbs[room.state.breadcrumbs.length - 1];
    if (
      !prev ||
      crumb.timestamp - prev.timestamp >= 20_000 ||
      haversineMeters(prev.lat, prev.lng, crumb.lat, crumb.lng) >= 5
    ) {
      room.state.breadcrumbs.push(crumb);
      if (room.state.breadcrumbs.length > MAX_SAFETY_BREADCRUMBS) {
        room.state.breadcrumbs.splice(
          0,
          room.state.breadcrumbs.length - MAX_SAFETY_BREADCRUMBS
        );
      }
    }
  };

  const serializeSafetyState = (
    room: SafetyRoomRecord,
    includeAudioClips: boolean
  ) => ({
    ...room.state,
    audioClips: includeAudioClips ? room.state.audioClips : undefined,
    audioClipCount: room.state.audioClips.length,
  });

  const sendSafetyStateToMember = (
    member: SafetyMember,
    room: SafetyRoomRecord,
    includeAudioClips: boolean
  ): void => {
    if (member.ws.readyState !== WebSocket.OPEN) return;
    member.ws.send(
      JSON.stringify({
        type: 'safety:state',
        state: serializeSafetyState(room, includeAudioClips && member.role === 'parent'),
        parentCount: countSafetyParents(room),
      })
    );
  };

  const broadcastSafetyState = (room: SafetyRoomRecord): void => {
    const parentCount = countSafetyParents(room);
    const payload = JSON.stringify({
      type: 'safety:state',
      state: serializeSafetyState(room, false),
      parentCount,
    });
    for (const m of room.members) {
      if (m.ws.readyState === WebSocket.OPEN) {
        m.ws.send(payload);
      }
    }
  };

  const pruneSafetyRooms = (): void => {
    const now = Date.now();
    for (const [code, room] of safetyRooms.entries()) {
      if (room.members.size === 0 && now - room.lastActivityAt > SAFETY_ROOM_TTL_MS) {
        safetyRooms.delete(code);
      }
    }
  };

  const removeSafetyMember = (member: SafetyMember): void => {
    const room = safetyRooms.get(member.code);
    if (!room) return;
    if (!room.members.delete(member)) return;
    room.lastActivityAt = Date.now();
    if (member.role === 'child' && room.state.audioRecordingActive) {
      room.state.audioRecordingActive = false;
    }
    if (room.members.size > 0) {
      broadcastSafetyState(room);
    }
  };

  const safetyHeartbeat = setInterval(() => {
    pruneSafetyRooms();
    for (const room of safetyRooms.values()) {
      for (const m of room.members) {
        if (!m.isAlive) {
          m.ws.terminate();
          removeSafetyMember(m);
          continue;
        }
        m.isAlive = false;
        if (m.ws.readyState === WebSocket.OPEN) {
          m.ws.ping();
        }
      }
    }
  }, 25_000);
  safetyWss.on('close', () => clearInterval(safetyHeartbeat));

  safetyWss.on('connection', (ws: WebSocket) => {
    let activeMember: SafetyMember | null = null;

    ws.on('pong', () => {
      if (activeMember) activeMember.isAlive = true;
    });

    ws.on('close', () => {
      if (activeMember) {
        removeSafetyMember(activeMember);
        activeMember = null;
      }
    });

    ws.on('error', () => {
      if (activeMember) {
        removeSafetyMember(activeMember);
        activeMember = null;
      }
    });

    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      let msg: Record<string, unknown>;
      try {
        const text = Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
        const parsed = JSON.parse(text) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
        msg = parsed as Record<string, unknown>;
      } catch {
        sendJson(ws, {type: 'safety:error', message: 'Malformed safety message.'});
        return;
      }

      const type = typeof msg.type === 'string' ? msg.type : '';

      if (type === 'safety:join') {
        const code = normalizeSafetyCode(msg.code);
        if (!code) {
          sendJson(ws, {
            type: 'safety:error',
            message: 'Safety code must be 4–24 letters, numbers, or dashes.',
          });
          return;
        }
        const role = msg.role === 'child' ? 'child' : msg.role === 'parent' ? 'parent' : null;
        if (!role) {
          sendJson(ws, {type: 'safety:error', message: 'Invalid safety role.'});
          return;
        }
        const name = sanitizeText(msg.name, 32) || (role === 'child' ? 'Child' : 'Parent');
        if (activeMember) {
          removeSafetyMember(activeMember);
          activeMember = null;
        }
        pruneSafetyRooms();
        let room = safetyRooms.get(code);
        if (!room) {
          if (safetyRooms.size >= MAX_SAFETY_ROOMS) {
            sendJson(ws, {
              type: 'safety:error',
              message: 'Safety relay is at capacity. Please retry shortly.',
            });
            return;
          }
          room = {
            code,
            members: new Set(),
            lastActivityAt: Date.now(),
            state: {
              code,
              active: false,
              triggeredAt: null,
              acknowledgedAt: null,
              acknowledgedBy: null,
              childName: role === 'child' ? name : 'Child',
              batteryPct: null,
              audioRecordingActive: false,
              latestLocation: null,
              breadcrumbs: [],
              audioClips: [],
              note: null,
            },
          };
          safetyRooms.set(code, room);
        }

        if (role === 'child') {
          room.state.childName = name;
        }
        const member: SafetyMember = {
          ws,
          role,
          name,
          code,
          isAlive: true,
          lastLocationAt: 0,
          audioTimestamps: [],
        };
        room.members.add(member);
        room.lastActivityAt = Date.now();
        activeMember = member;
        // Send full state (including existing audio clips for parents) to the joining socket,
        // and send a lightweight state update (no base64 audio re-broadcast) to everyone else.
        sendSafetyStateToMember(member, room, true);
        const lightweightPayload = JSON.stringify({
          type: 'safety:state',
          state: serializeSafetyState(room, false),
          parentCount: countSafetyParents(room),
        });
        for (const m of room.members) {
          if (m !== member && m.ws.readyState === WebSocket.OPEN) {
            m.ws.send(lightweightPayload);
          }
        }
        return;
      }

      if (!activeMember) {
        sendJson(ws, {type: 'safety:error', message: 'Join a safety session first.'});
        return;
      }
      const room = safetyRooms.get(activeMember.code);
      if (!room) return;
      room.lastActivityAt = Date.now();

      if (type === 'safety:trigger' && activeMember.role === 'child') {
        const now = Date.now();
        const isReassert = msg.reassert === true && room.state.active;
        const note = sanitizeText(msg.note, 200) || room.state.note || 'Safety check-in triggered';
        const rawBat = Number(msg.batteryPct);
        const batteryPct =
          msg.batteryPct !== undefined &&
          msg.batteryPct !== null &&
          Number.isFinite(rawBat) &&
          rawBat >= 0 &&
          rawBat <= 100
            ? Math.round(rawBat)
            : room.state.batteryPct;

        if (!isReassert) {
          room.state.active = true;
          room.state.triggeredAt = now;
          room.state.acknowledgedAt = null;
          room.state.acknowledgedBy = null;
        }
        room.state.childName = activeMember.name;
        room.state.batteryPct = batteryPct;
        room.state.note = note;
        if (typeof msg.audioRecordingActive === 'boolean') {
          room.state.audioRecordingActive = msg.audioRecordingActive;
        }

        const lat = Number(msg.lat);
        const lng = Number(msg.lng);
        if (
          Number.isFinite(lat) &&
          Number.isFinite(lng) &&
          lat >= -90 &&
          lat <= 90 &&
          lng >= -180 &&
          lng <= 180 &&
          !(Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001)
        ) {
          const rawAcc = Number(msg.accuracyM);
          const crumb = {
            lat: Number(lat.toFixed(5)),
            lng: Number(lng.toFixed(5)),
            ...(Number.isFinite(rawAcc) && rawAcc >= 0 ? {accuracyM: Math.round(rawAcc)} : {}),
            timestamp: now,
          };
          pushSafetyBreadcrumb(room, crumb);
        }

        broadcastSafetyState(room);
        if (!isReassert) {
          const alertPayload = JSON.stringify({
            type: 'safety:alert',
            triggeredAt: room.state.triggeredAt ?? now,
            childName: room.state.childName,
            note: room.state.note,
            latestLocation: room.state.latestLocation,
            batteryPct: room.state.batteryPct,
          });
          for (const m of room.members) {
            if (m.role === 'parent' && m.ws.readyState === WebSocket.OPEN) {
              m.ws.send(alertPayload);
            }
          }
        }
        return;
      }

      if (type === 'safety:location' && activeMember.role === 'child') {
        const lat = Number(msg.lat);
        const lng = Number(msg.lng);
        if (
          !Number.isFinite(lat) ||
          !Number.isFinite(lng) ||
          lat < -90 ||
          lat > 90 ||
          lng < -180 ||
          lng > 180 ||
          (Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001)
        ) {
          return;
        }
        const now = Date.now();
        if (now - activeMember.lastLocationAt < 3000) return;
        activeMember.lastLocationAt = now;
        const rawAcc = Number(msg.accuracyM);
        const rawBat = Number(msg.batteryPct);
        if (
          msg.batteryPct !== undefined &&
          msg.batteryPct !== null &&
          Number.isFinite(rawBat) &&
          rawBat >= 0 &&
          rawBat <= 100
        ) {
          room.state.batteryPct = Math.round(rawBat);
        }
        if (typeof msg.audioRecordingActive === 'boolean') {
          room.state.audioRecordingActive = msg.audioRecordingActive;
        }
        const crumb = {
          lat: Number(lat.toFixed(5)),
          lng: Number(lng.toFixed(5)),
          ...(Number.isFinite(rawAcc) && rawAcc >= 0 ? {accuracyM: Math.round(rawAcc)} : {}),
          timestamp: now,
        };
        pushSafetyBreadcrumb(room, crumb);
        broadcastSafetyState(room);
        return;
      }

      if (type === 'safety:audio-status' && activeMember.role === 'child') {
        room.state.audioRecordingActive = Boolean(msg.audioRecordingActive);
        broadcastSafetyState(room);
        return;
      }

      if (type === 'safety:audio-chunk' && activeMember.role === 'child') {
        const now = Date.now();
        activeMember.audioTimestamps = activeMember.audioTimestamps.filter((t) => now - t < 60_000);
        if (activeMember.audioTimestamps.length >= 12) return;
        const rawMime = typeof msg.mimeType === 'string' ? msg.mimeType.split(';')[0].trim().toLowerCase() : '';
        if (!ALLOWED_SAFETY_AUDIO_MIMES.has(rawMime)) return;
        const dataBase64 = typeof msg.dataBase64 === 'string' ? msg.dataBase64 : '';
        if (!dataBase64 || dataBase64.length > MAX_SAFETY_AUDIO_BASE64_LEN) return;
        if (!/^[A-Za-z0-9+/=]+$/.test(dataBase64)) return;
        const rawDur = Number(msg.durationSec);
        const durationSec = Number.isFinite(rawDur) ? Math.max(1, Math.min(60, Math.round(rawDur))) : 15;
        const clipId = sanitizeText(msg.id, 64).replace(/[^A-Za-z0-9_-]/g, '') || crypto.randomUUID();
        if (room.state.audioClips.some((c) => c.id === clipId)) return;

        activeMember.audioTimestamps.push(now);
        const clip = {
          id: clipId,
          mimeType: rawMime,
          dataBase64,
          durationSec,
          sizeBytes: Math.floor((dataBase64.length * 3) / 4),
          createdAt: now,
        };
        room.state.audioClips.push(clip);
        if (room.state.audioClips.length > MAX_SAFETY_AUDIO_CLIPS) {
          room.state.audioClips.splice(0, room.state.audioClips.length - MAX_SAFETY_AUDIO_CLIPS);
        }
        const clipPayload = JSON.stringify({type: 'safety:audio-clip', clip});
        for (const m of room.members) {
          // Deliver audio clips only to parents to avoid echoing 500 KB back to the child's phone
          if (m.role === 'parent' && m.ws.readyState === WebSocket.OPEN) {
            m.ws.send(clipPayload);
          }
        }
        broadcastSafetyState(room);
        return;
      }

      if (type === 'safety:ack' && activeMember.role === 'parent') {
        const now = Date.now();
        const by = sanitizeText(msg.parentName, 32) || activeMember.name || 'Parent';
        room.state.acknowledgedAt = now;
        room.state.acknowledgedBy = by;
        broadcastSafetyState(room);
        const ackPayload = JSON.stringify({
          type: 'safety:ack',
          acknowledgedAt: now,
          acknowledgedBy: by,
        });
        for (const m of room.members) {
          if (m.role === 'child' && m.ws.readyState === WebSocket.OPEN) {
            m.ws.send(ackPayload);
          }
        }
        return;
      }

      if (type === 'safety:clear') {
        room.state.active = false;
        room.state.audioRecordingActive = false;
        broadcastSafetyState(room);
      }
    });
  });

  httpServer.on('upgrade', (req, socket, head) => {
    let pathname = '';
    try {
      const reqUrl = new URL(req.url ?? '/', `http://${req.headers.host || 'localhost'}`);
      pathname = reqUrl.pathname;
    } catch {
      socket.destroy();
      return;
    }
    if (pathname === LIVE_WS_PATH) {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
      return;
    }
    if (pathname === SAFETY_WS_PATH) {
      safetyWss.handleUpgrade(req, socket, head, (ws) => {
        safetyWss.emit('connection', ws, req);
      });
      return;
    }
    // Leave other upgrade paths (e.g. Vite HMR) alone
  });

  const heartbeat = setInterval(() => {
    for (const room of rooms.values()) {
      for (const peer of room.peers.values()) {
        if (!peer.isAlive) {
          peer.ws.terminate();
          removePeerFromRoom(peer);
          continue;
        }
        peer.isAlive = false;
        if (peer.ws.readyState === WebSocket.OPEN) {
          peer.ws.ping();
        }
      }
    }
  }, 25_000);
  wss.on('close', () => clearInterval(heartbeat));

  wss.on('connection', (ws: WebSocket) => {
    let activePeer: LivePeerConn | null = null;

    ws.on('pong', () => {
      if (activePeer) activePeer.isAlive = true;
    });

    ws.on('close', () => {
      if (activePeer) {
        removePeerFromRoom(activePeer);
        activePeer = null;
      }
    });

    ws.on('error', () => {
      if (activePeer) {
        removePeerFromRoom(activePeer);
        activePeer = null;
      }
    });

    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        // Real-time binary Int16LE PCM walkie-talkie audio — strictly gated to activeSpeakerId
        if (!activePeer) return;
        const room = rooms.get(activePeer.roomId);
        if (!room || room.activeSpeakerId !== activePeer.id) return;
        const buf = Buffer.isBuffer(data)
          ? data
          : Array.isArray(data)
            ? Buffer.concat(data)
            : Buffer.from(data);
        if (buf.length < 3 || buf.length > MAX_AUDIO_FRAME_BYTES) return;
        if (buf[0] !== 1) return; // version header byte
        const now = Date.now();
        activePeer.audioTimestamps = activePeer.audioTimestamps.filter((t) => now - t < 1000);
        if (activePeer.audioTimestamps.length >= MAX_AUDIO_PACKETS_PER_SEC) return;
        activePeer.audioTimestamps.push(now);
        for (const other of room.peers.values()) {
          if (other.id !== activePeer.id && other.ws.readyState === WebSocket.OPEN) {
            other.ws.send(buf, {binary: true});
          }
        }
        return;
      }

      let msg: Record<string, unknown>;
      try {
        const text = Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
        const parsed = JSON.parse(text) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
        msg = parsed as Record<string, unknown>;
      } catch {
        sendJson(ws, {type: 'room:error', message: 'Malformed message payload.'});
        return;
      }

      const type = typeof msg.type === 'string' ? msg.type : '';

      if (type === 'room:join') {
        const roomId = normalizeRoomId(msg.roomId);
        if (!roomId) {
          sendJson(ws, {
            type: 'room:error',
            message: 'Room code must be 3–24 letters, numbers, or dashes.',
          });
          return;
        }
        const displayName = sanitizeText(msg.displayName, MAX_DISPLAY_NAME_LEN) || 'Explorer';
        const rawClientId = sanitizeText(msg.clientId, 48).replace(/[^A-Za-z0-9_-]/g, '');
        const peerId = rawClientId.length >= 6 ? rawClientId : crypto.randomUUID();

        if (activePeer) {
          removePeerFromRoom(activePeer);
          activePeer = null;
        }

        let room = rooms.get(roomId);
        if (!room) {
          if (rooms.size >= MAX_LIVE_ROOMS) {
            sendJson(ws, {type: 'room:error', message: 'Maximum active rooms reached. Try again later.'});
            return;
          }
          room = {
            id: roomId,
            peers: new Map(),
            activeSpeakerId: null,
            speakerStartedAt: null,
            pttQueue: [],
            speakerTimer: null,
            videoStreams: new Map(),
            messages: [],
            messageIds: new Set(),
            eventStart: null,
            lastEventStartAt: 0,
          };
          rooms.set(roomId, room);
        }

        if (!room.peers.has(peerId) && room.peers.size >= MAX_PEERS_PER_ROOM) {
          sendJson(ws, {type: 'room:error', message: `This room is full (${MAX_PEERS_PER_ROOM} participants max).`});
          return;
        }

        // Cleanly replace stale socket if same clientId reconnects
        const previous = room.peers.get(peerId);
        if (previous && previous.ws !== ws) {
          previous.ws.close(1000, 'Reconnected from same client');
        }

        const color =
          previous?.color ?? PEER_COLORS[room.peers.size % PEER_COLORS.length];
        const peer: LivePeerConn = {
          id: peerId,
          name: displayName,
          color,
          joinedAt: previous?.joinedAt ?? Date.now(),
          ws,
          roomId,
          isAlive: true,
          chatTimestamps: [],
          audioTimestamps: [],
          lastLocationAt: previous?.lastLocationAt ?? 0,
          location: previous?.location ?? null,
          lastStatsAt: previous?.lastStatsAt ?? 0,
          stats: previous?.stats ?? null,
        };
        room.peers.set(peerId, peer);
        activePeer = peer;

        const nowMs = Date.now();
        if (room.eventStart && nowMs - room.eventStart.startAtMs > 30_000) {
          room.eventStart = null;
        }

        sendJson(ws, {
          type: 'room:state',
          roomId: room.id,
          selfPeerId: peerId,
          peers: serializePeers(room),
          activeSpeakerId: room.activeSpeakerId,
          speakerStartedAt: room.speakerStartedAt,
          speakerLeaseMs: MAX_PTT_LEASE_MS,
          pttQueue: room.pttQueue,
          videoStreams: serializeVideoStreams(room),
          maxVideoStreams: MAX_VIDEO_STREAMS_PER_ROOM,
          messages: room.messages,
          serverNowMs: nowMs,
          eventStart: room.eventStart,
        });

        broadcastJson(
          room,
          {
            type: 'room:presence',
            peers: serializePeers(room),
          },
          peerId
        );
        return;
      }

      if (!activePeer) {
        sendJson(ws, {type: 'room:error', message: 'Join a room first.'});
        return;
      }
      const room = rooms.get(activePeer.roomId);
      if (!room) return;

      if (type === 'room:leave') {
        removePeerFromRoom(activePeer);
        activePeer = null;
        return;
      }

      if (type === 'ptt:request') {
        if (!room.activeSpeakerId || !room.peers.has(room.activeSpeakerId)) {
          grantFloorToPeer(room, activePeer.id);
        } else if (room.activeSpeakerId === activePeer.id) {
          // Idempotent
          broadcastPttState(room);
        } else if (!room.pttQueue.includes(activePeer.id)) {
          room.pttQueue.push(activePeer.id);
          broadcastPttState(room);
        }
        return;
      }

      if (type === 'ptt:release') {
        if (room.activeSpeakerId === activePeer.id) {
          releaseFloor(room, activePeer.id);
        } else {
          room.pttQueue = room.pttQueue.filter((id) => id !== activePeer!.id);
          broadcastPttState(room);
        }
        return;
      }

      if (type === 'ptt:cancel-queue') {
        const before = room.pttQueue.length;
        room.pttQueue = room.pttQueue.filter((id) => id !== activePeer!.id);
        if (room.pttQueue.length !== before) {
          broadcastPttState(room);
        }
        return;
      }

      if (type === 'chat:send') {
        const now = Date.now();
        activePeer.chatTimestamps = activePeer.chatTimestamps.filter((t) => now - t < 4000);
        if (activePeer.chatTimestamps.length >= 6) {
          sendJson(ws, {type: 'room:error', message: 'Sending messages too fast. Please wait a second.'});
          return;
        }
        const text = sanitizeText(msg.text, MAX_CHAT_TEXT_LEN);
        if (!text) return;
        const rawId = sanitizeText(msg.id, 64).replace(/[^A-Za-z0-9_-]/g, '');
        const msgId = rawId.length >= 4 ? rawId : crypto.randomUUID();
        if (room.messageIds.has(msgId)) return; // idempotent

        activePeer.chatTimestamps.push(now);
        const chatMsg = {
          id: msgId,
          peerId: activePeer.id,
          peerName: activePeer.name,
          peerColor: activePeer.color,
          text,
          timestamp: now,
        };
        room.messages.push(chatMsg);
        room.messageIds.add(msgId);
        if (room.messages.length > MAX_CHAT_HISTORY) {
          const removed = room.messages.shift();
          if (removed) room.messageIds.delete(removed.id);
        }
        broadcastJson(room, {type: 'chat:message', message: chatMsg});
        return;
      }

      if (type === 'video:start') {
        if (room.videoStreams.has(activePeer.id)) {
          sendJson(ws, {
            type: 'video:streams',
            videoStreams: serializeVideoStreams(room),
          });
          return;
        }
        if (room.videoStreams.size >= MAX_VIDEO_STREAMS_PER_ROOM) {
          sendJson(ws, {
            type: 'video:error',
            message: `All ${MAX_VIDEO_STREAMS_PER_ROOM} live camera slots are currently in use. Wait for someone to stop sharing.`,
          });
          return;
        }
        room.videoStreams.set(activePeer.id, {
          ownerPeerId: activePeer.id,
          ownerName: activePeer.name,
          ownerColor: activePeer.color,
          startedAt: Date.now(),
        });
        broadcastJson(room, {
          type: 'video:streams',
          videoStreams: serializeVideoStreams(room),
        });
        broadcastJson(room, {
          type: 'room:presence',
          peers: serializePeers(room),
        });
        return;
      }

      if (type === 'video:stop') {
        const deleted = room.videoStreams.delete(activePeer.id);
        if (deleted) {
          broadcastJson(room, {
            type: 'video:streams',
            videoStreams: serializeVideoStreams(room),
          });
          broadcastJson(room, {
            type: 'room:presence',
            peers: serializePeers(room),
          });
        }
        return;
      }

      if (type === 'location:update') {
        const lat = Number(msg.lat);
        const lng = Number(msg.lng);
        if (
          !Number.isFinite(lat) ||
          !Number.isFinite(lng) ||
          lat < -90 ||
          lat > 90 ||
          lng < -180 ||
          lng > 180 ||
          (Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001)
        ) {
          return;
        }
        const now = Date.now();
        if (now - activePeer.lastLocationAt < 4000) return; // throttle
        activePeer.lastLocationAt = now;
        const rawAcc = msg.accuracyM;
        const accuracyM =
          typeof rawAcc === 'number' && Number.isFinite(rawAcc) && rawAcc >= 0
            ? Math.round(rawAcc)
            : undefined;
        activePeer.location = {
          lat: Number(lat.toFixed(5)),
          lng: Number(lng.toFixed(5)),
          updatedAt: now,
          ...(accuracyM !== undefined ? {accuracyM} : {}),
        };
        broadcastJson(room, {
          type: 'room:presence',
          peers: serializePeers(room),
        });
        return;
      }

      if (type === 'location:clear') {
        if (activePeer.location) {
          activePeer.location = null;
          broadcastJson(room, {
            type: 'room:presence',
            peers: serializePeers(room),
          });
        }
        return;
      }

      if (type === 'stats:update') {
        const now = Date.now();
        if (now - activePeer.lastStatsAt < 3000 && msg.status === activePeer.stats?.status) {
          return;
        }
        const distanceM = Number(msg.distanceM);
        const speedMps = Number(msg.speedMps);
        const avgSpeedMps = Number(msg.avgSpeedMps);
        const elevationGainM = Number(msg.elevationGainM);
        const elapsedSec = Number(msg.elapsedSec);
        const status =
          msg.status === 'RECORDING' || msg.status === 'PAUSED' || msg.status === 'IDLE'
            ? msg.status
            : null;
        if (
          !status ||
          !Number.isFinite(distanceM) ||
          distanceM < 0 ||
          distanceM > 2_000_000 ||
          !Number.isFinite(speedMps) ||
          speedMps < 0 ||
          speedMps > 200 ||
          !Number.isFinite(avgSpeedMps) ||
          avgSpeedMps < 0 ||
          avgSpeedMps > 200 ||
          !Number.isFinite(elevationGainM) ||
          elevationGainM < 0 ||
          elevationGainM > 50_000 ||
          !Number.isFinite(elapsedSec) ||
          elapsedSec < 0 ||
          elapsedSec > 604_800
        ) {
          return;
        }
        const groupLabel = sanitizeText(msg.groupLabel, 32) || undefined;
        activePeer.lastStatsAt = now;
        activePeer.stats = {
          distanceM: Number(distanceM.toFixed(1)),
          speedMps: Number(speedMps.toFixed(2)),
          avgSpeedMps: Number(avgSpeedMps.toFixed(2)),
          elevationGainM: Number(elevationGainM.toFixed(1)),
          elapsedSec: Math.round(elapsedSec),
          status,
          ...(groupLabel ? {groupLabel} : {}),
          updatedAt: now,
        };
        broadcastJson(room, {
          type: 'room:presence',
          peers: serializePeers(room),
        });
        return;
      }

      if (type === 'stats:clear') {
        if (activePeer.stats) {
          activePeer.stats = null;
          broadcastJson(room, {
            type: 'room:presence',
            peers: serializePeers(room),
          });
        }
        return;
      }

      if (type === 'event:start') {
        const now = Date.now();
        if (now - room.lastEventStartAt < 8_000) {
          sendJson(ws, {
            type: 'room:error',
            message: 'Start countdown was just triggered. Wait a few seconds before restarting.',
          });
          return;
        }
        const rawSec = Number(msg.countdownSec);
        const countdownSec = Number.isFinite(rawSec)
          ? Math.max(3, Math.min(15, Math.round(rawSec)))
          : 5;
        const label = sanitizeText(msg.label, 48) || 'Group Event Start';
        const eventStart: LiveEventStartData = {
          startAtMs: now + countdownSec * 1000,
          triggeredByPeerId: activePeer.id,
          triggeredByName: activePeer.name,
          label,
        };
        room.eventStart = eventStart;
        room.lastEventStartAt = now;
        broadcastJson(room, {
          type: 'event:start',
          eventStart,
          serverNowMs: now,
        });
        return;
      }

      if (type === 'rtc:signal') {
        const targetPeerId = typeof msg.targetPeerId === 'string' ? msg.targetPeerId : '';
        const streamOwnerId = typeof msg.streamOwnerId === 'string' ? msg.streamOwnerId : '';
        const kind = msg.kind;
        if (kind !== 'offer' && kind !== 'answer' && kind !== 'ice') return;
        const target = room.peers.get(targetPeerId);
        if (!target || target.id === activePeer.id) return;
        if (!room.videoStreams.has(streamOwnerId)) return;
        // Only allow signaling between a stream publisher and its viewers
        if (activePeer.id !== streamOwnerId && targetPeerId !== streamOwnerId) return;
        if (!msg.payload || typeof msg.payload !== 'object') return;
        sendJson(target.ws, {
          type: 'rtc:signal',
          fromPeerId: activePeer.id,
          streamOwnerId,
          kind,
          payload: msg.payload,
        });
      }
    });
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
