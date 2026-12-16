import type { Context, MiddlewareHandler } from 'hono';
import { problemBody } from '@dorkos/http-kit';
import { PROBLEM_CONTENT_TYPE } from '@dorkos/shared/problem';
import { RELAY_REKEY_CHALLENGE_PATH, RELAY_REKEY_PATH } from '@dorkos/shared/wire/rekey';
import { recordSignInRateLimited } from '../services/core/auth/auth-audit.js';
import { createAccountRateLimiter, honoRateLimit } from '../http/rate-limiter.js';
import { honoRequestFacts, type RequestFactsEnv } from '../http/request-facts.js';
import { classifyRequest } from '../lib/request-classifier.js';
import { currentServerRole } from '../lib/server-role.js';

/**
 * Rate-limit window for credential attempts: 15 minutes.
 *
 * A long rolling window is what actually blunts brute-force. Better Auth's own
 * built-in throttle (see {@link buildAuthRateLimiter}) uses a 10-second window,
 * which resets fast enough to allow ~18 guesses/minute indefinitely; this outer
 * layer caps the sustained rate no matter how long an attacker keeps trying.
 */
const WINDOW_MS = 15 * 60 * 1000;

/**
 * Default max credential attempts per IP per window (10), overridable via
 * `DORKOS_AUTH_SIGNIN_RATE_LIMIT` (see {@link AuthRateLimitOptions}).
 *
 * Chosen to blunt brute-force without locking out a legitimate user: 10 attempts
 * in 15 minutes leaves ample room for a person who fat-fingers their password a
 * few times and retries, while capping a guesser to ~40 attempts/hour (versus the
 * ~1000/hour Better Auth's 3-per-10s inner throttle alone would permit). The
 * strict admin limiter is 3/5min; sign-in is deliberately more lenient because a
 * mistyped password is a normal, expected event.
 */
const DEFAULT_MAX_ATTEMPTS = 10;

/** Options for {@link buildAuthRateLimiter}. Omitted values use the defaults. */
export interface AuthRateLimitOptions {
  /**
   * Max sign-in/sign-up attempts per IP per 15-minute window (default 10).
   * Wired from `DORKOS_AUTH_SIGNIN_RATE_LIMIT` in `index.ts` — a knob for a
   * dev/QA loop or a locked-out owner, mirroring the A2A rate-limit overrides.
   */
  maxAttempts?: number;
}

/**
 * Whether a request is a credential-guessing attempt worth counting.
 *
 * Matched against the two exact password endpoints Better Auth exposes for our
 * `emailAndPassword`-only config: `POST /api/auth/sign-in/email` and
 * `POST /api/auth/sign-up/email` (the `apiKey` plugin adds no unauthenticated
 * endpoints). Deliberately NOT a `/sign-in` prefix: that would also throttle a
 * future `/api/auth/sign-in/social` OAuth-initiation POST once the invites/OAuth
 * spec lands — an unrelated redirect handshake, not a password guess. Benign,
 * high-frequency `GET`s (e.g. the `/api/auth/get-session` check the client polls)
 * and every non-auth route pass through uncounted — the limiter must never
 * throttle normal app traffic. The path is lowercased as belt-and-suspenders; it
 * is not a correctness requirement (Better Auth's own router matches these paths
 * case-sensitively).
 *
 * @param method - The request method.
 * @param path - The full request path.
 * @returns `true` when the request is a password sign-in/sign-up POST to count.
 */
function isCredentialAttempt(method: string, path: string): boolean {
  if (method !== 'POST') return false;
  return CREDENTIAL_PATHS.has(path.toLowerCase());
}

/**
 * The endpoints that try a credential: the two password ones, a network
 * device's one-time code, the owner's passkey (DOR-4744, DOR-3647), and a
 * linked computer's re-key with its pinned key after a hub signed everyone
 * out (`services/core/hub-relay/computer-rekey.ts`), both of its steps.
 */
const CREDENTIAL_PATHS: ReadonlySet<string> = new Set([
  '/api/auth/sign-in/email',
  '/api/auth/sign-up/email',
  '/api/network-sign-in/finish',
  '/api/owner-sign-in/passkey/finish',
  RELAY_REKEY_CHALLENGE_PATH,
  RELAY_REKEY_PATH,
]);

/** What a refused attempt is answered with: one problem document. */
const RATE_LIMITED_BODY = problemBody('rate_limited', {
  detail: 'Too many sign-in attempts. Try again in a few minutes.',
});

/**
 * The one refusal both limiters answer with, recorded in the audit log. One
 * function, so the per-account refusal is byte for byte the per-address one
 * and never tells a guesser which limit, or which account, it met
 * (DOR-3172).
 */
function refuseRateLimited(c: Context): Response {
  recordSignInRateLimited(c.req.header('user-agent'));
  return c.body(JSON.stringify(RATE_LIMITED_BODY), 429, { 'Content-Type': PROBLEM_CONTENT_TYPE });
}

/**
 * Build the app-level rate limiter for Better Auth's sign-in / sign-up endpoints.
 *
 * Defense-in-depth for local password brute-force (DOR-281). Mounted on the
 * Hono `/api` chain ahead of the Better Auth handler (`http/better-auth.ts`);
 * it counts only credential-guessing POSTs ({@link isCredentialAttempt}) and
 * skips everything else, so session-check GETs and non-auth routes are
 * untouched.
 *
 * This layers over — it does not replace — Better Auth's own built-in throttle.
 * Better Auth applies a special rule (window 10s, max 3) to `/sign-in`,
 * `/sign-up`, `/change-password`, and `/change-email`, but only when its
 * `rateLimit.enabled` resolves truthy, which defaults to `isProduction`. That
 * inner layer is therefore absent outside production and, even when present, its
 * short window permits a high sustained guess rate. This limiter is
 * environment-independent and window-based, closing both gaps.
 *
 * Keys through `rateLimitKey`, like every other limiter here: the TCP peer
 * address, which no header can move, unless `DORKOS_TRUST_PROXY` says a proxy is
 * in front. This limiter is why that changed (DOR-1711). It inherited `req.ip`
 * from the Express app's `trust proxy, 1`, so `X-Forwarded-For` decided the
 * bucket — and
 * a password guesser sending a different value each attempt got a fresh budget
 * every time, which is to say no brake at all on the one surface where a brake
 * is the whole point.
 *
 * The one exception is the own tunnel and managed access (`edgeClientRateLimitKey`,
 * DOR-4227). Both forward from loopback, so by peer every caller through them
 * shared one bucket and a stranger's ten failures refused the owner too. Those
 * requests are keyed by the client ngrok's edge saw: the rightmost
 * `X-Forwarded-For` entry, which a caller's own header can only sit left of.
 *
 * @param options - Per-limiter overrides (default: 10 attempts per window).
 * @returns Hono middleware returning a clean JSON `429`.
 */
export function buildAuthRateLimiter(
  options: AuthRateLimitOptions = {}
): MiddlewareHandler<RequestFactsEnv> {
  return honoRateLimit({
    windowMs: WINDOW_MS,
    limit: options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
    headers: 'standard',
    // Through the own tunnel or managed access every caller has the loopback peer, so key those
    // by the client ngrok's edge saw, or a stranger's failures lock the owner out (DOR-4227).
    key: 'edge-client',
    // Count only sign-in/sign-up POSTs; benign session-check GETs and every
    // non-auth route pass through without consuming the budget.
    skip: (c) => !isCredentialAttempt(c.req.method, c.req.path),
    // The refusal is a sign-in attempt like any other, so it goes in the audit
    // log too (admins-only, naming nobody). Better Auth never sees it, so its
    // own hooks cannot record it.
    message: RATE_LIMITED_BODY,
    onLimited: refuseRateLimited,
  });
}

/**
 * Default max failed password sign-ins per account per window (20).
 *
 * The per-address limiter above cannot see a guesser spread across many
 * addresses; this one counts by the account named in the attempt, whatever
 * address it came from (DOR-3172). Higher than the per-address limit, so one
 * person mistyping on two devices never meets it, and a sign-in that works
 * gives its count back.
 *
 * So that a guesser can never lock the owner out, the count is kept apart for
 * each way in (the tunnel, the network, managed remote access, ...), and a sign-in at
 * this computer is never counted or refused here at all.
 */
const DEFAULT_MAX_ACCOUNT_FAILURES = 20;

/** Longest sign-in body read to find the account, in bytes. */
const MAX_ACCOUNT_BODY_BYTES = 8192;

/** Options for {@link buildAccountSignInLimiter}. Omitted values use the defaults. */
export interface AccountSignInLimitOptions {
  /** Max failed password sign-ins per account per 15-minute window (default 20). */
  maxFailures?: number;
}

/**
 * Read at most {@link MAX_ACCOUNT_BODY_BYTES} of a copy of the body, or
 * `undefined` when there is more: a chunked body names no length, so the cap is
 * counted as it arrives rather than trusted from a header. The handler still
 * reads the body itself. Shared with `./second-factor-gate.ts`.
 *
 * @param request - The request whose body to copy.
 */
export async function readCappedBody(request: Request): Promise<string | undefined> {
  const stream = request.clone().body;
  if (!stream) return '';
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_ACCOUNT_BODY_BYTES) return undefined;
      chunks.push(value);
    }
  } finally {
    // Stop reading this copy; the handler reads its own.
    void reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * The account a password sign-in names, lower-cased, or `undefined` when its
 * body names none or is too long to be a sign-in. Reads a copy of the body, so
 * the handler still reads it.
 */
async function signInAccount(request: Request): Promise<string | undefined> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (!Number.isFinite(declared) || declared > MAX_ACCOUNT_BODY_BYTES) return undefined;
  try {
    const text = await readCappedBody(request);
    if (text === undefined) return undefined;
    const email = (JSON.parse(text) as { email?: unknown }).email;
    if (typeof email !== 'string') return undefined;
    const account = email.trim().toLowerCase();
    return account.length > 0 ? account : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Build the per-account limiter for `POST /api/auth/sign-in/email`. Mounted
 * beside {@link buildAuthRateLimiter}, before the body is parsed. Every
 * attempt from another device is counted against its account and its way in;
 * one that signs in is given back, so only failures fill the window.
 *
 * @param options - Per-limiter overrides (default: 20 failures per window).
 * @returns Hono middleware returning the same JSON `429` as the per-address limit.
 */
export function buildAccountSignInLimiter(
  options: AccountSignInLimitOptions = {}
): MiddlewareHandler<RequestFactsEnv> {
  const limiter = createAccountRateLimiter({
    windowMs: WINDOW_MS,
    limit: options.maxFailures ?? DEFAULT_MAX_ACCOUNT_FAILURES,
  });
  return async (c, next) => {
    if (c.req.method !== 'POST' || c.req.path.toLowerCase() !== '/api/auth/sign-in/email') {
      return next();
    }
    const requestClass = classifyRequest(honoRequestFacts(c), currentServerRole());
    if (requestClass.kind === 'this-computer') return next();
    const account = await signInAccount(c.req.raw);
    if (!account) return next();
    const decision = limiter.hit(`${requestClass.route}:${account}`);
    if (!decision.allowed) return refuseRateLimited(c);
    await next();
    if (c.res.status < 400) decision.refund();
  };
}
