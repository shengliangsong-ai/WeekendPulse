import crypto from 'crypto';
import dns from 'dns/promises';
import fs from 'fs';
import net from 'net';
import path from 'path';
import type {NextFunction, Request, Response} from 'express';

const IN_MEMORY_SESSION_SECRET = crypto.randomBytes(32).toString('hex');

function getSessionSecret(): string {
  const configured = process.env.OWNER_SESSION_SECRET?.trim();
  return configured && configured.length >= 16
    ? configured
    : IN_MEMORY_SESSION_SECRET;
}

interface StoredOwnerAuth {
  salt: string;
  hash: string;
  claimedAt: string;
}

export function getOwnerAuthMode(authFilePath: string): 'env' | 'claimed' | 'unclaimed' {
  const envPasscode = process.env.OWNER_PASSCODE?.trim();
  if (envPasscode && envPasscode.length > 0) {
    return 'env';
  }
  if (fs.existsSync(authFilePath)) {
    return 'claimed';
  }
  return 'unclaimed';
}

function timingSafeEqualStrings(a: string, b: string): boolean {
  const digestA = crypto.createHash('sha256').update(a).digest();
  const digestB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

export function verifyOwnerPasscode(passcode: string, authFilePath: string): boolean {
  if (!passcode || typeof passcode !== 'string') return false;
  const envPasscode = process.env.OWNER_PASSCODE?.trim();
  if (envPasscode && envPasscode.length > 0) {
    return timingSafeEqualStrings(passcode, envPasscode);
  }
  if (!fs.existsSync(authFilePath)) {
    return false;
  }
  try {
    const stored = JSON.parse(
      fs.readFileSync(authFilePath, 'utf8')
    ) as StoredOwnerAuth;
    if (!stored.salt || !stored.hash) return false;
    const derived = crypto.scryptSync(passcode, stored.salt, 64);
    const expected = Buffer.from(stored.hash, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function claimOwnerPasscode(
  passcode: string,
  authFilePath: string
): {ok: true} | {ok: false; error: string} {
  const mode = getOwnerAuthMode(authFilePath);
  if (mode !== 'unclaimed') {
    return {
      ok: false,
      error: 'Owner passcode has already been claimed or configured on this server.',
    };
  }
  const trimmed = passcode.trim();
  if (trimmed.length < 6 || trimmed.length > 128) {
    return {
      ok: false,
      error: 'Owner passcode must be between 6 and 128 characters.',
    };
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(trimmed, salt, 64).toString('hex');
  const payload: StoredOwnerAuth = {
    salt,
    hash,
    claimedAt: new Date().toISOString(),
  };

  fs.mkdirSync(path.dirname(authFilePath), {recursive: true});
  try {
    // Atomic exclusive creation prevents race conditions during first-run claim
    fs.writeFileSync(authFilePath, JSON.stringify(payload, null, 2), {
      encoding: 'utf8',
      flag: 'wx',
    });
    return {ok: true};
  } catch {
    return {
      ok: false,
      error: 'Owner passcode was already claimed.',
    };
  }
}

export function issueOwnerToken(): {token: string; expiresAt: number} {
  const expiresAt = Date.now() + 1000 * 60 * 60 * 24 * 7; // 7 days
  const payloadB64 = Buffer.from(
    JSON.stringify({role: 'owner', exp: expiresAt}),
    'utf8'
  ).toString('base64url');
  const sigB64 = crypto
    .createHmac('sha256', getSessionSecret())
    .update(payloadB64)
    .digest('base64url');
  return {
    token: `${payloadB64}.${sigB64}`,
    expiresAt,
  };
}

export function verifyOwnerToken(token: string | undefined): boolean {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return false;

  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(payloadB64)
    .digest('base64url');

  const sigBuf = Buffer.from(sigB64, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length) return false;
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return false;

  try {
    const parsed = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8')
    ) as {role?: string; exp?: number};
    return parsed.role === 'owner' && typeof parsed.exp === 'number' && parsed.exp > Date.now();
  } catch {
    return false;
  }
}

export function extractBearerToken(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (!header || typeof header !== 'string') return undefined;
  if (!header.startsWith('Bearer ')) return undefined;
  return header.slice('Bearer '.length).trim();
}

export function createOwnerGuard() {
  return (req: Request, res: Response, next: NextFunction) => {
    const token = extractBearerToken(req);
    if (!verifyOwnerToken(token)) {
      res.status(401).json({
        error: 'Owner authentication required. Only the site owner can update data on this website.',
        code: 'OWNER_AUTH_REQUIRED',
      });
      return;
    }
    next();
  };
}

function isDisallowedIpAddress(ip: string): boolean {
  const normalized = ip.toLowerCase();
  // Strip IPv6-mapped IPv4 prefix if present
  const ipv4Candidate = normalized.startsWith('::ffff:')
    ? normalized.slice(7)
    : normalized;

  if (net.isIPv4(ipv4Candidate)) {
    const octets = ipv4Candidate.split('.').map(Number);
    if (octets.length !== 4 || octets.some((n) => Number.isNaN(n))) return true;
    const [a, b] = octets;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8 private
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private
    if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a >= 224) return true; // multicast/reserved
    return false;
  }

  if (net.isIPv6(normalized)) {
    if (normalized === '::' || normalized === '::1') return true;
    if (normalized.startsWith('fe80:') || normalized.startsWith('fec0:')) return true; // link/site local
    if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // unique local
    if (normalized.startsWith('ff')) return true; // multicast
    return false;
  }

  return true;
}

export function normalizePublicWebUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (
      !host ||
      host === 'localhost' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.endsWith('.localhost')
    ) {
      return null;
    }
    if (net.isIP(host) && isDisallowedIpAddress(host)) {
      return null;
    }
    return parsed.origin + (parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, ''));
  } catch {
    return null;
  }
}

export function sanitizePublicShareUrl(rawUrl: string): string | null {
  try {
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed.length > 500) return null;
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (
      !host ||
      !host.includes('.') ||
      host === 'localhost' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.endsWith('.localhost')
    ) {
      return null;
    }
    if (net.isIP(host) && isDisallowedIpAddress(host)) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export async function assertSafeFederationTarget(rawUrl: string): Promise<URL> {
  const normalized = normalizePublicWebUrl(rawUrl);
  if (!normalized) {
    throw new Error('Teammate website URL must be a valid public http(s) URL.');
  }
  const parsed = new URL(normalized);
  const host = parsed.hostname;
  if (net.isIP(host)) {
    if (isDisallowedIpAddress(host)) {
      throw new Error('Private or loopback IP addresses are not permitted.');
    }
    return parsed;
  }

  const records = await dns.lookup(host, {all: true});
  if (!records || records.length === 0) {
    throw new Error('Unable to resolve teammate website hostname.');
  }
  for (const rec of records) {
    if (isDisallowedIpAddress(rec.address)) {
      throw new Error('Teammate website resolves to a restricted network address.');
    }
  }
  return parsed;
}
