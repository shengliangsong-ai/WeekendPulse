import crypto from 'crypto';
import dotenv from 'dotenv';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import {fileURLToPath} from 'url';
import {createServer as createViteServer} from 'vite';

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
const MAX_RELAY_SLOTS = 15;
const MAX_RELAY_SINGLE_LIMIT = '60mb';
const MAX_RELAY_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MB per chunk ceiling
const MAX_RELAY_TOTAL_BYTES = 250 * 1024 * 1024; // 250 MB total archive ceiling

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

interface RelayMeta {
  code: string;
  createdAt: number;
  expiresAt: number;
  bytes: number;
  status: 'ready' | 'uploading';
  totalChunks?: number;
  expectedBytes?: number;
  receivedChunks?: number[];
}

function pruneExpiredRelays(): void {
  fs.mkdirSync(SYNC_RELAY_DIR, {recursive: true});
  const now = Date.now();
  const entries = fs.readdirSync(SYNC_RELAY_DIR).filter((f) => f.endsWith('.json'));
  const active: Array<{code: string; createdAt: number}> = [];

  for (const mf of entries) {
    const code = mf.replace(/\.json$/, '');
    const metaPath = resolveInside(SYNC_RELAY_DIR, mf);
    const zipPath = resolveInside(SYNC_RELAY_DIR, `${code}.zip`);
    const partDir = resolveInside(SYNC_RELAY_DIR, `${code}.parts`);
    if (!metaPath || !zipPath || !partDir) continue;
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as Partial<RelayMeta>;
      const missingZip = meta.status !== 'uploading' && !fs.existsSync(zipPath);
      if (!meta.expiresAt || meta.expiresAt <= now || missingZip) {
        fs.rmSync(metaPath, {force: true});
        fs.rmSync(zipPath, {force: true});
        fs.rmSync(partDir, {recursive: true, force: true});
      } else {
        active.push({code, createdAt: meta.createdAt ?? 0});
      }
    } catch {
      fs.rmSync(metaPath, {force: true});
      fs.rmSync(zipPath, {force: true});
      fs.rmSync(partDir, {recursive: true, force: true});
    }
  }

  if (active.length > MAX_RELAY_SLOTS) {
    active.sort((a, b) => a.createdAt - b.createdAt);
    for (const stale of active.slice(0, active.length - MAX_RELAY_SLOTS)) {
      const m = resolveInside(SYNC_RELAY_DIR, `${stale.code}.json`);
      const z = resolveInside(SYNC_RELAY_DIR, `${stale.code}.zip`);
      const p = resolveInside(SYNC_RELAY_DIR, `${stale.code}.parts`);
      if (m) fs.rmSync(m, {force: true});
      if (z) fs.rmSync(z, {force: true});
      if (p) fs.rmSync(p, {recursive: true, force: true});
    }
  }
}

function generateRelayCode(): string {
  for (let attempt = 0; attempt < 12; attempt++) {
    const candidate = String(crypto.randomInt(100_000, 999_999));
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

  app.get('/api/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      app: 'weekend-pulse',
      version: APP_VERSION,
      buildTime: APP_BUILD_TIME,
    });
  });

  // Cached Google Elevation API proxy & diagnostic endpoint
  const elevationProxyCache = new Map<
    string,
    {elevationM: number; resolutionM?: number; expiresAt: number}
  >();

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

  // Phone -> Computer 6-digit Transfer Relay (rate-limited, temporary 30-min verified ZIP storage)
  const relayUploadHits = new Map<string, number[]>();
  const isRelayRateLimited = (ipKey: string, maxPerWindow: number): boolean => {
    const now = Date.now();
    const recent = (relayUploadHits.get(ipKey) ?? []).filter(
      (t) => now - t < 15 * 60 * 1000
    );
    if (recent.length >= maxPerWindow) {
      relayUploadHits.set(ipKey, recent);
      return true;
    }
    recent.push(now);
    relayUploadHits.set(ipKey, recent);
    return false;
  };

  // Single-request upload (fast path for archives <= 60 MB)
  app.post(
    '/api/sync-relay',
    express.raw({
      type: ['application/zip', 'application/octet-stream'],
      limit: MAX_RELAY_SINGLE_LIMIT,
    }),
    (req, res) => {
      const ipKey = req.ip || req.socket.remoteAddress || 'local';
      if (isRelayRateLimited(ipKey, 30)) {
        res.status(429).json({
          error: 'Too many transfer uploads. Please wait a few minutes and try again.',
        });
        return;
      }

      const buf = Buffer.isBuffer(req.body) ? req.body : null;
      if (!buf || buf.length < 30 || !isZipMagicBytes(buf)) {
        res.status(400).json({error: 'Valid trip ZIP archive binary is required.'});
        return;
      }

      pruneExpiredRelays();
      const code = generateRelayCode();
      if (!code) {
        res.status(503).json({error: 'Transfer relay busy. Please retry.'});
        return;
      }

      const zipPath = resolveInside(SYNC_RELAY_DIR, `${code}.zip`);
      const metaPath = resolveInside(SYNC_RELAY_DIR, `${code}.json`);
      if (!zipPath || !metaPath) {
        res.status(500).json({error: 'Invalid transfer relay path.'});
        return;
      }

      const now = Date.now();
      const expiresAt = now + RELAY_TTL_MS;
      fs.writeFileSync(zipPath, buf);
      const meta: RelayMeta = {
        code,
        createdAt: now,
        expiresAt,
        bytes: buf.length,
        status: 'ready',
      };
      fs.writeFileSync(metaPath, JSON.stringify(meta), 'utf8');

      res.status(201).json({
        code,
        expiresAt,
        bytes: buf.length,
      });
    }
  );

  // Chunked upload endpoints (supports large video archives up to 250 MB)
  app.post('/api/sync-relay/init', (req, res) => {
    const ipKey = req.ip || req.socket.remoteAddress || 'local';
    if (isRelayRateLimited(ipKey, 30)) {
      res.status(429).json({
        error: 'Too many transfer sessions. Please wait a few minutes and try again.',
      });
      return;
    }

    const body = req.body as {totalBytes?: number; totalChunks?: number};
    const totalBytes = Number(body?.totalBytes);
    const totalChunks = Number(body?.totalChunks);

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
      createdAt: now,
      expiresAt,
      bytes: 0,
      status: 'uploading',
      totalChunks,
      expectedBytes: totalBytes,
      receivedChunks: [],
    };
    fs.writeFileSync(metaPath, JSON.stringify(meta), 'utf8');

    res.status(201).json({code, expiresAt});
  });

  app.post(
    '/api/sync-relay/:code/chunk',
    express.raw({type: ['application/octet-stream'], limit: '8mb'}),
    (req, res) => {
      const code = String(req.params.code ?? '').trim();
      const index = Number(req.query.index);
      if (!/^\d{6}$/.test(code)) {
        res.status(400).json({error: 'Invalid transfer code.'});
        return;
      }

      const metaPath = resolveInside(SYNC_RELAY_DIR, `${code}.json`);
      const partDir = resolveInside(SYNC_RELAY_DIR, `${code}.parts`);
      if (!metaPath || !partDir || !fs.existsSync(metaPath)) {
        res.status(404).json({error: 'Upload session not found or expired.'});
        return;
      }

      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as RelayMeta;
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
      if (index === 0 && !isZipMagicBytes(buf)) {
        res.status(400).json({error: 'Uploaded data is not a valid ZIP archive.'});
        return;
      }

      const chunkPath = resolveInside(partDir, `chunk-${String(index).padStart(4, '0')}.part`);
      if (!chunkPath) {
        res.status(500).json({error: 'Invalid chunk path.'});
        return;
      }

      fs.writeFileSync(chunkPath, buf);
      const set = new Set(meta.receivedChunks ?? []);
      set.add(index);
      meta.receivedChunks = Array.from(set).sort((a, b) => a - b);
      fs.writeFileSync(metaPath, JSON.stringify(meta), 'utf8');

      res.json({
        ok: true,
        receivedCount: meta.receivedChunks.length,
        totalChunks: meta.totalChunks,
      });
    }
  );

  app.post('/api/sync-relay/:code/complete', (req, res) => {
    const code = String(req.params.code ?? '').trim();
    if (!/^\d{6}$/.test(code)) {
      res.status(400).json({error: 'Invalid transfer code.'});
      return;
    }

    const metaPath = resolveInside(SYNC_RELAY_DIR, `${code}.json`);
    const partDir = resolveInside(SYNC_RELAY_DIR, `${code}.parts`);
    const zipPath = resolveInside(SYNC_RELAY_DIR, `${code}.zip`);
    if (!metaPath || !partDir || !zipPath || !fs.existsSync(metaPath)) {
      res.status(404).json({error: 'Upload session not found or expired.'});
      return;
    }

    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as RelayMeta;
    const totalChunks = meta.totalChunks ?? 0;
    const received = new Set(meta.receivedChunks ?? []);
    if (meta.status !== 'uploading' || totalChunks < 1 || received.size !== totalChunks) {
      res.status(400).json({error: 'Upload is missing one or more chunks.'});
      return;
    }

    const outFd = fs.openSync(zipPath, 'w');
    let totalBytes = 0;
    try {
      for (let i = 0; i < totalChunks; i++) {
        const chunkPath = resolveInside(partDir, `chunk-${String(i).padStart(4, '0')}.part`);
        if (!chunkPath || !fs.existsSync(chunkPath)) {
          throw new Error(`Missing chunk ${i}.`);
        }
        const chunkBuf = fs.readFileSync(chunkPath);
        totalBytes += chunkBuf.length;
        if (totalBytes > MAX_RELAY_TOTAL_BYTES) {
          throw new Error('Archive exceeds maximum allowed size.');
        }
        fs.writeSync(outFd, chunkBuf);
      }
    } catch (err) {
      fs.closeSync(outFd);
      fs.rmSync(zipPath, {force: true});
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed assembling archive.',
      });
      return;
    }
    fs.closeSync(outFd);
    fs.rmSync(partDir, {recursive: true, force: true});

    const now = Date.now();
    const updated: RelayMeta = {
      code,
      createdAt: meta.createdAt,
      expiresAt: now + RELAY_TTL_MS,
      bytes: totalBytes,
      status: 'ready',
    };
    fs.writeFileSync(metaPath, JSON.stringify(updated), 'utf8');

    res.status(201).json({
      code,
      expiresAt: updated.expiresAt,
      bytes: totalBytes,
    });
  });

  app.get('/api/sync-relay/:code', (req, res) => {
    const code = String(req.params.code ?? '').trim();
    if (!/^\d{6}$/.test(code)) {
      res.status(400).json({error: 'Transfer code must be 6 digits.'});
      return;
    }

    pruneExpiredRelays();

    const zipPath = resolveInside(SYNC_RELAY_DIR, `${code}.zip`);
    const metaPath = resolveInside(SYNC_RELAY_DIR, `${code}.json`);
    if (!zipPath || !metaPath || !fs.existsSync(zipPath) || !fs.existsSync(metaPath)) {
      res.status(404).json({
        error: 'Transfer code not found or expired. Generate a new code on your phone.',
      });
      return;
    }

    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as RelayMeta;
    if (meta.status === 'uploading') {
      res.status(409).json({
        error: 'Upload is still in progress on your phone. Try again in a moment.',
      });
      return;
    }

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="weekend-pulse-sync-${code}.zip"`
    );
    res.sendFile(zipPath);
  });

  const httpServer = http.createServer(app);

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
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const PORT = Number(process.env.PORT ?? 3000);
  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Weekend Pulse server running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
