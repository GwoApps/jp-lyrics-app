'use client';

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

export type SpotifyLoginStatus = {
  connected: boolean;
  display_name?: string;
};

export type CurrentUser = {
  email: string;
  name: string;
  isAdmin: boolean;
};

export type AuthSession = {
  user: CurrentUser | null;
  spotify: SpotifyLoginStatus;
};

const CACHE_KEY = 'jplrc:auth-session:v1';
const SESSION_EVENT = 'jplrc:auth-session-updated';
let refreshInFlight: Promise<AuthSession> | null = null;

function isSession(value: unknown): value is AuthSession {
  if (!value || typeof value !== 'object') return false;
  const session = value as Partial<AuthSession>;
  if (!session.spotify || typeof session.spotify.connected !== 'boolean') return false;
  if (session.user === null) return true;
  return !!session.user
    && typeof session.user.email === 'string'
    && typeof session.user.name === 'string'
    && typeof session.user.isAdmin === 'boolean';
}

export function getCachedAuthSession(): AuthSession | null {
  if (typeof window === 'undefined') return null;
  try {
    const cached: unknown = JSON.parse(sessionStorage.getItem(CACHE_KEY) || 'null');
    return isSession(cached) ? cached : null;
  } catch {
    return null;
  }
}

function sessionsEqual(a: AuthSession | null, b: AuthSession) {
  return a?.user?.email === b.user?.email
    && a?.user?.name === b.user?.name
    && a?.user?.isAdmin === b.user?.isAdmin
    && a?.spotify.connected === b.spotify.connected
    && a?.spotify.display_name === b.spotify.display_name;
}

export function setCachedAuthSession(session: AuthSession) {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.setItem(CACHE_KEY, JSON.stringify(session));
  } catch {}
  window.dispatchEvent(new CustomEvent<AuthSession>(SESSION_EVENT, { detail: session }));
}

/**
 * Always revalidates both server-side login signals. Cached data is only used as
 * immediate UI state; every page entry still asks the server for the current truth.
 */
export function refreshAuthSession(): Promise<AuthSession> {
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = Promise.all([
    fetch('/api/me', { cache: 'no-store' }),
    fetch('/api/spotify/status', { cache: 'no-store' }),
  ])
    .then(async ([meResponse, spotifyResponse]) => {
      if (!meResponse.ok || !spotifyResponse.ok) throw new Error('auth_status_unavailable');
      const [me, spotify] = await Promise.all([meResponse.json(), spotifyResponse.json()]);
      const session: AuthSession = {
        user: me.authenticated
          ? { email: String(me.email || ''), name: String(me.name || ''), isAdmin: me.isAdmin === true }
          : null,
        spotify: {
          connected: spotify.connected === true,
          ...(typeof spotify.display_name === 'string' ? { display_name: spotify.display_name } : {}),
        },
      };
      setCachedAuthSession(session);
      return session;
    })
    .finally(() => { refreshInFlight = null; });

  return refreshInFlight;
}

/** Nothing ever changes, so React re-reads the snapshot once, after hydration. */
const subscribeHydrated = () => () => {};

export function useAuthSession() {
  // The session cache lives in sessionStorage, which the server cannot see.
  // Reading it during the hydration render would give the client extra nav
  // entries the server never produced, so React throws the markup away and
  // re-renders — the mismatch behind issue #419's follow-up. It is read on the
  // first post-hydration render instead, exactly like a fresh fetch would be.
  const hydrated = useSyncExternalStore(subscribeHydrated, () => true, () => false);
  const [session, setSession] = useState<AuthSession | null>(null);
  const cached = hydrated ? getCachedAuthSession() : null;
  const resolved = session ?? cached;

  useEffect(() => {
    const sync = (event: Event) => {
      const next = (event as CustomEvent<AuthSession>).detail;
      if (isSession(next)) setSession((previous) => sessionsEqual(previous, next) ? previous : next);
    };
    window.addEventListener(SESSION_EVENT, sync);
    refreshAuthSession()
      .then((next) => setSession((previous) => sessionsEqual(previous, next) ? previous : next))
      .catch(() => {
        // A transient network error must not turn a known cached login state into a false logout.
        // With no cache at all (e.g. an offline cold start), staying `null` means every
        // consumer reads "still loading" forever — settle on the same disconnected
        // session the homepage CTA uses when its status request fails.
        if (!getCachedAuthSession()) {
          setSession((previous) => previous ?? { user: null, spotify: { connected: false } });
        }
      });
    return () => window.removeEventListener(SESSION_EVENT, sync);
  }, []);

  const updateSession = useCallback((next: AuthSession) => {
    setCachedAuthSession(next);
    setSession((previous) => sessionsEqual(previous, next) ? previous : next);
  }, []);

  return { session: resolved, updateSession };
}
