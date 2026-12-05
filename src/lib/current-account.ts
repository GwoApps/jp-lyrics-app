'use client';

import { ANONYMOUS_IDENTITY, OFFLINE_IDENTITY_HEADER } from './offline-identity';

export type CurrentUser = {
  email: string;
  name: string;
  isAdmin: boolean;
};

type CurrentAccount = {
  user: CurrentUser | null;
  offlineIdentity: string | null;
};

// Document-local only: neither offline consumers nor late mounts need a
// second request just to read the identity from a completed revalidation.
let account: CurrentAccount | null = null;
let inFlight: Promise<CurrentAccount> | null = null;
const listeners = new Set<() => void>();

export function getCurrentAccount() {
  return account;
}

export function subscribeCurrentAccount(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function publish(next: CurrentAccount | null) {
  account = next;
  for (const listener of listeners) listener();
}

export function refreshCurrentAccount(): Promise<CurrentAccount> {
  if (inFlight) return inFlight;
  const request = fetch('/api/me', { cache: 'no-store' })
    .then(async (response) => {
      if (!response.ok) throw new Error('account_status_unavailable');
      const me = await response.json();
      if (inFlight !== request) throw new Error('account_refresh_superseded');
      if (typeof me?.authenticated !== 'boolean') throw new Error('invalid_account_status');
      const result = {
        user: me.authenticated
          ? { email: String(me.email || ''), name: String(me.name || ''), isAdmin: me.isAdmin === true }
          : null,
        offlineIdentity: response.headers.get(OFFLINE_IDENTITY_HEADER),
      };
      publish(result);
      return result;
    })
    .catch((error: unknown) => {
      if (inFlight === request) publish(null);
      throw error;
    })
    .finally(() => { if (inFlight === request) inFlight = null; });
  inFlight = request;
  return request;
}

/** Only after the server confirms logout and clears the session cookie. */
export function setSignedOutAccount() {
  inFlight = null;
  publish({ user: null, offlineIdentity: ANONYMOUS_IDENTITY });
}
