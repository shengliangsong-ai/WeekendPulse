import type {OwnerAuthStatus} from '../types/cycling';

// Keep owner Bearer session token strictly in JS memory (never localStorage/sessionStorage)
let ownerToken: string | null = null;

export function getOwnerToken(): string | null {
  return ownerToken;
}

export function clearOwnerToken(): void {
  ownerToken = null;
}

export function setOwnerToken(token: string | null): void {
  ownerToken = token;
}

export async function fetchOwnerAuthStatus(): Promise<OwnerAuthStatus> {
  const headers: Record<string, string> = {};
  if (ownerToken) {
    headers.Authorization = `Bearer ${ownerToken}`;
  }
  const res = await fetch('/api/owner/status', {headers});
  if (!res.ok) {
    return {mode: 'unclaimed', authenticated: false};
  }
  return (await res.json()) as OwnerAuthStatus;
}

export async function claimOwnerPasscode(passcode: string): Promise<OwnerAuthStatus> {
  const res = await fetch('/api/owner/claim', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({passcode}),
  });
  const data = (await res.json()) as {
    token?: string;
    mode?: 'claimed';
    authenticated?: boolean;
    error?: string;
  };
  if (!res.ok || !data.token) {
    throw new Error(data.error ?? 'Could not claim owner passcode.');
  }
  ownerToken = data.token;
  return {mode: 'claimed', authenticated: true};
}

export async function loginOwnerPasscode(passcode: string): Promise<OwnerAuthStatus> {
  const res = await fetch('/api/owner/login', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({passcode}),
  });
  const data = (await res.json()) as {
    token?: string;
    mode?: 'env' | 'claimed';
    authenticated?: boolean;
    error?: string;
  };
  if (!res.ok || !data.token) {
    throw new Error(data.error ?? 'Incorrect owner passcode.');
  }
  ownerToken = data.token;
  return {mode: data.mode ?? 'claimed', authenticated: true};
}

export function buildOwnerHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {...extra};
  if (ownerToken) {
    headers.Authorization = `Bearer ${ownerToken}`;
  }
  return headers;
}

export class OwnerAuthRequiredError extends Error {
  constructor(message = 'Owner sign-in required to update data on this website.') {
    super(message);
    this.name = 'OwnerAuthRequiredError';
  }
}

export async function ownerFetch(
  input: string,
  init: RequestInit = {}
): Promise<Response> {
  const existingHeaders =
    init.headers instanceof Headers
      ? Object.fromEntries(init.headers.entries())
      : (init.headers as Record<string, string> | undefined);

  const res = await fetch(input, {
    ...init,
    headers: buildOwnerHeaders(existingHeaders),
  });

  if (res.status === 401) {
    throw new OwnerAuthRequiredError();
  }
  return res;
}
