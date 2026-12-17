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

export function initYouTubeAuth(
  onSignedIn?: (user: User, accessToken: string | null) => void,
  onSignedOut?: () => void
) {
  if (!auth) {
    return () => {};
  }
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

export async function signInForYouTube(): Promise<{
  user: User;
  accessToken: string;
}> {
  if (!auth) {
    throw new Error(
      'YouTube upload sign-in is not configured. Set VITE_FIREBASE_API_KEY, VITE_FIREBASE_AUTH_DOMAIN, VITE_FIREBASE_PROJECT_ID, and VITE_FIREBASE_APP_ID in Secrets, or paste a YouTube URL manually below.'
    );
  }
  isSigningIn = true;
  try {
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Could not obtain a YouTube OAuth access token from Google.');
    }
    cachedAccessToken = credential.accessToken;
    cachedUserInfo = {
      email: result.user.email,
      displayName: result.user.displayName,
    };
    return {user: result.user, accessToken: cachedAccessToken};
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

export interface YouTubeUploadOptions {
  accessToken: string;
  videoBlob: Blob;
  title: string;
  description: string;
  privacyStatus: 'unlisted' | 'public' | 'private';
  tags?: string[];
  thumbnailBlob?: Blob | null;
  onProgress?: (pct: number) => void;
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
}: YouTubeUploadOptions): Promise<{
  videoId: string;
  youtubeUrl: string;
  title: string;
}> {
  const cleanTags =
    tags && tags.length > 0
      ? tags.map((t) => t.trim()).filter(Boolean).slice(0, 15)
      : ['Weekend Pulse', 'GPS Track', 'Outdoor Activity'];
  const metadata = {
    snippet: {
      title: title.slice(0, 100),
      description: description.slice(0, 4500),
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
    }
  );

  if (!initRes.ok) {
    const errText = await initRes.text();
    throw new Error(`YouTube upload initialization failed (${initRes.status}): ${errText}`);
  }

  const uploadLocation = initRes.headers.get('location');
  if (!uploadLocation) {
    throw new Error('YouTube did not return a resumable upload location header.');
  }

  // Step 2: Upload the binary video blob with XMLHttpRequest for real byte progress
  const uploaded = await new Promise<{id: string}>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', uploadLocation, true);
    xhr.setRequestHeader('Content-Type', videoBlob.type || 'video/webm');

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable && evt.total > 0) {
        const pct = Math.min(98, Math.round(10 + (evt.loaded / evt.total) * 88));
        onProgress?.(pct);
      }
    };

    xhr.onload = () => {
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
        reject(new Error(`YouTube video upload failed (${xhr.status}): ${xhr.responseText}`));
      }
    };

    xhr.onerror = () => reject(new Error('Network error while uploading video to YouTube.'));
    xhr.send(videoBlob);
  });

  if (thumbnailBlob) {
    try {
      await fetch(
        `https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(
          uploaded.id
        )}`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': thumbnailBlob.type || 'image/jpeg',
          },
          body: thumbnailBlob,
        }
      );
    } catch {
      // Custom thumbnails require a verified YouTube channel; skip gracefully if restricted
    }
  }

  return {
    videoId: uploaded.id,
    youtubeUrl: `https://www.youtube.com/watch?v=${uploaded.id}`,
    title,
  };
}
