/**
 * Better Auth — the local identity core for the DorkOS server (accounts-and-auth P1).
 *
 * Wraps a single {@link https://better-auth.com | Better Auth} instance over the
 * consolidated `@dorkos/db` SQLite database (tables in `packages/db/src/schema/auth.ts`).
 * It provides email + password local accounts (email is an identifier only —
 * never verified, no SMTP) and per-user scoped API keys via the `apiKey` plugin.
 *
 * ## Registration policy
 *
 * Whether a sign-up may create an account is decided per request by
 * `decideRegistration` (`./registration-policy.ts`), which the
 * `databaseHooks.user.create.before` hook asks. Today that keeps the old rule:
 * sign-up is open only while the `user` table is empty, the first registered
 * user becomes the `owner`, and once any user exists every further sign-up is
 * rejected with `FORBIDDEN`. The policy already knows where the request came
 * from, so setup codes (F5) and hub provisioning (A2) plug in there.
 *
 * ## Lifecycle
 *
 * {@link initAuth} is called once at startup (`index.ts`) with the server's
 * Drizzle db; `http/better-auth.ts` mounts {@link getAuth} at `/api/auth/*` on
 * the Hono `/api` chain, before any body parsing. The handler is always mounted regardless of
 * `config.auth.enabled` so the enable-login flow can create the owner account
 * before the flag flips. The `auth.enabled` gate (task 1.2) does not live here.
 *
 * ## Secret management
 *
 * Session cookies are signed with a secret {@link resolveBetterAuthSecret}
 * resolves at init: an explicit `BETTER_AUTH_SECRET` env var wins, otherwise a
 * per-instance secret is read from (or generated into) a `0600` file under the
 * dork home. That means a fresh install signs in with zero manual env setup, and
 * the secret survives restarts (rotating it would invalidate every live session).
 * Passing `secret` explicitly also stops Better Auth from throwing its
 * production "default secret" error, which previously 500'd the first sign-in
 * (DOR-242).
 *
 * @module services/core/auth
 */
import { createHash } from 'node:crypto';
import {
  authAuditAfterHook,
  recordAccountCreated,
  recordSignedIn,
  recordSessionEnded,
} from './auth-audit.js';
import { realpathSync } from 'node:fs';
import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { hubSignInPlugin } from '../hub/hub-sign-in.js';
import { desktopSignInPlugin } from './desktop-sign-in.js';
import { personStepUpPlugin } from './person-step-up.js';
import { checkedSignInPlugin } from './sessions/checked-sign-in.js';
import { hashOwnerPassword, verifyOwnerPassword } from './passwords/password-hash.js';
import { APIError } from 'better-auth/api';
import { toNodeHandler, fromNodeHeaders } from 'better-auth/node';
import { apiKey } from '@better-auth/api-key';
import { user, session, account, verification, apikey, eq, type Db } from '@dorkos/db';
import { env } from '../../../env.js';
import { logger } from '../../../lib/logger.js';
import { resolveAuthTrustedOrigins } from '../../../lib/trusted-origins.js';
import { findOwnerAccount, OwnerAccountUnreadableError, type Account } from './accounts.js';
export { OwnerAccountUnreadableError } from './accounts.js';
import { noticeProjectSecretRetired, resolveBetterAuthSecret } from './secret.js';
import {
  currentRegistrationCaller,
  decideRegistration,
  registrationAllowed,
} from './registration-policy.js';
import { currentServerRole } from '../../../lib/server-role.js';
import { isPersonalComputer } from '../server-role/role-checks.js';
import { seedLegacyMcpApiKey } from './seed-legacy-mcp-key.js';
import { refuseWithoutSetupCode } from './setup-code-gate.js';
import { stampSessionRoute } from './sessions/session-route.js';
import { endSession } from './sessions/live-connections.js';
import { discardSetupCode } from './setup-code.js';

/**
 * The parts of the auth options that shape the instance's TYPE: the plugins
 * (which add endpoints such as `verifyApiKey`) and the extra user field (which
 * adds `role` to every session's user).
 *
 * Written out rather than inferred. From Better Auth 1.7.3 the type inferred
 * from the options literal is too large for the compiler to write out, and an
 * exported function whose type cannot be written fails with TS7056 (DOR-2036).
 * Keep this in step with {@link buildAuthOptions}: adding a plugin there without
 * adding it here is a type error, which is the point.
 */
type AuthOptions = Omit<BetterAuthOptions, 'user' | 'session' | 'plugins'> & {
  user: { additionalFields: { role: { type: 'string'; required: false; input: false } } };
  session: NonNullable<BetterAuthOptions['session']> & {
    additionalFields: {
      route: { type: 'string'; required: false; input: false };
      lastActiveAt: { type: 'date'; required: false; input: false };
      networkAgentTurnsAt: { type: 'date'; required: false; input: false };
    };
  };
  plugins: [
    ReturnType<typeof apiKey>,
    ReturnType<typeof desktopSignInPlugin>,
    ReturnType<typeof hubSignInPlugin>,
    ReturnType<typeof personStepUpPlugin>,
    ReturnType<typeof checkedSignInPlugin>,
  ];
};

/** The configured Better Auth instance type (return of {@link createAuth}). */
export type Auth = ReturnType<typeof betterAuth<AuthOptions>>;

const isProduction = env.NODE_ENV === 'production';

export { AUTH_COOKIES_SECURE } from './cookie-security.js';

/**
 * Whether a Better Auth log call is the benign one-time "Base URL is not set"
 * advisory. Better Auth (1.6.23) emits it at init whenever no fixed `baseURL` is
 * set — which DorkOS does on purpose so the origin is derived per request and
 * the CSRF/redirect trust stays the narrow `trustedOrigins` allowlist. The auth
 * logger drops exactly this message. Matched narrowly by text: if a future
 * Better Auth version reworks the wording the advisory simply reappears in the
 * logs — never a behavior or security change.
 *
 * @param level - The Better Auth log level.
 * @param message - The Better Auth log message.
 * @returns `true` only for the base-URL advisory, which should be suppressed.
 */
export function isBetterAuthBaseUrlAdvisory(level: string, message: string): boolean {
  return level === 'warn' && message.includes('Base URL is not set');
}

/**
 * Whether a Better Auth log call is its apiKey plugin's own line for a key it
 * refused ("Failed to validate API key:" with a `401` or `429` APIError: an
 * unknown, disabled or expired key, or one past its use limit). The auth
 * logger drops it: the session gate logs each refused key once, by its code
 * alone (`checkPresentedKey`, DOR-5313), and the plugin's wording would tell an
 * unknown key from a revoked one. The same line for a real failure (a store
 * error, anything that is not such a refusal) is kept.
 *
 * @param message - The Better Auth log message.
 * @param args - What it logged with the message.
 */
export function isBetterAuthKeyRefusal(message: string, args: readonly unknown[]): boolean {
  if (!message.startsWith('Failed to validate API key')) return false;
  const error = args[0] as { status?: unknown; statusCode?: unknown } | undefined;
  return (
    error?.status === 'UNAUTHORIZED' ||
    error?.status === 'TOO_MANY_REQUESTS' ||
    error?.statusCode === 401 ||
    error?.statusCode === 429
  );
}

/**
 * Build a Better Auth instance bound to the given Drizzle SQLite database.
 *
 * Exported (rather than only the singleton) so integration tests can construct
 * an instance over a throwaway temp database without booting the whole server.
 *
 * @param db - The server's Drizzle database (from `@dorkos/db` `createDb`).
 * @param dorkHome - The resolved DorkOS data directory. Used to resolve (and, on
 *   first boot, persist) the session-signing secret.
 * @param port - The validated server port; defaults to the server environment.
 * @throws If a non-default instance's data directory cannot be canonicalized.
 */
export function createAuth(db: Db, dorkHome: string, port = env.DORKOS_PORT): Auth {
  return betterAuth(buildAuthOptions(db, dorkHome, port));
}

/**
 * The Better Auth options for one instance, kept apart from {@link createAuth}
 * so the instance type can be named from them (see {@link Auth}).
 *
 * @param db - The server's Drizzle database.
 * @param dorkHome - The resolved DorkOS data directory.
 * @param port - The validated server port.
 */
function buildAuthOptions(db: Db, dorkHome: string, port: number): AuthOptions {
  // Cookies ignore TCP ports. Keep the primary install's legacy names, but
  // separate other data homes. Canonical home identity stays stable when the
  // desktop selects another fallback port or the same home uses a symlink.
  // Startup creates the home before auth; fail closed if it cannot resolve.
  const cookiePrefix =
    port === 4242
      ? 'better-auth'
      : `better-auth-${createHash('sha256').update(realpathSync(dorkHome)).digest('hex').slice(0, 32)}`;
  // Resolved first: a replaced key leaves the evidence the notice reads.
  const secret = resolveBetterAuthSecret(dorkHome);
  noticeProjectSecretRetired(
    dorkHome,
    db.select({ id: session.id }).from(session).limit(1).get() !== undefined
  );
  return {
    appName: 'DorkOS',
    // Resolve the signing secret up front: env override → persisted file →
    // freshly generated + persisted. Supplying it explicitly (rather than
    // letting Better Auth read the environment) is what makes login work on a
    // fresh install with no `BETTER_AUTH_SECRET` set — see `secret.ts`.
    secret,
    // No `baseURL`: this server answers on many origins — loopback, a LAN IP, a
    // dynamic ngrok tunnel, or a reverse proxy — so the origin is derived from
    // each incoming request rather than pinned to one URL. The narrow
    // CSRF/redirect allowlist is `trustedOrigins` below, and it must stay the
    // ONLY origin authority. Better Auth's dynamic-baseURL form
    // (`baseURL: { allowedHosts }`) is deliberately NOT used here: it merges each
    // allowed host into the same trusted-origins list `isTrustedOrigin` consumes
    // for `callbackURL`/`redirectTo`, so a wildcard `['*']` injects the pattern
    // `https://*` and trusts every https origin (an open-redirect / CSRF
    // regression). Omitting `baseURL` keeps that list narrow.
    //
    // The cost of omitting `baseURL` is one benign log line: Better Auth
    // (1.6.23) prints a one-time "Base URL is not set" advisory at init. For the
    // only flows DorkOS runs — email/password + API keys, no OAuth redirects —
    // that advisory is noise on every boot, so the `logger` below drops exactly
    // that message (see {@link isBetterAuthBaseUrlAdvisory}) and forwards
    // everything else to the DorkOS logger.
    logger: {
      log: (level, message, ...args) => {
        if (isBetterAuthBaseUrlAdvisory(level, message) || isBetterAuthKeyRefusal(message, args))
          return;
        if (level === 'error') logger.error(message, ...args);
        else if (level === 'warn') logger.warn(message, ...args);
        else logger.info(message, ...args);
      },
    },
    database: drizzleAdapter(db, {
      provider: 'sqlite',
      // Explicit table map so the adapter never has to guess model → table
      // among the other (non-auth) tables in the consolidated schema.
      schema: { user, session, account, verification, apikey },
    }),
    // Local accounts: email is an identifier only. No verification, no SMTP.
    // Passwords are hashed with scrypt at OWASP's cost (`./passwords/password-hash.ts`,
    // DOR-3234); a hash Better Auth's lighter default wrote still verifies.
    // A hub has no passwords: its owner signs in with their DorkOS account,
    // so sign-in, sign-up and resets by password are off there (A4). An agent
    // computer has no person to sign in at all (DOR-2940).
    emailAndPassword: {
      enabled: isPersonalComputer(),
      requireEmailVerification: false,
      password: { hash: hashOwnerPassword, verify: verifyOwnerPassword },
    },
    user: {
      additionalFields: {
        // Marks the first user as 'owner'; nullable + server-only (never
        // client-settable). Kept multi-user-capable for the invites spec.
        role: { type: 'string', required: false, input: false },
      },
    },
    // A hub's only sign-in is its owner's DorkOS account, matched by account
    // id, so no sign-in may link itself to an account by email (A4). Nor on an
    // agent computer, where nobody signs in.
    account: { accountLinking: { enabled: isPersonalComputer() } },
    session: {
      // A sign-in lasts 30 days and each day of use pushes that back, so a
      // device used weekly never signs out (DOR-2968). Set here rather than
      // left to the library default, which is 7 days.
      expiresIn: SESSION_LIFETIME_SECONDS,
      updateAge: SESSION_REFRESH_SECONDS,
      // Signed short-TTL session snapshot in a cookie so hot paths (SSE
      // reconnect, high-frequency polling) avoid a DB read per request.
      cookieCache: { enabled: true, maxAge: SESSION_COOKIE_CACHE_SECONDS },
      additionalFields: {
        // A sign-in on a shared or public computer (`public-computer.ts`). Set
        // only by the server, at sign-in.
        publicComputer: { type: 'boolean', required: false, input: false, defaultValue: false },
        // The route the sign-in came in on, and the only one the session
        // works on (`./sessions/session-route.ts`). Server-only: stamped by the
        // session-create hook below, never taken from a request.
        route: { type: 'string', required: false, input: false },
        // When a request last used a network sign-in, for its idle limit
        // (`./sessions/network-activity.ts`). Server-only.
        lastActiveAt: { type: 'date', required: false, input: false },
        // When the owner, at this computer, let this network sign-in run agents
        // at their own level (`./sessions/network-agent-turns.ts`). Server-only,
        // and never set at sign-in.
        networkAgentTurnsAt: { type: 'date', required: false, input: false },
      },
    },
    // Per-user scoped API keys (consumed by tasks 1.2 and 1.4).
    //
    // `rateLimit.enabled: false` is load-bearing, not a preference (DOR-489).
    // The plugin's default is a per-key quota of 10 verifications per 24 hours,
    // and it is written into every key's own columns at creation. The CLI holds
    // no cookie — it presents its key on EVERY request — so with login on, the
    // eleventh `dorkos` command of the day used to come back 401 Unauthorized,
    // reading like a revoked key rather than a spent quota.
    //
    // A generous ceiling would only move the cliff, because the counter is a
    // daily quota rather than a defence. It is consulted only AFTER a key has
    // been found and proved valid, so guessing never touches it. What it did
    // cap is a STOLEN valid key, at ten calls a day — which buys nothing worth
    // the cost: ten calls are plenty to read anything worth reading, it slowed
    // the rightful owner by exactly as much, and a leaked key is answered by
    // revoking it. Meanwhile one working session — a CLI loop, an agent driving
    // the operator surface over `/mcp`, an SSE reconnect storm — is unbounded
    // and entirely legitimate. Guessing is answered by a separate per-IP layer
    // this does not touch: `middleware/auth-rate-limit.ts` on the credential
    // endpoints and `middleware/mcp-rate-limit.ts` on `/mcp`.
    //
    // Turning it off at the PLUGIN level (rather than per key at creation) is
    // also what makes the fix retroactive: `evaluateRateLimit` checks this
    // option before it reads the row's `rateLimitEnabled` / `rateLimitMax`
    // columns, so keys minted before this change — including the row
    // `seedLegacyMcpApiKey` inserts — stop being throttled with no migration or
    // backfill. The columns in `packages/db/src/schema/auth.ts` keep their
    // now-inert defaults on purpose: rewriting a SQLite column default means
    // rebuilding the table for zero behavior change.
    // The desktop window's own sign-in (F3, `desktop-sign-in.ts`): one
    // endpoint, server code only.
    // On a hub, the owner signs in with their DorkOS account
    // (`services/core/hub/hub-sign-in.ts`); inert on a person's own computer.
    plugins: [
      apiKey({ rateLimit: { enabled: false } }),
      desktopSignInPlugin(),
      hubSignInPlugin(),
      personStepUpPlugin(),
      checkedSignInPlugin(),
    ],
    // CSRF/origin surface: the dynamic origin policy (loopback dev origins + the
    // live tunnel origin) plus the operator's explicit `DORKOS_CORS_ORIGIN`
    // list, so the origins this server already answers over HTTP and over the
    // socket are the same ones it will accept a login from. It read only the
    // first half until DOR-1744, which is why the desktop dev renderer could
    // load the whole app and then fail to create the owner account. See
    // `resolveAuthTrustedOrigins` for what it drops and why.
    trustedOrigins: () => resolveAuthTrustedOrigins(),
    advanced: {
      cookiePrefix,
      // Secure in production, whatever scheme a request names. Behind the
      // tunnel or a proxy, `http/better-auth.ts` hands Better Auth the scheme
      // `X-Forwarded-Proto` names, for its origin checks. `sameSite: 'lax'` is required by the P2 device flow and
      // OAuth callbacks.
      useSecureCookies: isProduction,
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: 'lax',
        secure: isProduction,
      },
      // The sign-in itself is `SameSite=Strict` (DOR-3172): no other site can
      // make a browser send it, even on a link. Safe because only `/api` and
      // `/mcp` read it and the app calls them from its own pages; the pages
      // load without it. A hub keeps `lax`: its owner arrives from DorkOS
      // Cloud's sign-in by redirect.
      cookies: sessionCookiesStrict(currentServerRole() !== 'hub'),
    },
    databaseHooks: {
      user: {
        create: {
          before: async (userData) => {
            // Owner-only registration, decided per request: allowed only while
            // the user table is empty, and the first user is the owner.
            // (Single-writer local instance, so the empty-table check is
            // race-free enough; the invites spec adds multi-user provisioning.)
            const existing = db.select({ id: user.id }).from(user).limit(1).get();
            const caller = currentRegistrationCaller();
            const mode = decideRegistration({
              caller,
              hasUsers: existing !== undefined,
              role: currentServerRole(),
            });
            if (!registrationAllowed(mode, caller)) {
              // A hub's owner comes from DorkOS Cloud, never from a sign-up
              // form, and a pooled hub has no owner yet, so "an owner already
              // exists" would be untrue there.
              if (mode === 'provisioned') {
                throw new APIError('FORBIDDEN', {
                  code: REGISTRATION_PROVISIONED,
                  message: 'Accounts here come from DorkOS. Sign in with your DorkOS account.',
                });
              }
              throw new APIError('FORBIDDEN', {
                code: 'REGISTRATION_CLOSED',
                message:
                  'Registration is closed. An owner account already exists for this DorkOS instance.',
              });
            }
            if (mode === 'setup-code') refuseWithoutSetupCode(caller);
            return { data: { ...userData, role: 'owner' } };
          },
          after: async (created) => {
            // However the owner was made, an unused setup code is now moot.
            discardSetupCode();
            // The account in the audit log, linked to the install id the log
            // named its owner by until now (spec `audit-trail` §3.2).
            recordAccountCreated(created);
            // Owner-creation seam for the legacy MCP key migration (task 1.4):
            // when the owner is created (the enable-login flow), fold any lingering
            // `config.mcp.apiKey` into an owner-owned Better Auth key so existing
            // MCP clients keep working without a restart. Idempotent + non-throwing,
            // so it can never fail the sign-up it runs inside.
            await seedLegacyMcpApiKey(db);
          },
        },
      },
      // Sign-ins and sign-outs in the audit log (spec `audit-trail` PR2):
      // Better Auth keeps sessions, not their history.
      session: {
        create: {
          // Every session records the route it was made on (DOR-2969).
          before: async (data) => ({ data: stampSessionRoute(data) }),
          after: async (created) => recordSignedIn(created),
        },
        delete: {
          after: async (deleted, ctx) => {
            // Signing out ends what that sign-in had open (DOR-2969).
            endSession(deleted.id);
            recordSessionEnded(deleted, ctx?.path);
          },
        },
      },
    },
    // Failed sign-ins and API keys created or revoked, in the audit log.
    hooks: { after: authAuditAfterHook },
  };
}

/** The three cookies that carry a sign-in. */
const SESSION_COOKIE_KEYS = ['session_token', 'session_data', 'dont_remember'] as const;

/**
 * Better Auth's per-cookie settings that make the sign-in cookies
 * `SameSite=Strict`, or none when `strict` is false.
 *
 * @param strict - Whether to make them strict.
 */
export function sessionCookiesStrict(
  strict: boolean
): Record<string, { attributes: { sameSite: 'strict' } }> | undefined {
  if (!strict) return undefined;
  return Object.fromEntries(
    SESSION_COOKIE_KEYS.map((key) => [key, { attributes: { sameSite: 'strict' as const } }])
  );
}

/** How long a person session lasts without use: 30 days, rolling (DOR-2968). */
export const SESSION_LIFETIME_SECONDS = 30 * 24 * 60 * 60;

/** How often use extends a session: at most once a day. */
export const SESSION_REFRESH_SECONDS = 24 * 60 * 60;

/**
 * How long a signed session snapshot in the cookie is trusted without a
 * database read: 5 minutes. A revoked session can keep answering reads for at
 * most this long, which `dorkos auth reset-password` says plainly.
 */
export const SESSION_COOKIE_CACHE_SECONDS = 5 * 60;

let activeAuth: Auth | undefined;
let activeDb: Db | undefined;

/**
 * Create the Better Auth singleton over the server's Drizzle db and store it for
 * `http/hono-api.ts` and downstream auth consumers. Called once at startup. The db handle
 * is retained so {@link hasAnyUser} can answer the exposure guard (task 1.3)
 * without a second db instance.
 *
 * @param db - The server's Drizzle database (from `@dorkos/db` `createDb`).
 * @param dorkHome - The resolved DorkOS data directory (threaded to
 *   {@link createAuth} for signing-secret resolution).
 */
export function initAuth(db: Db, dorkHome: string): Auth {
  activeDb = db;
  activeAuth = createAuth(db, dorkHome);
  return activeAuth;
}

/**
 * The database auth was initialized over, or `undefined` before
 * {@link initAuth}. For the auth modules that keep their own rows beside
 * Better Auth's (the network sign-in fields, the owner's second factors).
 */
export function readAuthDb(): Db | undefined {
  return activeDb;
}

/**
 * The `{ id, email, name }` of a user by id, or `null` when unknown — including
 * when auth was never initialized (no db bound) or the id does not resolve to
 * any row.
 *
 * A direct, synchronous better-sqlite3 read against the `user` table, keyed by
 * an id a caller already verified some other way (a session cookie, an API
 * key) — mirroring {@link hasAnyUser} and {@link readOwnerAccount}. The
 * feedback pipeline (feedback-pipeline spec Part 1, ADR 260803-205037) is the
 * first caller: it resolves a reporter's identity server-side, from
 * the session gate's already-verified `userId`, never from a client-supplied
 * field.
 *
 * @param userId - The Better Auth user id to look up.
 */
export function getUserById(userId: string): { id: string; email: string; name: string } | null {
  if (!activeDb) return null;
  return (
    activeDb
      .select({ id: user.id, email: user.email, name: user.name })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1)
      .get() ?? null
  );
}

/**
 * Point an account's `user.image` at a photo, or clear it.
 *
 * The write sibling of {@link getUserById}, and the reason it exists at all:
 * `authors.image_url` is what the roster and every room renderer read, while
 * `user.image` is what the account record holds. A profile photo has to land in
 * both or the two records disagree about the same person (spec
 * `identity-consistency` §W3.5). The one caller is the profile router, which
 * writes them together.
 *
 * A no-op when auth was never initialized — an install with login off has a
 * roster and no `user` row, which is a supported state rather than a failure.
 *
 * @param userId - The Better Auth user id.
 * @param image - The URL the avatar store returned, stored verbatim, or `null`
 *   to clear it.
 */
export function setUserImage(userId: string, image: string | null): void {
  if (!activeDb) return;
  activeDb.update(user).set({ image }).where(eq(user.id, userId)).run();
}

/**
 * Set an account's `user.name` — what this person wants to be called.
 *
 * The sibling of {@link setUserImage}, and it exists for the same reason with
 * one extra edge: `user.name` is the FIRST rung of the roster's name ladder
 * (`services/identity/operator-profile.ts`), so on an install with an account
 * nothing else a person types can change what the roster calls them. The one
 * caller is `PATCH /api/profile`, which writes it beside
 * `config.profile.displayName` so the two rungs cannot disagree.
 *
 * Nullable is deliberately not offered: Better Auth's column is `NOT NULL`.
 * Sign-up stores an empty string until the person names themselves (DOR-2964),
 * but clearing a name back to empty is not a thing the profile form can ask for.
 *
 * A no-op when auth was never initialized — an install with login off has a
 * roster and no `user` row, which is a supported state rather than a failure.
 *
 * @param userId - The Better Auth user id.
 * @param name - The name to store, already trimmed and length-checked by the
 *   route's Zod schema.
 */
export function setUserName(userId: string, name: string): void {
  if (!activeDb) return;
  activeDb.update(user).set({ name }).where(eq(user.id, userId)).run();
}

/**
 * Whether at least one user (owner) account exists in the auth `user` table.
 *
 * Returns `false` when auth was never initialized (no db bound — e.g. a unit
 * test app built without {@link initAuth}). Uses a synchronous better-sqlite3
 * read, mirroring the owner-registration hook in {@link createAuth}. The
 * exposure guard reads this to decide whether the instance may be exposed beyond
 * localhost.
 */
export function hasAnyUser(): boolean {
  if (!activeDb) return false;
  return activeDb.select({ id: user.id }).from(user).limit(1).get() !== undefined;
}

/**
 * The account that owns this install, or `null` when nobody has registered yet
 * (or auth was never initialized — a unit test app built without
 * {@link initAuth}).
 *
 * The request-time reader for {@link findOwnerAccount}, sibling to
 * {@link hasAnyUser} and resolved the same way: a synchronous better-sqlite3
 * read off the retained db handle. The rooms subsystem is what turns on it: it
 * is how `isOwnerAuthor` decides which author id IS this owner, which is the
 * question room authorization asks instead of "is this author a human"
 * (DOR-598). A failed read throws `OwnerAccountUnreadableError`.
 */
export function readOwnerAccount(): Account | null {
  if (!activeDb) return null;
  try {
    return findOwnerAccount(activeDb);
  } catch (cause) {
    throw new OwnerAccountUnreadableError({ cause });
  }
}

/**
 * The owner account's email, or `null` when nobody has registered yet (or auth
 * was never initialized).
 *
 * `GET /api/config` reads this so turning login on can ask the existing owner
 * to sign in rather than offering a create form that can only fail (DOR-2964).
 */
export function readOwnerEmail(): string | null {
  const owner = readOwnerAccount();
  return owner ? (getUserById(owner.id)?.email ?? null) : null;
}

/**
 * Whether at least one Better Auth API key exists (any owner-owned or seeded key).
 *
 * Returns `false` when auth was never initialized. Uses a synchronous
 * better-sqlite3 read. `GET /api/config` reads this to report the MCP `authSource`
 * as `'user-keys'` when per-user keys are gating access.
 */
export function hasAnyApiKey(): boolean {
  if (!activeDb) return false;
  return activeDb.select({ id: apikey.id }).from(apikey).limit(1).get() !== undefined;
}

/**
 * The initialized Better Auth singleton, or `undefined` when auth has not been
 * initialized (e.g. unit tests that build the app without calling
 * {@link initAuth}). In the running server `initAuth` always runs before
 * `composeFrontDoor`, so the handler is always mounted.
 */
export function getAuth(): Auth | undefined {
  return activeAuth;
}

// Re-exported for downstream auth consumers: `toNodeHandler` mounts the handler
// on a bare Node or Express app (tests that stand Better Auth up on their own);
// `fromNodeHeaders` converts Node request headers to a Web `Headers` for
// `auth.api.getSession`.
export { toNodeHandler, fromNodeHeaders };

// The session gate + its shared credential verifier. `verifyRequestAuth` is the
// single verification path reused by the rewritten MCP auth middleware (task
// 1.4); the chain asks `decideSessionGate` (`http/api-chain.ts`).
export {
  verifyRequestAuth,
  type RequestUser,
  type VerifyRequestAuthOptions,
} from './session-gate.js';

/**
 * The refusal code for a sign-up on a hub (DOR-2934). Distinct from
 * `REGISTRATION_CLOSED`, which the client reads as "an owner already exists".
 */
export const REGISTRATION_PROVISIONED = 'REGISTRATION_PROVISIONED';

// The legacy MCP key migration (task 1.4). Re-exported so `index.ts` can run the
// startup seed on a clean seam right after `initAuth`.
export { seedLegacyMcpApiKey } from './seed-legacy-mcp-key.js';

// The per-instance local MCP token (DOR-278). Re-exported so `index.ts` resolves
// it at boot on the same auth seam as `initAuth`/`seedLegacyMcpApiKey`. The
// middleware and the config DTO import the cached getter / rotate helper directly
// from `./mcp-local-token.js`.
export { resolveMcpLocalToken } from './mcp-local-token.js';
