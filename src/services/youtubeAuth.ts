import {initializeApp, type FirebaseApp} from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  type Auth,
  type User,
} from 'firebase/auth';

function readEnv(key: string): string {
  const val = String((import.meta.env as Record<string, unknown>)[key] ?? '').trim();
  if (!val || val.startsWith('MY_')) return '';
  return val;
}

const firebaseConfig = {
  apiKey: readEnv('VITE_FIREBASE_API_KEY'),
  authDomain: readEnv('VITE_FIREBASE_AUTH_DOMAIN'),
  projectId: readEnv('VITE_FIREBASE_PROJECT_ID'),
  storageBucket: readEnv('VITE_FIREBASE_STORAGE_BUCKET'),
  messagingSenderId: readEnv('VITE_FIREBASE_MESSAGING_SENDER_ID'),
  appId: readEnv('VITE_FIREBASE_APP_ID'),
};

const configured = Boolean(
  firebaseConfig.apiKey &&
    firebaseConfig.authDomain &&
    firebaseConfig.projectId &&
    firebaseConfig.appId
);

let app: FirebaseApp | null = null;
let auth: Auth | null = null;

if (configured) {
  app = initializeApp(firebaseConfig);
  auth = getAuth(app);
}

export function isYouTubeAuthConfigured(): boolean {
  return Boolean(auth);
}

export const YOUTUBE_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
];

const provider = new GoogleAuthProvider();
for (const scope of YOUTUBE_SCOPES) {
  provider.addScope(scope);
}
provider.setCustomParameters({prompt: 'select_account'});

// Keep OAuth access token strictly in JS memory (never localStorage/sessionStorage)
let isSigningIn = false;
let cachedAccessToken: string | null = null;
let cachedUserInfo: {email: string | null; displayName: string | null} | null =
  null;

// Cache authorized-domain check so clicking Connect never flashes a popup that closes immediately
let cachedDomainAuthorized: boolean | null = null;
let domainCheckInFlight: Promise<boolean | null> | null = null;

function getCurrentHostname(): string {
  return typeof window !== 'undefined' && window.location.hostname
    ? window.location.hostname
    : '';
}

export function getYouTubeFirebaseProjectId(): string | null {
  return firebaseConfig.projectId || null;
}

export async function checkYouTubeDomainAuthorized(options?: {
  force?: boolean;
}): Promise<boolean | null> {
  if (!configured || !firebaseConfig.apiKey) return null;
  const host = getCurrentHostname();
  if (!host) return null;
  if (!options?.force && cachedDomainAuthorized !== null) {
    return cachedDomainAuthorized;
  }
  if (!options?.force && domainCheckInFlight) {
    return domainCheckInFlight;
  }

  const run = (async () => {
    try {
      const resp = await fetch(
        `https://identitytoolkit.googleapis.com/v1/projects?key=${encodeURIComponent(firebaseConfig.apiKey)}`
      );
      if (!resp.ok) return null;
      const data = (await resp.json()) as {authorizedDomains?: unknown};
      if (!Array.isArray(data.authorizedDomains)) return null;
      const allowed = data.authorizedDomains.some(
        (d) => typeof d === 'string' && d.toLowerCase() === host.toLowerCase()
      );
      cachedDomainAuthorized = allowed;
      return allowed;
    } catch {
      return null;
    } finally {
      domainCheckInFlight = null;
    }
  })();

  domainCheckInFlight = run;
  return run;
}

export function initYouTubeAuth(
  onSignedIn?: (user: User, accessToken: string | null) => void,
  onSignedOut?: () => void
) {
  if (!auth) {
    return () => {};
  }
  // Warm the authorized-domains check in the background so Connect avoids flashing a failing popup.
  void checkYouTubeDomainAuthorized();
  return onAuthStateChanged(auth, (user) => {
    if (user) {
      cachedUserInfo = {
        email: user.email,
        displayName: user.displayName,
      };
      if (cachedAccessToken) {
        onSignedIn?.(user, cachedAccessToken);
      } else if (!isSigningIn) {
        cachedAccessToken = null;
        onSignedIn?.(user, null);
      }
    } else {
      cachedAccessToken = null;
      cachedUserInfo = null;
      onSignedOut?.();
    }
  });
}

export class YouTubeUnauthorizedDomainError extends Error {
  readonly domain: string;
  readonly projectId: string | null;
  constructor(domain: string, projectId: string | null = null) {
    const projectLabel = projectId ? ` project "${projectId}"` : '';
    super(
      `This domain (${domain}) isn't authorized in Firebase${projectLabel} yet. Add "${domain}" under Authentication → Settings → Authorized domains, then click Re-check.`
    );
    this.name = 'YouTubeUnauthorizedDomainError';
    this.domain = domain;
    this.projectId = projectId;
  }
}

export async function signInForYouTube(): Promise<{
  user: User;
  accessToken: string;
}> {
  if (!auth) {
    throw new Error(
      'YouTube upload sign-in is not configured. Set VITE_FIREBASE_API_KEY, VITE_FIREBASE_AUTH_DOMAIN, VITE_FIREBASE_PROJECT_ID, and VITE_FIREBASE_APP_ID in Secrets, or paste a YouTube URL manually below.'
    );
  }
  // Synchronously fail before opening a popup if the prefetched check already confirmed this domain is blocked.
  if (cachedDomainAuthorized === false) {
    const host = getCurrentHostname() || 'this domain';
    throw new YouTubeUnauthorizedDomainError(host, firebaseConfig.projectId || null);
  }
  isSigningIn = true;
  try {
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Could not obtain a YouTube OAuth access token from Google.');
    }
    cachedDomainAuthorized = true;
    cachedAccessToken = credential.accessToken;
    cachedUserInfo = {
      email: result.user.email,
      displayName: result.user.displayName,
    };
    return {user: result.user, accessToken: cachedAccessToken};
  } catch (err) {
    const code =
      err && typeof err === 'object' && 'code' in err
        ? String((err as {code?: unknown}).code ?? '')
        : '';
    if (code === 'auth/unauthorized-domain') {
      cachedDomainAuthorized = false;
      const host = getCurrentHostname() || 'this domain';
      throw new YouTubeUnauthorizedDomainError(host, firebaseConfig.projectId || null);
    }
    if (code === 'auth/popup-blocked') {
      throw new Error(
        'Your browser blocked the Google sign-in window. Please allow sign-in windows for this site and click Connect again.'
      );
    }
    if (
      code === 'auth/popup-closed-by-user' ||
      code === 'auth/cancelled-popup-request'
    ) {
      throw new Error(
        'Google sign-in closed before finishing. If it closed immediately, verify this domain is added in Firebase Authentication → Settings → Authorized domains and Google sign-in is allowed.'
      );
    }
    throw err;
  } finally {
    isSigningIn = false;
  }
}

export function getYouTubeAccessToken(): string | null {
  return cachedAccessToken;
}

export function getYouTubeUserInfo(): {
  email: string | null;
  displayName: string | null;
} | null {
  return cachedUserInfo;
}

export async function signOutYouTube(): Promise<void> {
  if (auth) {
    await auth.signOut();
  }
  cachedAccessToken = null;
  cachedUserInfo = null;
}

export class YouTubeAuthExpiredError extends Error {
  constructor(
    message = 'Your Google sign-in session expired (tokens last ~1 hour). Please reconnect Google / YouTube and try again.'
  ) {
    super(message);
    this.name = 'YouTubeAuthExpiredError';
  }
}

function parseYouTubeApiError(status: number, rawText: string, actionLabel: string): Error {
  let detail = '';
  let reason = '';
  try {
    const parsed = JSON.parse(rawText) as {
      error?: {
        message?: string;
        errors?: Array<{reason?: string; message?: string}>;
      };
    };
    detail = parsed.error?.message?.trim() ?? '';
    reason = parsed.error?.errors?.[0]?.reason?.trim() ?? '';
  } catch {
    detail = rawText.trim().slice(0, 200);
  }

  if (status === 401 || reason === 'authError' || /invalid credentials|unauthenticated/i.test(detail)) {
    cachedAccessToken = null;
    return new YouTubeAuthExpiredError();
  }
  if (status === 403 && reason === 'quotaExceeded') {
    return new Error('YouTube daily upload quota exceeded for this Google project. Try again later or upload manually.');
  }
  if (status === 403 && /forbidden|insufficient/i.test(reason + ' ' + detail)) {
    return new Error(
      detail
        ? `YouTube permission denied: ${detail}`
        : 'YouTube permission denied. Reconnect Google and allow YouTube upload access.'
    );
  }
  return new Error(
    detail
      ? `${actionLabel} failed (${status}): ${detail}`
      : `${actionLabel} failed (HTTP ${status}).`
  );
}

export interface YouTubeUploadOptions {
  accessToken: string;
  videoBlob: Blob;
  title: string;
  description: string;
  privacyStatus: 'unlisted' | 'public' | 'private';
  tags?: string[];
  thumbnailBlob?: Blob | null;
  onProgress?: (pct: number) => void;
  signal?: AbortSignal;
}

export const MAX_YOUTUBE_THUMBNAIL_BYTES = 2 * 1024 * 1024;

export interface PreparedYouTubeThumbnail {
  blob: Blob;
  compressed: boolean;
  originalBytes: number;
}

/**
 * Automatically resizes and JPEG-compresses oversized (>2 MB) or non-JPEG/PNG
 * images so custom YouTube thumbnails fit within YouTube's 2 MB limit.
 */
export async function compressYouTubeThumbnail(
  input: Blob
): Promise<PreparedYouTubeThumbnail> {
  const originalBytes = input.size;
  const isSupportedDirect =
    (input.type === 'image/jpeg' || input.type === 'image/png') &&
    input.size <= MAX_YOUTUBE_THUMBNAIL_BYTES;
  if (isSupportedDirect) {
    return {blob: input, compressed: false, originalBytes};
  }
  if (typeof document === 'undefined') {
    return {blob: input, compressed: false, originalBytes};
  }

  const objectUrl = URL.createObjectURL(input);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode thumbnail image.'));
      el.src = objectUrl;
    });

    const natW = img.naturalWidth || 1280;
    const natH = img.naturalHeight || 720;
    const dimensionTargets = [
      {maxW: 1280, maxH: 720},
      {maxW: 960, maxH: 540},
      {maxW: 640, maxH: 360},
    ];
    const qualities = [0.86, 0.76, 0.64, 0.52, 0.4];

    for (const target of dimensionTargets) {
      const scale = Math.min(1, target.maxW / natW, target.maxH / natH);
      const outW = Math.max(1, Math.round(natW * scale));
      const outH = Math.max(1, Math.round(natH * scale));
      const canvas = document.createElement('canvas');
      canvas.width = outW;
      canvas.height = outH;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        return {blob: input, compressed: false, originalBytes};
      }
      ctx.fillStyle = '#0F172A';
      ctx.fillRect(0, 0, outW, outH);
      ctx.drawImage(img, 0, 0, outW, outH);

      for (const quality of qualities) {
        const blob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob((b) => resolve(b), 'image/jpeg', quality)
        );
        if (blob && blob.size <= MAX_YOUTUBE_THUMBNAIL_BYTES) {
          return {blob, compressed: true, originalBytes};
        }
      }
    }

    return {blob: input, compressed: false, originalBytes};
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function uploadVideoToYouTube({
  accessToken,
  videoBlob,
  title,
  description,
  privacyStatus,
  tags,
  thumbnailBlob,
  onProgress,
  signal,
}: YouTubeUploadOptions): Promise<{
  videoId: string;
  youtubeUrl: string;
  title: string;
  thumbnailWarning?: string;
}> {
  if (signal?.aborted) {
    throw new DOMException('YouTube upload canceled.', 'AbortError');
  }

  const cleanTags =
    tags && tags.length > 0
      ? tags.map((t) => t.trim()).filter(Boolean).slice(0, 15)
      : ['Weekend Pulse', 'GPS Track', 'Outdoor Activity'];
  const cleanDescription = description
    .replace(/\r\n/g, '\n')
    .replace(/</g, '‹')
    .replace(/>/g, '›')
    .trim()
    .slice(0, 4500);
  const metadata = {
    snippet: {
      title: title.slice(0, 100),
      description: cleanDescription,
      tags: cleanTags,
      categoryId: '17', // Sports
    },
    status: {
      privacyStatus,
      selfDeclaredMadeForKids: false,
    },
  };

  onProgress?.(5);

  // Step 1: Initiate resumable upload session
  const initRes = await fetch(
    'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Length': String(videoBlob.size),
        'X-Upload-Content-Type': videoBlob.type || 'video/webm',
      },
      body: JSON.stringify(metadata),
      signal,
    }
  );

  if (!initRes.ok) {
    const errText = await initRes.text();
    throw parseYouTubeApiError(initRes.status, errText, 'YouTube upload setup');
  }

  const uploadLocation = initRes.headers.get('location');
  if (!uploadLocation) {
    throw new Error('YouTube did not return a resumable upload location header.');
  }

  // Step 2: Upload the binary video blob with XMLHttpRequest for real byte progress & cancellation
  const uploaded = await new Promise<{id: string}>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const handleAbort = () => {
      try {
        xhr.abort();
      } catch {
        // ignore
      }
      reject(new DOMException('YouTube upload canceled.', 'AbortError'));
    };

    const cleanup = () => {
      signal?.removeEventListener('abort', handleAbort);
    };

    if (signal?.aborted) {
      handleAbort();
      return;
    }
    signal?.addEventListener('abort', handleAbort, {once: true});

    xhr.open('PUT', uploadLocation, true);
    xhr.setRequestHeader('Content-Type', videoBlob.type || 'video/webm');

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable && evt.total > 0) {
        const pct = Math.min(98, Math.round(10 + (evt.loaded / evt.total) * 88));
        onProgress?.(pct);
      }
    };

    xhr.onload = () => {
      cleanup();
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const parsed = JSON.parse(xhr.responseText) as {id?: string};
          if (parsed.id) {
            onProgress?.(100);
            resolve({id: parsed.id});
          } else {
            reject(new Error('YouTube response missing video id.'));
          }
        } catch {
          reject(new Error('Unable to parse YouTube upload response.'));
        }
      } else {
        reject(parseYouTubeApiError(xhr.status, xhr.responseText, 'YouTube video upload'));
      }
    };

    xhr.onerror = () => {
      cleanup();
      reject(new Error('Network error while uploading video to YouTube.'));
    };
    xhr.onabort = () => {
      cleanup();
      reject(new DOMException('YouTube upload canceled.', 'AbortError'));
    };
    xhr.send(videoBlob);
  });

  let thumbnailWarning: string | undefined;
  if (thumbnailBlob) {
    let uploadThumb = thumbnailBlob;
    if (uploadThumb.size > MAX_YOUTUBE_THUMBNAIL_BYTES) {
      try {
        const prepared = await compressYouTubeThumbnail(uploadThumb);
        if (prepared.blob.size <= MAX_YOUTUBE_THUMBNAIL_BYTES) {
          uploadThumb = prepared.blob;
        }
      } catch {
        // Fall through to size guard below
      }
    }

    if (uploadThumb.size > MAX_YOUTUBE_THUMBNAIL_BYTES) {
      const sizeMb = (uploadThumb.size / (1024 * 1024)).toFixed(1);
      thumbnailWarning = `Video uploaded, but custom thumbnail (${sizeMb} MB) could not be compressed under YouTube's 2 MB limit and was skipped.`;
    } else {
      try {
        const thumbRes = await fetch(
          `https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(
            uploaded.id
          )}`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': uploadThumb.type || 'image/jpeg',
            },
            body: uploadThumb,
            signal,
          }
        );
        if (!thumbRes.ok) {
          thumbnailWarning =
            thumbRes.status === 403
              ? 'Video uploaded, but custom thumbnails require a verified YouTube channel.'
              : `Video uploaded, but setting the custom thumbnail failed (HTTP ${thumbRes.status}).`;
        }
      } catch {
        // Custom thumbnails require a verified YouTube channel; keep uploaded video intact
        thumbnailWarning = 'Video uploaded, but the custom thumbnail could not be applied.';
      }
    }
  }

  return {
    videoId: uploaded.id,
    youtubeUrl: `https://www.youtube.com/watch?v=${uploaded.id}`,
    title,
    ...(thumbnailWarning ? {thumbnailWarning} : {}),
  };
}
