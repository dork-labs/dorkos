/**
 * Session gate — the single request gate for `/api/*` and `/mcp`.
 *
 * A request that needs a credential ({@link gateAccessFor}: another device
 * always, this computer when "Ask for a password on this computer too" is on)
 * must present either (a) a valid Better Auth session cookie or (b) a valid
 * per-user API key as `Authorization: Bearer <key>`. A person at this computer
 * with that setting off passes with nothing. Read per request, so changing the
 * setting needs no restart.
 *
 * **A presented key is always checked** ({@link checkPresentedKey}, DOR-5313):
 * on `/api/*`, a request carrying any program credential is a program in every
 * posture, and passes only as one live `Authorization: Bearer` per-user key
 * with no session beside it. Anything else is the same `401`.
 *
 * ## Exemptions (always reach their handler; `./gated-paths.ts`)
 *
 * - **Non-API paths** — static SPA assets and `index.html`, so the login screen
 *   can render (only `/api/*` and `/mcp` paths are gated).
 * - **`/api/auth/*`** — the Better Auth endpoints themselves (sign-in must be
 *   reachable to obtain a cookie).
 * - **`/api/health`** — health/status probe.
 * - **`/api/workbench/serve/*`** — the embedded browser's local-file route. It is
 *   authorized by a short-lived signed token in the URL (minted by the gated
 *   `/api/workbench/sign`), NOT the API's cookie/header auth, because the browser
 *   frame is opaque-origin and carries no credentials by design (DOR-216,
 *   ADR 260708-185519). The token is the capability; the gate would otherwise
 *   block the credential-less frame. Dev-server previews need no exemption at
 *   all: they no longer ride this server's routes, they answer on a listener of
 *   their own (DOR-1260).
 * - **`/api/page-views/*`** — a fresh copy of one of the owner's own published
 *   pages, for the canvas's frame (`routes/page-owner-view.ts`). The same shape
 *   as the serve route: a 30-minute signed token in the path, minted by the
 *   gated, owner-only `POST /api/pages/{pageId}/view-token`, is the capability,
 *   because the sandboxed frame carries no cookie. Only the trailing-slash
 *   prefix is exempt, so `/api/page-viewsx` stays gated.
 * - **`/api/extensions/media/<ticket>`, and only that exact shape** — a video an
 *   app's frame plays (`routes/extension-media.ts`, DOR-4321). The frame is an
 *   opaque origin and its `<video>` carries no cookie, so the 256-bit ticket in
 *   the path, minted by the gated `POST /api/extensions/:id/media-tickets`, is
 *   the capability. It names one path of one app and acts as no person. Only a
 *   whole ticket is exempt, never a prefix, so every route of an app called
 *   `media` stays gated.
 * - **On an agent computer, none of these.** Its gate decides every path,
 *   not only `/api` and `/mcp`: the liveness probe passes, `/mcp` and A2A go
 *   to their own authorizer, and everything else needs a live agent identity
 *   (`services/core/agent-computer/agent-gate.ts`).
 * - **`/api/hub/link`, on a hub only, and only that exact path** — a computer
 *   redeeming the one-time link code its owner minted (`routes/hub-link.ts`,
 *   step B3). The computer never signs in to the hub; the code is its
 *   credential. A trailing slash or any sibling under `/api/hub/` stays gated.
 * - **`/api/hub/relay-challenges` and `/api/hub/relay-secrets`, on a hub
 *   only, and only those exact paths** — a linked computer re-keying after the
 *   hub signed everyone out (`hub-relay/computer-rekey.ts`). Its credential is
 *   a signature by the key the hub pinned when it linked, over a single-use
 *   challenge.
 * - **`/api/session-relay/passkeys/registrations`, on a computer only, and only that
 *   exact path** — a new approvals passkey posted by the loopback return page
 *   (`routes/session-relay-passkeys.ts`, B4c). The system browser that page
 *   opens in may not be signed in here. The route requires instead a direct
 *   loopback caller with no forwarding header, an `Origin` that is exactly the
 *   return page's, a JSON body, and the single-use enrol statement `/start`
 *   issued after the owner's password; that statement is the capability.
 *   Every other passkey route stays gated.
 *
 * The credential check is factored into {@link verifyRequestAuth}, a single
 * verification path (session cookie, then Bearer API key) that the rewritten MCP
 * auth middleware also reuses — no duplication.
 *
 * @module services/core/auth/session-gate
 */
import { fromNodeHeaders } from 'better-auth/node';
import { logger } from '../../../lib/logger.js';
// `getAuth` is a hoisted accessor called at request time, so this back-import to
// the auth barrel (which re-exports this module) is a safe function-level cycle.
import { getAuth, readAuthDb } from './index.js';
import type { RequestFacts } from '../../../http/request-facts.js';
import { isGateExemptPath, isSessionGatedPath } from './gated-paths.js';
import { gateAccessFor, type GateAccess } from './gate-policy.js';
import { currentServerRole } from '../../../lib/server-role.js';
import { publicComputerSessionExpired } from '../hub/public-computer.js';
import { decideAgentComputerGate } from '../agent-computer/agent-gate.js';
import type { AgentIdentity } from '../agent-identity/agent-identity-service.js';
import type { AgentComputerWriteRefusal } from '../agent-computer/agent-writes.js';
import {
  mayCarrySessionCookie,
  requestSessionRoute,
  sessionWorksOn,
  type SessionRoute,
} from './sessions/session-route.js';
import { inRestartWindow, sessionRecentlyEnded } from './sessions/live-connections.js';
import { noteNetworkSessionUsed } from './sessions/network-activity.js';
import { personProofMatches } from './person-proof.js';
import { PERSON_PROOF_HEADER } from '@dorkos/shared/person-session';
import {
  presentedCredential,
  type CredentialHeaders,
} from '../../../lib/http/program-credential.js';
import { isLegacyMcpKey } from './programs/credential-marks.js';
import { isProgramsOwnCall } from '../../../lib/http/program-call.js';

/** The identity resolved from a request's credentials, set on the request as `c.var.user`. */
export interface RequestUser {
  /** The Better Auth user id that owns the session cookie or API key. */
  userId: string;
  /**
   * WHICH credential proved this identity.
   *
   * Required, not optional, and that is the point. A few writes are reserved for
   * a person using the app rather than for anything holding a valid
   * credential — answering an approval, and changing an `operator-only` setting
   * or a permission. A per-user API key
   * satisfies this gate exactly as a browser session does (DOR-474), so those
   * writes have to be able to tell the two apart, and `undefined` reading as
   * "not a cookie" would be correct by accident rather than by type. Every site
   * that resolves an identity states which credential it verified.
   */
  credential: 'cookie' | 'api-key';
  /**
   * Stable Better Auth API-key record id. Every site that verifies a key sets
   * it, and it is the program's own identity (spec `send-to-an-agent` §8.2):
   * a key user without one is named as nobody, never by its owner's id.
   */
  credentialId?: string;
  /**
   * Set when the key is the seeded legacy MCP key (`programs/credential-marks.ts`):
   * a peer, never a program (spec `send-to-an-agent` §6.2).
   */
  readonly legacyMcpKey?: true;
  /** The Better Auth session id, present only for a cookie credential. */
  readonly sessionId?: string;
  /**
   * The route the session was made on, which is the route this request came
   * in on (`./sessions/session-route.ts`). Present only for a cookie credential.
   */
  readonly route?: SessionRoute;
}

/** Extract the token from an `Authorization: Bearer <token>` header, or `null`. */
function extractBearerToken(authorization: string | undefined): string | null {
  if (!authorization) return null;
  const [scheme, token] = authorization.split(' ');
  return scheme === 'Bearer' && token ? token : null;
}

/** Options for {@link verifyRequestAuth}. */
export interface VerifyRequestAuthOptions {
  /**
   * Set when the caller already knows the request's `Authorization: Bearer`
   * value is one of this instance's own secrets rather than a per-user Better
   * Auth API key — today only the per-instance local MCP token, which is minted
   * into a `0600` file and never inserted into the `apikey` table.
   *
   * Skips the API-key leg. It could not have matched, and asking anyway is not
   * free: every JSON-RPC round trip to `/mcp` is a separate POST
   * (`initialize`, `tools/list`, each `tools/call`), so on a default install
   * that was roughly four wasted key lookups per agent turn. (The apiKey
   * plugin's own `"Failed to validate API key: …"` line each one wrote is now
   * dropped by the auth logger, `isBetterAuthKeyRefusal`.)
   *
   * The session-cookie leg still runs, so identity attribution is unchanged.
   */
  bearerIsNotAnApiKey?: boolean;
  /** Bypass this deployment's cookie cache for a fresh database observation. */
  sessionFreshness?: 'server-store';
  /**
   * Skip the session-cookie leg, so only a valid bearer key can prove an
   * identity. `/mcp` and A2A set it on the network route (DOR-2969): a network
   * sign-in is never an agent tool's credential there.
   */
  ignoreSessionCookie?: boolean;
}

/**
 * Resolve the authenticated identity of a request from its credentials.
 *
 * Tries the Better Auth session cookie first (the cookie cache keeps hot paths
 * like SSE reconnect off the DB), then a per-user API key presented as
 * `Authorization: Bearer <key>`. Returns `null` when neither credential is
 * present or valid. Verification failures never throw: a malformed cookie or an
 * invalid/revoked key resolves to `null` (fail closed) so callers can respond
 * with a uniform 401.
 *
 * Shared by the session gate ({@link decideSessionGate}), the MCP auth
 * middleware, and the WebSocket upgrade gate so there is exactly one
 * credential-verification path.
 *
 * A session cookie counts only on the route its sign-in was made on
 * (`./sessions/session-route.ts`, DOR-2969): a cookie replayed on another route, or one
 * from before routes were recorded anywhere but this computer, verifies as
 * nobody, so the caller gets the ordinary `401` and signs in again there. That
 * is why it reads the peer and the listener as well as the headers.
 *
 * It takes a request's facts rather than a framework's request, because the
 * third caller has no request: a WebSocket upgrade arrives on the HTTP server's
 * `upgrade` event as a bare `IncomingMessage`, having bypassed every piece of
 * middleware including the session gate. Narrowing the parameter is what lets
 * the upgrade path reuse this instead of growing a second, drifting copy of the
 * credential check.
 *
 * Each returning path names the credential it verified, because a caller holding
 * a per-user API key is not the same principal as a person in a browser session
 * and a few writes turn on telling them apart (see {@link RequestUser}).
 *
 * @param req - The request's headers, TCP peer and listener: a request's facts
 *   (`honoRequestFacts`), or `upgradeFacts` of a WebSocket upgrade.
 * @param options - See {@link VerifyRequestAuthOptions}. Omit unless the caller
 *   already knows what the request's bearer is.
 * @returns The resolved identity and how it was proved, or `null` when
 *   unauthenticated.
 */
export async function verifyRequestAuth(
  req: Pick<RequestFacts, 'headers' | 'peerAddress' | 'ingress'>,
  options: VerifyRequestAuthOptions = {}
): Promise<RequestUser | null> {
  const auth = getAuth();
  // Auth was never initialized (e.g. a unit test app built without initAuth):
  // nothing can be verified, so treat every request as unauthenticated.
  if (!auth) return null;

  // 1. Session cookie — verified against the cookie cache / DB.
  if (!options.ignoreSessionCookie) {
    const user = await verifySessionCookie(auth, req, options);
    if (user) return user;
  }

  // 2. Bearer API key — verified via the apiKey plugin, unless the caller has
  //    already established that this bearer is one of its own non-Better-Auth
  //    secrets (see `bearerIsNotAnApiKey`).
  const token = options.bearerIsNotAnApiKey ? null : extractBearerToken(req.headers.authorization);
  return token ? verifyApiKeyBearer(token, isProgramsOwnCall(req.headers)) : null;
}

/** Who hears that a program's key just verified. */
let programVerifiedListener: ((keyId: string) => void) | null = null;

/**
 * Hear every time a program makes a call with its verified key, on any surface
 * that verifies one (the session gate, a stream upgrade, `/mcp`): a program's
 * claims on work stay alive while it calls (DOR-5463). Only the program's own
 * calls count, by the rule `context.caller` follows (`isProgramsOwnCall`): a
 * request with an agent's token is that agent, and an approval retry has no
 * caller, whatever key rides beside either. Set once at boot. Never the seeded
 * legacy MCP key, which is a peer, and never the key itself: only its record
 * id. A listener's failure never fails the request.
 *
 * @param listener - Called with the key's record id.
 * @returns A function that removes it, if it is still the one set.
 */
export function onProgramKeyVerified(listener: (keyId: string) => void): () => void {
  programVerifiedListener = listener;
  return () => {
    if (programVerifiedListener === listener) programVerifiedListener = null;
  };
}

/** Tell the listener a program's key verified, swallowing anything it throws. */
function noteProgramVerified(keyId: string): void {
  try {
    programVerifiedListener?.(keyId);
  } catch (error) {
    logger.warn('[Auth] Could not note a program call', {
      error: error instanceof Error ? error.name : 'unknown',
    });
  }
}

/**
 * Verify one bearer as a live per-user API key: known, enabled, not expired,
 * and owned by an account. Read from the store on every call, so a key revoked
 * a moment ago is refused on its next request.
 *
 * @param token - The bearer's value.
 * @param programsOwnCall - Whether the request's caller is the program itself
 *   (`isProgramsOwnCall`), so the call keeps its claims alive.
 * @returns The program it names, or `null`. Never throws.
 */
async function verifyApiKeyBearer(
  token: string,
  programsOwnCall: boolean
): Promise<RequestUser | null> {
  const auth = getAuth();
  if (!auth) return null;
  try {
    const result = await auth.api.verifyApiKey({ body: { key: token } });
    // The apiKey plugin stores the owning user id in `referenceId`. Require it
    // to be non-empty: a valid key must resolve to an owner, never `''`.
    if (result.valid && result.key?.referenceId) {
      const db = readAuthDb();
      const legacy = db !== undefined && isLegacyMcpKey(db, result.key.id);
      if (!legacy && programsOwnCall) noteProgramVerified(result.key.id);
      return {
        userId: result.key.referenceId,
        credential: 'api-key',
        credentialId: result.key.id,
        ...(legacy ? { legacyMcpKey: true as const } : {}),
      };
    }
  } catch (error) {
    // Never the plugin's own words: they could say why, which no caller may learn.
    logger.debug('[Auth] API key verification failed', {
      error: error instanceof Error ? error.name : 'unknown',
    });
  }
  return null;
}

/** Why a presented key was refused, for the log only. Never in an answer. */
type PresentedKeyRefusal =
  /** Not one bearer key: another scheme, `x-api-key`, a malformed value. */
  | 'not-one-bearer'
  /** More than one `Authorization` header. */
  | 'two-authorizations'
  /** A signed-in session rode beside the key. */
  | 'session-and-key'
  /** The key is unknown, revoked, disabled, expired or malformed. */
  | 'not-verified';

/** What {@link checkPresentedKey} decided. */
export type PresentedKeyOutcome =
  /** The request carries no DorkOS credential: the gate decides as before. */
  | { readonly kind: 'none' }
  /** One live per-user key: the program it names. */
  | { readonly kind: 'program'; readonly user: RequestUser }
  /** Refused, `401`. */
  | { readonly kind: 'refused'; readonly reason: PresentedKeyRefusal };

/** A request's facts as the presented-key check reads them, raw headers included. */
export type PresentedKeyRequest = Pick<RequestFacts, 'headers' | 'peerAddress' | 'ingress'> &
  Pick<CredentialHeaders, 'rawHeaders'>;

/**
 * Check the key a request presents, in every posture (DOR-5313, spec
 * `send-to-an-agent` §6.2, Security t1j).
 *
 * What a request presents is {@link presentedCredential}'s answer, the one
 * rule (`lib/http/program-credential.ts`): a Bearer key, in any case, must
 * verify; a tunnel's Basic auth is no credential at all; anything else is
 * refused. A key must also come with no signed-in session beside it (a cookie
 * and a key are two callers in one request). Before this, a person at this
 * computer who does not ask passed with nothing, and a key riding along was
 * never read, so a script with a revoked key acted as the person.
 *
 * Every failure answers the same `401`, so no answer tells an unknown key from
 * a revoked one, and is logged by its code alone. `/mcp` is not decided here:
 * its own authorizer (`middleware/mcp-auth.ts`) takes its own credentials.
 *
 * @param request - The request's headers, raw headers, TCP peer and listener.
 * @param options - Whether a write must see the server's own session row.
 * @returns See {@link PresentedKeyOutcome}.
 */
export async function checkPresentedKey(
  request: PresentedKeyRequest,
  options: Pick<VerifyRequestAuthOptions, 'sessionFreshness'> = {}
): Promise<PresentedKeyOutcome> {
  const outcome = await decidePresentedKey(request, options);
  if (outcome.kind === 'refused') {
    logger.debug('[Auth] A presented key was refused', { code: outcome.reason });
  }
  return outcome;
}

async function decidePresentedKey(
  request: PresentedKeyRequest,
  options: Pick<VerifyRequestAuthOptions, 'sessionFreshness'>
): Promise<PresentedKeyOutcome> {
  const presented = presentedCredential(request);
  if (presented.kind === 'none') return { kind: 'none' };
  if (presented.kind === 'refused') return { kind: 'refused', reason: presented.reason };
  const auth = getAuth();
  if (auth && mayCarrySessionCookie(request.headers.cookie ?? '')) {
    if (await verifySessionCookie(auth, request, options)) {
      return { kind: 'refused', reason: 'session-and-key' };
    }
  }
  const user = await verifyApiKeyBearer(presented.token, isProgramsOwnCall(request.headers));
  return user ? { kind: 'program', user } : { kind: 'refused', reason: 'not-verified' };
}

/** The body of the session gate's `401`. */
export const AUTH_REQUIRED_BODY = { error: 'Unauthorized', code: 'AUTH_REQUIRED' } as const;

/**
 * The session gate's `401`, saying how to sign in: on a hub, with a DorkOS
 * account (`services/core/hub/hub-sign-in.ts`), since a hub has no passwords;
 * over the network, with a one-time code from this computer (DOR-4744), since the network
 * takes no password. Elsewhere the app's own sign-in form.
 *
 * @param ingress - The listener the request came in on, when known.
 */
export function authRequiredBody(
  ingress?: RequestFacts['ingress']
): typeof AUTH_REQUIRED_BODY & { signInWith?: 'dorkos' | 'network-code' } {
  if (currentServerRole() === 'hub') return { ...AUTH_REQUIRED_BODY, signInWith: 'dorkos' };
  if (ingress === 'lan') return { ...AUTH_REQUIRED_BODY, signInWith: 'network-code' };
  return AUTH_REQUIRED_BODY;
}

/** What the session gate decided about one request. */
export type SessionGateDecision =
  /**
   * Let it through. `user` is set when the gate proved a person; on an agent
   * computer, `agentIdentity` when it proved an agent.
   */
  | { allowed: true; user?: RequestUser; agentIdentity?: AgentIdentity }
  /**
   * Answer `401` with {@link authRequiredBody}, or `403` with `refusal` when an
   * agent computer refuses a write it does not allow an agent.
   */
  | { allowed: false; refusal?: AgentComputerWriteRefusal };

/**
 * Decide whether a request may pass the session gate, and who it is.
 *
 * The chain (`http/api-chain.ts`) asks it for every request, `/mcp` among
 * them. What a request needs comes from where it came from
 * ({@link gateAccessFor}, ADR 261015-125850): a person at this computer passes
 * with nothing unless "Ask for a password on this computer too" is on, though a
 * session cookie it carries, beside the app's person proof, is still read and
 * set as its user; another
 * device always needs a session cookie or a per-user key; a relayed caller is
 * never admitted here. Writes bypass the signed cookie cache and check the
 * current server session without renewing it; GET/HEAD/OPTIONS keep cached
 * session reads.
 *
 * @param method - The request method.
 * @param path - The path the chain's router matches, without the query string.
 * @param request - The request's facts: headers (raw ones too, to count a
 *   repeated `Authorization`), TCP peer and ingress.
 * @param access - What the request needs; computed from `request` when omitted.
 * @returns The decision.
 */
export async function decideSessionGate(
  method: string,
  path: string,
  request: PresentedKeyRequest,
  access: GateAccess = gateAccessFor(request)
): Promise<SessionGateDecision> {
  // Normalize case before the gate checks. The router matches case-sensitively
  // today, but the server ran on Express for years, where `/API/sessions`
  // reached the same handler as `/api/sessions`; a gate that trusts the router's
  // case rule is one router change away from letting an uppercased prefix slip
  // past `isSessionGatedPath` to a gated route.
  const lowered = path.toLowerCase();

  // A sealed agent computer gates every path and admits no person: before the
  // exemptions below, which exist so a person can load the app and sign in.
  // It is handed the path as the router matches it, not `lowered`: it reads
  // what it refuses loosely and what it lets through exactly, case and all.
  if (access === 'agent') return decideAgentComputerGate(method, path, request.headers);

  // Only the API surface and the MCP endpoint are gated; SPA assets pass so the
  // login screen can load. The Better Auth endpoints and the health probe are
  // always reachable.
  if (!isSessionGatedPath(lowered) || isGateExemptPath(lowered, path, currentServerRole())) {
    return { allowed: true };
  }

  if (access === 'refused') return { allowed: false };

  // A signed cache may outlive a revoked session. Writes must observe the current
  // server row; GET/HEAD/OPTIONS keep the existing cache behavior for stream reads.
  const readOnly = ['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase());
  const freshness = readOnly ? {} : { sessionFreshness: 'server-store' as const };

  // A presented key is a program in every posture, and must verify
  // (`checkPresentedKey`). A path that takes credentials of its own keeps them.
  if (!takesItsOwnCredentials(lowered)) {
    const presented = await checkPresentedKey(request, freshness);
    if (presented.kind === 'refused') return { allowed: false };
    if (presented.kind === 'program') return { allowed: true, user: presented.user };
  }

  if (access === 'open') {
    // An open request passes with or without a session, but one it carries
    // is still read, so the person-only bars can tell the person from the
    // place (DOR-3330). Only a session cookie, never a key, and only beside
    // the person proof the app's own page holds: the cookie also reaches
    // every other port on this computer (`./person-proof.ts`).
    const auth = getAuth();
    if (!auth || !mayCarrySessionCookie(request.headers.cookie ?? '')) return { allowed: true };
    const user = await verifySessionCookie(auth, request, freshness);
    const proved =
      user?.sessionId !== undefined &&
      (await personProofMatches(user.sessionId, request.headers[PERSON_PROOF_HEADER]));
    return proved ? { allowed: true, user } : { allowed: true };
  }
  const user = await verifyRequestAuth(request, freshness);
  return user ? { allowed: true, user } : { allowed: false };
}

/**
 * The test-mode stand-ins for outside services that take bearers of their own:
 * the mock OAuth-protected MCP server's tokens (`routes/mock-mcp-oauth-server.ts`)
 * and the fake Cloud's inference stream, called with the fake token
 * (`startup/test-composition/compose-test-cloud.ts`). Mounted only in test
 * mode; anywhere else the path answers `404`.
 *
 * @internal Exported for testing.
 */
export const TEST_SERVICES_WITH_OWN_BEARERS: readonly string[] = [
  '/api/test/mcp-oauth',
  '/api/test/fake-inference',
];

/**
 * Whether a lowercased path takes credentials of its own, which are not
 * per-user keys: the outside MCP endpoint (its authorizer, `mcp-auth.ts`,
 * accepts the override key and the local token), and
 * {@link TEST_SERVICES_WITH_OWN_BEARERS}. The gate decides these as it did
 * before DOR-5313.
 */
function takesItsOwnCredentials(lowered: string): boolean {
  return (
    lowered === '/mcp' ||
    lowered.startsWith('/mcp/') ||
    // On a path segment boundary: `/api/test/mcp-oauth-x` is not one of them.
    TEST_SERVICES_WITH_OWN_BEARERS.some(
      (prefix) => lowered === prefix || lowered.startsWith(`${prefix}/`)
    )
  );
}

/**
 * The session-cookie leg of {@link verifyRequestAuth}: the signed-in person,
 * or `null` when no session works for this request on its route.
 */
async function verifySessionCookie(
  auth: NonNullable<ReturnType<typeof getAuth>>,
  req: Pick<RequestFacts, 'headers' | 'peerAddress' | 'ingress'>,
  options: VerifyRequestAuthOptions
): Promise<RequestUser | null> {
  try {
    const result = await auth.api.getSession({
      headers: fromNodeHeaders(req.headers),
      // Just after a restart, nothing remembers which sign-ins ended before it,
      // so the cached copy is not trusted (`./sessions/live-connections.ts`).
      ...(options.sessionFreshness === 'server-store'
        ? { query: { disableCookieCache: true, disableRefresh: true } }
        : inRestartWindow()
          ? { query: { disableCookieCache: true } }
          : {}),
    });
    // A public-computer sign-in never outlives its day, whatever its expiry
    // says (`public-computer.ts`).
    if (result?.user?.id && !(result.session && publicComputerSessionExpired(result.session))) {
      // Only on the route it was made on; anywhere else it is no session. A
      // session that just ended is no session either, though its cached
      // snapshot still vouches for it (`./sessions/live-connections.ts`).
      const route = requestSessionRoute(req);
      if (
        route !== null &&
        result.session &&
        sessionWorksOn(result.session, route) &&
        !sessionRecentlyEnded(result.session.id)
      ) {
        // Its idle limit counts from here (`./sessions/network-activity.ts`).
        if (route === 'lan') noteNetworkSessionUsed(result.session.id);
        return {
          userId: result.user.id,
          credential: 'cookie',
          sessionId: result.session.id,
          route,
        };
      }
    }
  } catch (error) {
    logger.debug('[Auth] Session cookie verification failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  }

  return null;
}
