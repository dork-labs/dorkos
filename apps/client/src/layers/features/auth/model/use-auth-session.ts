/**
 * Auth session + credential hooks — the public surface for reading the current
 * session and running sign-in / sign-up / sign-out against the {@link AuthClient}.
 *
 * No component imports the auth client directly; these hooks are the seam. Each
 * mutation hook surfaces a typed {@link AuthError} (including `retryAfter` for
 * rate-limit copy) rather than throwing, and keeps the app-wide auth-required
 * signal + TanStack Query cache coherent on success.
 *
 * @module features/auth/model/use-auth-session
 */
import { useCallback, useEffect, useState } from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import {
  bootCacheSignInCheck,
  forgetBootCacheOnSignOut,
  resumeBootCacheAfterSignIn,
  invalidateCommunityAuthority,
  isStreamOwnedQuery,
  setAuthRequired,
} from '@/layers/shared/lib';
import { useAuthClient } from './auth-client-context';
import type { AuthError, AuthSession, AuthUser } from './auth-client';
import { confirmItsYou } from './confirm-its-you';
import { runPasskeyCheck } from '../lib/passkey-ceremony';

/**
 * Everything a sign-in or sign-out may safely re-read.
 *
 * Signing in or out changes who the server thinks you are, so nearly every
 * cached answer is suspect and a whole-cache sweep is the honest response. The
 * exception is a cache kept current by a durable subscription of its own: those
 * resume from a cursor and are gap-free, so re-reading one replaces live state
 * with a page the server happens to return and loses whatever the socket
 * delivered while the read was in flight. See {@link isStreamOwnedQuery}.
 *
 * @param query - Any query the cache holds.
 */
function refetchableOnAuthChange(query: { meta?: Record<string, unknown> }): boolean {
  return !isStreamOwnedQuery(query);
}

function invalidateProtectedCommunityState(queryClient: QueryClient): void {
  invalidateCommunityAuthority();
  void queryClient.cancelQueries({ queryKey: ['communities'] });
  queryClient.removeQueries({ queryKey: ['communities'] });
}

/** Publish a completed sign-out only after forgetting protected browser state. */
function completeSignOut(queryClient: QueryClient): void {
  invalidateProtectedCommunityState(queryClient);
  forgetBootCacheOnSignOut(queryClient);
  queryClient.setQueryData<AuthSession | null>(authSessionKey, null);
}

/** TanStack Query key for the current auth session. */
export const authSessionKey = ['auth', 'session'] as const;

/** Read the current auth session (`null` when signed out). Cached via TanStack Query. */
export function useAuthSession() {
  const client = useAuthClient();
  const queryClient = useQueryClient();
  return useQuery<AuthSession | null>({
    queryKey: authSessionKey,
    queryFn: async () => {
      const confirmSignIn = bootCacheSignInCheck(queryClient);
      const { data } = await client.getSession();
      if (data) confirmSignIn(data.session.publicComputer === true);
      return data ?? null;
    },
    staleTime: 30_000,
  });
}

/** Outcome of a credential mutation — lets callers branch on the error synchronously. */
export type AuthActionResult = { ok: true } | { ok: false; error: AuthError };

/** State + trigger returned by the credential mutation hooks. */
interface AuthActionState<Args extends unknown[]> {
  run: (...args: Args) => Promise<AuthActionResult>;
  isPending: boolean;
  error: AuthError | null;
  reset: () => void;
}

/**
 * Sign in with email + password. On success clears the auth-required signal and
 * refetches session + config so gated data reloads behind the (now valid) cookie.
 */
export function useSignIn(): AuthActionState<[email: string, password: string, totpCode?: string]> {
  const client = useAuthClient();
  const queryClient = useQueryClient();
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<AuthError | null>(null);

  const run = useCallback(
    async (email: string, password: string, totpCode?: string): Promise<AuthActionResult> => {
      setIsPending(true);
      setError(null);
      invalidateProtectedCommunityState(queryClient);
      // From another device, once the owner has a second factor, the
      // authenticator code rides with the password (DOR-3647); the server
      // reads it before the password is checked.
      const { error: err } = await client.signIn.email({
        email,
        password,
        ...(totpCode ? ({ totpCode } as Record<string, string>) : {}),
      });
      if (err) {
        setIsPending(false);
        setError(err);
        return { ok: false, error: err };
      }
      // The same password proves it is them at this computer, so nothing
      // after a sign-in asks again (DOR-3330). Best effort: elsewhere it is
      // refused and changes nothing.
      await confirmItsYou(password);
      setIsPending(false);
      resumeBootCacheAfterSignIn(queryClient);
      setAuthRequired(false);
      await queryClient.invalidateQueries({ predicate: refetchableOnAuthChange });
      return { ok: true };
    },
    [client, queryClient]
  );

  return { run, isPending, error, reset: () => setError(null) };
}

/**
 * Sign the owner in with a passkey, no password (DOR-3647). Runs the passkey
 * check the server asks for in this browser.
 */
export function usePasskeySignIn(): AuthActionState<[]> {
  const queryClient = useQueryClient();
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<AuthError | null>(null);

  const run = useCallback(async (): Promise<AuthActionResult> => {
    setIsPending(true);
    setError(null);
    const fail = (message: string): AuthActionResult => {
      const err: AuthError = { message, status: 401 };
      setIsPending(false);
      setError(err);
      return { ok: false, error: err };
    };
    try {
      invalidateProtectedCommunityState(queryClient);
      const asked = await postSignIn('/owner-sign-in/passkey/options', {});
      if (!asked.ok) return fail('No passkey for this address. Use your authenticator app.');
      const response = await runPasskeyCheck(asked.body.options);
      const done = await postSignIn('/owner-sign-in/passkey/finish', { response });
      if (!done.ok) return fail('The passkey didn’t go through. Try again.');
    } catch {
      return fail('The passkey didn’t go through. Try again.');
    }
    setIsPending(false);
    resumeBootCacheAfterSignIn(queryClient);
    setAuthRequired(false);
    await queryClient.invalidateQueries({ predicate: refetchableOnAuthChange });
    return { ok: true };
  }, [queryClient]);

  return { run, isPending, error, reset: () => setError(null) };
}

/** Where a network sign-in by code stands (DOR-4744). */
export type NetworkCodeSignInStep = 'idle' | 'asking' | 'waiting' | 'signing-in';

/** What {@link useNetworkCodeSignIn} hands the screen. */
export interface NetworkCodeSignIn {
  readonly step: NetworkCodeSignInStep;
  /** The short code this device shows, to match on the computer. */
  readonly matchCode: string | null;
  /** What the computer calls this device ("Safari on iPhone"). */
  readonly deviceName: string | null;
  /** A sentence to show, when the last call did not work. */
  readonly error: string | null;
  /** Ask the computer DorkOS runs on to approve this device. */
  ask(): Promise<void>;
  /** Type the code it showed. */
  finish(code: string): Promise<boolean>;
  /** Start again, dropping the request. */
  reset(): void;
}

/** POST JSON to a sign-in route and read its answer. */
async function postSignIn(
  path: string,
  body: Record<string, unknown>
): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> {
  const res = await fetch(`/api${path}`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const parsed = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, status: res.status, body: parsed };
}

/**
 * Sign this device in over the network: ask the computer DorkOS runs on, then type
 * the one-time code the owner sees there after approving (DOR-4744). A network sign-in
 * takes no password.
 */
export function useNetworkCodeSignIn(): NetworkCodeSignIn {
  const queryClient = useQueryClient();
  const [step, setStep] = useState<NetworkCodeSignInStep>('idle');
  const [error, setError] = useState<string | null>(null);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [matchCode, setMatchCode] = useState<string | null>(null);
  const [deviceName, setDeviceName] = useState<string | null>(null);

  const ask = useCallback(async () => {
    setStep('asking');
    setError(null);
    const res = await postSignIn('/network-sign-in/start', {}).catch(() => null);
    if (!res?.ok || typeof res.body.requestId !== 'string') {
      setStep('idle');
      setError(
        res?.status === 429
          ? 'Too many sign-in requests. Try again in a few minutes.'
          : 'Couldn’t reach the computer. Check you’re on the same network or VPN.'
      );
      return;
    }
    setRequestId(res.body.requestId);
    setMatchCode(typeof res.body.matchCode === 'string' ? res.body.matchCode : null);
    setDeviceName(typeof res.body.deviceName === 'string' ? res.body.deviceName : null);
    setStep('waiting');
  }, []);

  const finish = useCallback(
    async (code: string) => {
      if (!requestId) return false;
      setStep('signing-in');
      setError(null);
      invalidateProtectedCommunityState(queryClient);
      const res = await postSignIn('/network-sign-in/finish', { requestId, code }).catch(
        () => null
      );
      if (!res?.ok) {
        const tooMany = res?.status === 429;
        setStep(tooMany ? 'idle' : 'waiting');
        if (tooMany) setRequestId(null);
        setError(
          tooMany
            ? 'Too many tries. Ask for a new code.'
            : 'That code didn’t match. Check it and try again.'
        );
        return false;
      }
      resumeBootCacheAfterSignIn(queryClient);
      setAuthRequired(false);
      await queryClient.invalidateQueries({ predicate: refetchableOnAuthChange });
      return true;
    },
    [queryClient, requestId]
  );

  const reset = useCallback(() => {
    setRequestId(null);
    setMatchCode(null);
    setDeviceName(null);
    setError(null);
    setStep('idle');
  }, []);

  return { step, matchCode, deviceName, error, ask, finish, reset };
}

/** The query parameter a failed DorkOS sign-in comes back with. */
export const DORKOS_SIGN_IN_FAILED = 'dorkos-sign-in';

/**
 * The cookie that asks the server for a public-computer sign-in, read once at
 * the end of the sign-in (`apps/server/src/services/core/hub/public-computer.ts`).
 */
const PUBLIC_COMPUTER_MARKER = '__Host-dorkos-public-computer';

/** Ask the server for a public-computer sign-in, or stop asking. */
function askForPublicComputer(ask: boolean): void {
  document.cookie = ask
    ? `${PUBLIC_COMPUTER_MARKER}=1; Path=/; Max-Age=600; Secure; SameSite=Lax`
    : `${PUBLIC_COMPUTER_MARKER}=; Path=/; Max-Age=0; Secure; SameSite=Lax`;
}

/**
 * Sign in with a DorkOS account, on a person's own DorkOS in the cloud: asks
 * the server where to send the browser, then goes there. The DorkOS account
 * page sends the person back to the page they were on, signed in, or with
 * {@link DORKOS_SIGN_IN_FAILED} set when the sign-in was refused. On a shared
 * or public computer the session ends with the browser and when idle.
 */
export function useContinueWithDorkOS(): AuthActionState<[publicComputer?: boolean]> {
  const client = useAuthClient();
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<AuthError | null>(null);

  const run = useCallback(
    async (publicComputer = false): Promise<AuthActionResult> => {
      setIsPending(true);
      setError(null);
      askForPublicComputer(publicComputer);
      const here = new URL(window.location.href);
      here.searchParams.delete(DORKOS_SIGN_IN_FAILED);
      here.searchParams.delete('error');
      const back = `${here.pathname}${here.search}${here.hash}`;
      const failed = new URL(back, window.location.origin);
      failed.searchParams.set(DORKOS_SIGN_IN_FAILED, 'failed');
      const { data, error: err } = await client.signIn.social({
        provider: 'dorkos',
        callbackURL: back,
        errorCallbackURL: `${failed.pathname}${failed.search}`,
      });
      if (err || !data?.url) {
        const refused = err ?? { message: 'No sign-in address came back.', status: 0 };
        setIsPending(false);
        setError(refused);
        return { ok: false, error: refused };
      }
      window.location.assign(data.url);
      return { ok: true };
    },
    [client]
  );

  return { run, isPending, error, reset: () => setError(null) };
}

/**
 * Create the owner account (first-run sign-up). On success clears the
 * auth-required signal and refetches session state.
 */
export function useSignUp(): AuthActionState<
  [email: string, password: string, name: string, setupCode?: string]
> {
  const client = useAuthClient();
  const queryClient = useQueryClient();
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<AuthError | null>(null);

  const run = useCallback(
    async (
      email: string,
      password: string,
      name: string,
      setupCode?: string
    ): Promise<AuthActionResult> => {
      setIsPending(true);
      setError(null);
      invalidateProtectedCommunityState(queryClient);
      const { error: err } = await client.signUp.email(
        { email, password, name },
        setupCode ? { setupCode } : undefined
      );
      if (err) {
        setIsPending(false);
        setError(err);
        return { ok: false, error: err };
      }
      // The new owner's password proves it is them at this computer, so the
      // first chat after setup asks nothing more (DOR-3330).
      await confirmItsYou(password);
      setIsPending(false);
      resumeBootCacheAfterSignIn(queryClient);
      setAuthRequired(false);
      await queryClient.invalidateQueries({ queryKey: authSessionKey });
      return { ok: true };
    },
    [client, queryClient]
  );

  return { run, isPending, error, reset: () => setError(null) };
}

/** Sign out; clears the cached session so the guard re-evaluates (login enabled → login screen). */
export function useSignOut(): AuthActionState<[]> {
  const client = useAuthClient();
  const queryClient = useQueryClient();
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<AuthError | null>(null);

  const run = useCallback(async (): Promise<AuthActionResult> => {
    setIsPending(true);
    setError(null);
    invalidateProtectedCommunityState(queryClient);
    const { error: err } = await client.signOut();
    setIsPending(false);
    if (err) {
      setError(err);
      return { ok: false, error: err };
    }
    completeSignOut(queryClient);
    await queryClient.invalidateQueries({ predicate: refetchableOnAuthChange });
    return { ok: true };
  }, [client, queryClient]);

  return { run, isPending, error, reset: () => setError(null) };
}

/** The signed-in user, or `null` — a thin read over {@link useAuthSession}. */
export function useCurrentUser(): AuthUser | null {
  const { data } = useAuthSession();
  return data?.user ?? null;
}

/** How long a public-computer session may sit idle before it is signed out. */
export const PUBLIC_COMPUTER_IDLE_MS = 30 * 60 * 1000;

/** What counts as someone using the page. */
const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;

/** Where every tab records when someone last used one of them. */
const LAST_ACTIVITY_KEY = 'dorkos.publicComputer.lastActivity';

/** How often a tab writes that it is in use, at most. */
const ACTIVITY_WRITE_MS = 5_000;

/** How long to wait before trying a sign-out that failed again. */
const SIGN_OUT_RETRY_MS = 60_000;

/** When someone last used any tab on this DorkOS, or `fallback` when unknown. */
function lastActivity(fallback: number): number {
  const stored = Number(window.localStorage.getItem(LAST_ACTIVITY_KEY));
  return Number.isFinite(stored) && stored > 0 ? Math.max(stored, fallback) : fallback;
}

/**
 * Sign a public-computer session out after {@link PUBLIC_COMPUTER_IDLE_MS}
 * with nobody using it, in any tab, then reload to the sign-in screen. Every
 * tab records use in one shared place, so a tab nobody looks at never signs
 * out the one in use. Does nothing for any other session. Mounted once, by the
 * {@link AuthGuard}.
 */
export function usePublicComputerIdleSignOut(): void {
  const { data } = useAuthSession();
  const client = useAuthClient();
  const queryClient = useQueryClient();
  const publicComputer = data?.session.publicComputer === true;

  useEffect(() => {
    if (!publicComputer) return;
    let timer: ReturnType<typeof setTimeout>;
    let seen = Date.now();
    let written = 0;
    const record = () => {
      seen = Date.now();
      if (seen - written < ACTIVITY_WRITE_MS) return;
      written = seen;
      window.localStorage.setItem(LAST_ACTIVITY_KEY, String(seen));
    };
    const check = () => {
      const idleFor = Date.now() - lastActivity(seen);
      if (idleFor < PUBLIC_COMPUTER_IDLE_MS) {
        timer = setTimeout(check, PUBLIC_COMPUTER_IDLE_MS - idleFor);
        return;
      }
      void client.signOut().then(
        ({ error }) => {
          if (error) timer = setTimeout(check, SIGN_OUT_RETRY_MS);
          else {
            completeSignOut(queryClient);
            window.location.reload();
          }
        },
        () => (timer = setTimeout(check, SIGN_OUT_RETRY_MS))
      );
    };
    record();
    timer = setTimeout(check, PUBLIC_COMPUTER_IDLE_MS);
    for (const event of ACTIVITY_EVENTS) window.addEventListener(event, record, { passive: true });
    return () => {
      clearTimeout(timer);
      for (const event of ACTIVITY_EVENTS) window.removeEventListener(event, record);
    };
  }, [publicComputer, client, queryClient]);
}
