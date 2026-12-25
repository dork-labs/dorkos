/**
 * The network level (F4 part 3, DOR-2969; plan `2026-10-accounts-and-devices`).
 *
 * A person signed in over the network reaches DorkOS over plain `http` on the local
 * network, where anyone on the same network can watch or relay the traffic.
 * The level is about that proof, not the place (DOR-3172): the same person on
 * the own tunnel, managed remote access or `https` gets what the desk gets
 * (`isOnEncryptedConnection` in `../gate-policy.ts`). So a network sign-in gets
 * a lower level: it can chat, read, and deny an approval. A yes to one is refused
 * at its own route (`refuseApprovalYesFromNetwork`, DOR-3648). It is refused (403,
 * {@link NOT_FROM_NETWORK}) on everything in {@link NETWORK_REFUSED_ROUTES}:
 *
 * - **the terminal**, over HTTP and its WebSocket;
 * - **file writes**: the file editor's saves, creating, moving and deleting
 *   files, a room's files, and recovering a failed save. Chat attachments are
 *   chat, and stay allowed;
 * - **API keys**, all of `/api/auth/api-key/*` and `/api/programs/*`, reads included: a key is not
 *   bound to a route, so one made or read here would work from anywhere;
 * - **`/mcp` and A2A by cookie**: an agent tool brings its own key, never a
 *   person's network sign-in;
 * - **Owner-only front-door settings**: remote access and the own tunnel,
 *   network access itself, the session relay, runtime credentials and sign-ins, package
 *   sources, and the password. `PATCH /api/config` carries front-door settings
 *   in its body, so that route runs the front-door bar on them itself
 *   (`refuseFrontDoorChange` in `lib/caller-authority.ts`), which refuses
 *   the network as it refuses every caller neither at this computer nor on an
 *   encrypted connection;
 * - **the host itself**, including its private prepared-chat controls.
 * - **MCP tokens and app keys**, plus **signing out everywhere**.
 * - **Publishing and sharing pages** and the DorkOS Publish key, which put this
 *   computer's files on the web, let people open them, and hold the account's credential.
 *
 * A few connection writes that only take power away pass the list on to
 * their route, which keeps them to the owner's own sign-in
 * ({@link NETWORK_OWNER_LOWERING_ROUTES}).
 *
 * A request is at the network level when the network listener admitted it (its
 * ingress mark, read by the request classifier). A network sign-in works only on
 * that listener (`./session-route.ts`), so this covers every request it
 * can make, and an API key or a request with no credential arriving the same
 * way is held to the same level.
 *
 * It runs in two places, from the one list: the HTTP chain
 * ({@link networkLevelMiddleware}, ahead of Better Auth so `/api/auth/*` is
 * covered) and the WebSocket upgrade router ({@link refuseUpgradeFromNetwork}).
 *
 * @module services/core/auth/sessions/network-level
 */
import type { IncomingMessage } from 'node:http';
import type { MiddlewareHandler } from 'hono';
import { problem } from '@dorkos/http-kit';
import type { ApiEnv } from '../../../../http/api-chain.js';
import { honoRequestFacts } from '../../../../http/request-facts.js';
import { classifyRequest, type ClassifierFacts } from '../../../../lib/request-classifier.js';
import { currentServerRole } from '../../../../lib/server-role.js';
import { upgradeFacts } from '../../streams/stream-upgrade-auth.js';
import { mayCarrySessionCookie } from './session-route.js';

/** Refusal code for an action a network sign-in may not take. */
export const NOT_FROM_NETWORK = 'NOT_FROM_NETWORK';

/**
 * What a network sign-in reads when an action's tier is beyond its level: a
 * capability that acts or destroys, called directly, or a destructive one
 * approved. Those two checks live where the tier is known
 * (`routes/capabilities-invoke.ts`, `routes/approvals.ts`), not in the list.
 */
export const NETWORK_ACTION_REFUSAL = 'Do this at this computer.';

/**
 * What a network sign-in reads when it answers with a standing yes: an
 * approval's "Always allow", a tool prompt's always-allow, an extension's "next
 * time, on its own". From the network an answer is Allow once or Deny, never a yes
 * that outlives the request (DOR-2969).
 */
export const NETWORK_STANDING_YES_REFUSAL = 'Always allow is only available at this computer.';

/**
 * The refusal for a standing yes from the network, or `undefined` when the request
 * is not from the network or the answer is not a standing one.
 *
 * @param facts - The request's TCP peer, raw headers and ingress.
 * @param standing - Whether the answer would outlive this request.
 */
export function refuseStandingYesFromNetwork(
  facts: ClassifierFacts,
  standing: boolean
): { error: string; code: typeof NOT_FROM_NETWORK } | undefined {
  if (!standing || !isFromNetwork(facts)) return undefined;
  return { error: NETWORK_STANDING_YES_REFUSAL, code: NOT_FROM_NETWORK };
}

/** What kind of action a refused route is, for tests and the audit of the list. */
export type NetworkRefusedSurface =
  | 'terminal'
  | 'file-writes'
  | 'api-keys'
  | 'mcp'
  | 'a2a'
  | 'front-door'
  | 'host'
  | 'publishing'
  | 'sign-out-all'
  | 'spending'
  | 'work-queue';

/** One refused route pattern, and why. */
export interface NetworkRefusedRoute {
  /** What kind of action it is. */
  readonly surface: NetworkRefusedSurface;
  /** The methods it covers: `all`, the ones that change something, or `DELETE`. */
  readonly methods: 'all' | 'writes' | 'deletes';
  /** Matched against the normalized path (lower case, single slashes, no trailing one). */
  readonly pattern: RegExp;
  /**
   * Refused when the request carries a session cookie or no `Authorization`
   * header. A bearer with no cookie at all is left to the surface's own key
   * check, which on the network never accepts a cookie (`middleware/mcp-auth.ts`).
   */
  readonly cookieOnly?: boolean;
  /** The sentence the person reads. */
  readonly reason: string;
  /**
   * Passes a request on to the route when every spelling of it names one of
   * {@link NETWORK_OWNER_LOWERING_ROUTES}. The list can't see who is asking,
   * so this allows nothing by itself: the route then refuses anyone but the
   * owner's own sign-in, and any raise.
   */
  readonly passesOwnerLowering?: true;
}

/** Where a refused action can be done instead, as every reason ends. */
const ON_THE_COMPUTER = 'at this computer.';

/** Every route a network sign-in is refused on. The single source of the level. */
export const NETWORK_REFUSED_ROUTES: readonly NetworkRefusedRoute[] = [
  {
    // Private browser metadata is read only for the owner over a trusted connection.
    surface: 'host',
    methods: 'writes',
    pattern: /^\/api\/your-browser\/profile-scans$/,
    reason: `Find browser profiles ${ON_THE_COMPUTER}`,
  },
  // A queue starts to-do turns later with nobody watching, at the agent's own level,
  // so turning one on or raising its target is a standing grant (DOR-3462). The stop goes with
  // it, so this list stays one rule: every queue write is made at the computer.
  {
    surface: 'work-queue',
    methods: 'writes',
    pattern: /^\/api\/agents\/[^/]+\/work-queue(?:\/|$)/,
    reason: `A work queue can be changed only ${ON_THE_COMPUTER}`,
  },
  {
    surface: 'work-queue',
    methods: 'writes',
    pattern: /^\/api\/work-queues(?:\/|$)/,
    reason: `Work queues can be stopped only ${ON_THE_COMPUTER}`,
  },
  {
    surface: 'terminal',
    methods: 'all',
    pattern: /^\/api\/terminal(?:\/|$)/,
    reason: `The terminal opens only ${ON_THE_COMPUTER}`,
  },
  {
    surface: 'file-writes',
    methods: 'writes',
    pattern: /^\/api\/files(?:\/|$)/,
    reason: `Files can be changed only ${ON_THE_COMPUTER}`,
  },
  {
    surface: 'file-writes',
    methods: 'writes',
    pattern: /^\/api\/rooms\/[^/]+\/files(?:\/|$)/,
    reason: `Files can be changed only ${ON_THE_COMPUTER}`,
  },
  {
    surface: 'file-writes',
    methods: 'writes',
    pattern: /^\/api\/canvas\/docs\/[^/]+\/file-saves(?:\/|$)/,
    reason: `Files can be changed only ${ON_THE_COMPUTER}`,
  },
  {
    surface: 'api-keys',
    methods: 'all',
    pattern: /^\/api\/auth\/api-key(?:\/|$)/,
    reason: `API keys are managed only ${ON_THE_COMPUTER}`,
  },
  // A program is an API key with its settings (DOR-5313): the same, reads included.
  {
    surface: 'api-keys',
    methods: 'all',
    pattern: /^\/api\/programs(?:\/|$)/,
    reason: `API keys are managed only ${ON_THE_COMPUTER}`,
  },
  {
    surface: 'mcp',
    methods: 'all',
    pattern: /^\/mcp(?:\/|$)/,
    cookieOnly: true,
    reason: 'Agent tools need their own key, not a sign-in from your network.',
  },
  {
    surface: 'a2a',
    methods: 'all',
    pattern: /^\/a2a(?:\/|$)/,
    cookieOnly: true,
    reason: 'Agent tools need their own key, not a sign-in from your network.',
  },
  {
    surface: 'front-door',
    methods: 'writes',
    pattern: /^\/api\/(?:remote-access|tunnel|lan-access|session-relay)(?:\/|$)/,
    reason: `Change how DorkOS is reached ${ON_THE_COMPUTER}`,
  },
  {
    surface: 'front-door',
    methods: 'writes',
    pattern: /^\/api\/runtimes(?:\/|$)/,
    reason: `Change sign-ins and keys ${ON_THE_COMPUTER}`,
  },
  {
    surface: 'front-door',
    methods: 'writes',
    pattern: /^\/api\/(?:marketplace\/sources|extensions\/trusted-sources)(?:\/|$)/,
    reason: `Change where code comes from ${ON_THE_COMPUTER}`,
  },
  {
    surface: 'front-door',
    methods: 'writes',
    pattern: /^\/api\/auth\/(?:change-password|set-password|change-email)(?:\/|$)/,
    reason: `Change the password ${ON_THE_COMPUTER}`,
  },
  {
    surface: 'host',
    methods: 'all',
    pattern: /^\/api\/runtime-control(?:\/|$)/,
    reason: NETWORK_ACTION_REFUSAL,
  },
  {
    surface: 'host',
    methods: 'writes',
    pattern: /^\/api\/admin(?:\/|$)/,
    reason: `Reset or restart DorkOS ${ON_THE_COMPUTER}`,
  },
  {
    surface: 'host',
    methods: 'writes',
    pattern:
      /^\/api\/(?:harness\/(?:syncs|adopt)|workspaces|directory|agents|agents\/current\/migrate-persona)$/,
    reason: `Change folders and agents' setup ${ON_THE_COMPUTER}`,
  },
  {
    surface: 'host',
    methods: 'writes',
    pattern:
      /^\/api\/extensions\/(?:rescans|approve-set|[^/]+\/(?:enabled|init-server|restart|run-approval|dismiss-approval|installation|forget|move-out|secrets|settings|project-settings|room-access|forward-agents|forward\/pending))(?:\/|$)/,
    reason: `Turn on and set up extensions ${ON_THE_COMPUTER}`,
  },
  {
    surface: 'host',
    methods: 'writes',
    pattern:
      /^\/api\/marketplace\/(?:packages\/[^/]+\/(?:install|uninstall|update-checks|keep-files|reversal)|held-back\/[^/]+\/decision|updates|dev-links)(?:\/|$)/,
    reason: `Install and remove packages ${ON_THE_COMPUTER}`,
  },
  {
    // A server for every agent runs in every agent's session (DOR-3213).
    surface: 'host',
    methods: 'writes',
    pattern: /^\/api\/mcp-servers(?:\/|$)/,
    reason: `Add and change MCP servers for every agent ${ON_THE_COMPUTER}`,
  },
  {
    surface: 'host',
    methods: 'writes',
    pattern: /^\/api\/shapes\/[^/]+\/applications$/,
    reason: `Change folders and agents' setup ${ON_THE_COMPUTER}`,
  },
  {
    // Removing a workspace can run its removal hooks.
    surface: 'host',
    methods: 'deletes',
    pattern: /^\/api\/workspaces\/[^/]+$/,
    reason: `Change folders and agents' setup ${ON_THE_COMPUTER}`,
  },
  {
    // Linking mints, and unlinking clears, the account key this computer holds.
    surface: 'front-door',
    methods: 'writes',
    pattern: /^\/api\/cloud\/(?:link-flows|account-link)$/,
    reason: `Change sign-ins and keys ${ON_THE_COMPUTER}`,
  },
  {
    surface: 'host',
    methods: 'writes',
    pattern: /^\/api\/(?:templates(?:\/|$)|mesh\/(?!agents\/[^/]+\/heartbeat$))/,
    reason: `Change folders and agents' setup ${ON_THE_COMPUTER}`,
  },
  {
    // Chat app bots hold a token and decide which outside chats reach an agent.
    surface: 'front-door',
    methods: 'writes',
    pattern:
      /^\/api\/relay\/(?:adapters|bindings|endpoints|unclaimed-chats\/[^/]+\/binding)(?:\/|$)/,
    reason: `Change who reaches your agents ${ON_THE_COMPUTER}`,
  },
  {
    // An agent's send policy decides which programs, agents and outside peers
    // may message it directly (spec `send-to-an-agent` §10.1, DOR-5314).
    surface: 'front-door',
    methods: 'writes',
    pattern: /^\/api\/agents\/[^/]+\/send-policy$/,
    reason: `Change who reaches your agents ${ON_THE_COMPUTER}`,
  },
  {
    // A connected app holds a sign-in to an outside account; using one
    // directly acts in that account, as an `act` capability would. Undoing an
    // agent's access change can give access back, so it is refused here too,
    // and so is a person letting a mini app read an account (DOR-3547).
    surface: 'front-door',
    methods: 'writes',
    pattern:
      /^\/api\/connectors\/(?:connections|reconciliation|executions|cli|agent-requests|access-changes|mini-app-access\/decision)(?:\/|$)/,
    reason: `Manage connected apps ${ON_THE_COMPUTER}`,
    passesOwnerLowering: true,
  },
  {
    // The monthly spend limit and an app's price decide how much money leaves
    // with no card, so only the person at the computer changes them (DOR-4204).
    surface: 'spending',
    methods: 'writes',
    pattern: /^\/api\/connectors\/spending(?:\/|$)/,
    reason: `Change spending limits ${ON_THE_COMPUTER}`,
  },
  {
    surface: 'file-writes',
    methods: 'writes',
    pattern: /^\/api\/rooms\/[^/]+\/(?:repo|canvas\/documents\/[^/]+\/diff)(?:\/|$)/,
    reason: `Files can be changed only ${ON_THE_COMPUTER}`,
  },
  {
    surface: 'file-writes',
    methods: 'writes',
    pattern: /^\/api\/diff\/revert$/,
    reason: `Files can be changed only ${ON_THE_COMPUTER}`,
  },
  {
    surface: 'api-keys',
    methods: 'writes',
    pattern: /^\/api\/config\/mcp\/(?:reveal|rotate)-token$/,
    reason: `API keys are managed only ${ON_THE_COMPUTER}`,
  },
  {
    surface: 'front-door',
    methods: 'writes',
    pattern: /^\/api\/connectors\/providers\/[^/]+\/credential$/,
    reason: `Change sign-ins and keys ${ON_THE_COMPUTER}`,
  },
  {
    // Publishing puts a copy of this computer's files on the web with the account's
    // DorkOS Publish key (DOR-4841): a preview, a publish and a new version, and the
    // key set or removed, happen where the owner is. So does sharing a page by password or
    // by its link, adding someone to its list, or making a new password, which lets new people in.
    // A take-down and stopping sharing only
    // narrow who can open a page, so they follow the usual rule (Security, PS5 item 3).
    surface: 'publishing',
    methods: 'writes',
    pattern:
      /^\/api\/(?:(?:page-previews|publishing-key)(?:\/|$)|pages(?:\/[^/]+\/(?:versions|password|new-password|shared-link|list-entries))?$)/,
    reason: `Publish and share pages and change the DorkOS Publish key ${ON_THE_COMPUTER}`,
  },
  {
    // A promise's due beat runs at the agent's own level (DOR-3037).
    surface: 'host',
    methods: 'writes',
    pattern: /^\/api\/agents\/[^/]+\/todo-promises$/,
    reason: `Record an agent's promises ${ON_THE_COMPUTER}`,
  },
  {
    surface: 'sign-out-all',
    methods: 'writes',
    pattern: /^\/api\/devices\/sessions$/,
    reason: `Sign out everywhere ${ON_THE_COMPUTER}`,
  },
  {
    // Which device may sign in, and what it may do, is set at the computer (DOR-4744).
    surface: 'front-door',
    methods: 'all',
    pattern: /^\/api\/devices\/(?:sign-in-requests|sessions\/[^/]+\/runs-agents)(?:\/|$)/,
    reason: `Approve devices ${ON_THE_COMPUTER}`,
  },
  {
    // The owner's passkeys and authenticator apps (DOR-3647).
    surface: 'front-door',
    methods: 'all',
    pattern: /^\/api\/owner-factors(?:\/|$)/,
    reason: `Change sign-in checks ${ON_THE_COMPUTER}`,
  },
  {
    surface: 'sign-out-all',
    methods: 'writes',
    pattern: /^\/api\/auth\/revoke-(?:other-)?sessions(?:\/|$)/,
    reason: `Sign out everywhere ${ON_THE_COMPUTER}`,
  },
  {
    // What teammates' turns in a space may cost is the owner's money. Raising
    // it is a spend, so it is set where the password was typed, never from a
    // phone that only has a session cookie.
    surface: 'spending',
    methods: 'writes',
    pattern: /^\/api\/community-connections\/[^/]+\/teammate-spend$/,
    reason: `Change spending limits ${ON_THE_COMPUTER}`,
  },
  {
    // A command in an agent's own shell reaches the chat's connected apps (DOR-5645). The
    // `agent-shell` bar already refuses anything not from this computer; this row keeps the
    // network level saying so too, on every method.
    surface: 'front-door',
    methods: 'all',
    pattern: /^\/api\/shell(?:\/|$)/,
    reason: `Agents use their connected apps from their shell only ${ON_THE_COMPUTER}`,
  },
];

/** One connection write the owner's own sign-in may make from the network. */
interface NetworkOwnerLoweringRoute {
  /** The one method it covers. */
  readonly method: 'POST' | 'PUT' | 'DELETE';
  /** Matched against the normalized path, as {@link NetworkRefusedRoute.pattern}. */
  readonly pattern: RegExp;
}

/**
 * The connection writes the list passes on from the network (DOR-4977,
 * Security t2d 12-04): each only takes power away, and the owner can undo
 * each from the network. Pause, leave an agent out, stop sharing with every
 * agent, take back an agent's yes, remove an event subscription, and turn
 * writes back off (the route refuses turning it on). The route refuses
 * anyone but the owner's own sign-in on a device they let run agents, and
 * any raise (`routes/network-owner-lowers.ts`). Disconnecting stays refused: undoing
 * it needs a new sign-in.
 */
const NETWORK_OWNER_LOWERING_ROUTES: readonly NetworkOwnerLoweringRoute[] = [
  { method: 'POST', pattern: /^\/api\/connectors\/connections\/[^/]+\/pause$/ },
  { method: 'PUT', pattern: /^\/api\/connectors\/connections\/[^/]+\/exclusions\/[^/]+$/ },
  { method: 'DELETE', pattern: /^\/api\/connectors\/connections\/[^/]+\/every-agent$/ },
  {
    method: 'DELETE',
    pattern: /^\/api\/connectors\/connections\/[^/]+\/agent-allowances\/[^/]+$/,
  },
  {
    method: 'DELETE',
    pattern: /^\/api\/connectors\/connections\/[^/]+\/events\/subscriptions\/[^/]+$/,
  },
  { method: 'PUT', pattern: /^\/api\/connectors\/connections\/[^/]+\/writes-back$/ },
];

/**
 * Whether every spelling of a request names one owner-lowering route. One
 * spelling that names anything else keeps the list's refusal.
 */
function isOwnerLowering(method: string, normalized: readonly string[]): boolean {
  return normalized.every((path) =>
    NETWORK_OWNER_LOWERING_ROUTES.some(
      (route) => route.method === method && route.pattern.test(path)
    )
  );
}

/** Methods that only read. Everything else is a write. */
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** A refusal at the network level. */
export interface NetworkLevelRefusal {
  /** Always 403. */
  readonly status: 403;
  /** Always {@link NOT_FROM_NETWORK}. */
  readonly code: typeof NOT_FROM_NETWORK;
  /** The plain sentence the person reads. */
  readonly error: string;
  /** Which refused route matched. */
  readonly surface: NetworkRefusedSurface;
}

/** One request, as the level reads it. */
export interface NetworkLevelRequest {
  /** The HTTP method (`GET` for a WebSocket upgrade). */
  readonly method: string;
  /**
   * Every spelling of the path a router might act on: the raw one and the
   * decoded one. A match on any of them refuses.
   */
  readonly paths: readonly string[];
  /** The request's TCP peer, raw headers and ingress. */
  readonly facts: ClassifierFacts;
}

/**
 * Whether a request is at the network level: the network listener admitted it.
 *
 * @param facts - The request's TCP peer, raw headers and ingress.
 */
export function isFromNetwork(facts: ClassifierFacts): boolean {
  return classifyRequest(facts, currentServerRole()).route === 'lan';
}

/**
 * A path as a lenient router might read it: lower case, doubled slashes
 * collapsed, the trailing slash and any query dropped.
 */
function normalizePath(path: string): string {
  const bare = path.split('?')[0] ?? '';
  return bare
    .toLowerCase()
    .replace(/\/{2,}/g, '/')
    .replace(/\/$/, '');
}

/**
 * The refused route a request matches, ignoring where it came from. Pure.
 *
 * @param method - The HTTP method.
 * @param paths - Every spelling of the path (see {@link NetworkLevelRequest.paths}).
 * @param keyOnly - Whether the request carries an `Authorization` header and
 *   no session cookie, so only a key can speak for it.
 */
export function matchNetworkRefusedRoute(
  method: string,
  paths: readonly string[],
  keyOnly: boolean
): NetworkRefusedRoute | undefined {
  const upper = method.toUpperCase();
  const write = !READ_METHODS.has(upper);
  const normalized = paths.map(normalizePath);
  const covers = (route: NetworkRefusedRoute): boolean =>
    route.methods === 'all' || (route.methods === 'writes' ? write : upper === 'DELETE');
  const lowering = isOwnerLowering(upper, normalized);
  return NETWORK_REFUSED_ROUTES.find(
    (route) =>
      covers(route) &&
      !(route.cookieOnly && keyOnly) &&
      !(route.passesOwnerLowering && lowering) &&
      normalized.some((path) => route.pattern.test(path))
  );
}

/**
 * The refusal for a request at the network level that matches a refused route,
 * or `undefined` when it may go on.
 *
 * @param request - The request.
 */
export function networkLevelRefusal(request: NetworkLevelRequest): NetworkLevelRefusal | undefined {
  if (!isFromNetwork(request.facts)) return undefined;
  const { authorization, cookie } = request.facts.headers;
  const keyOnly = authorization !== undefined && !mayCarrySessionCookie(cookie ?? '');
  const route = matchNetworkRefusedRoute(request.method, request.paths, keyOnly);
  if (!route) return undefined;
  return { status: 403, code: NOT_FROM_NETWORK, error: route.reason, surface: route.surface };
}

/** Both spellings of a path: as sent, and decoded where it decodes. */
function pathSpellings(raw: string, decoded?: string): string[] {
  const spellings = [raw];
  if (decoded !== undefined) spellings.push(decoded);
  try {
    spellings.push(decodeURIComponent(raw));
  } catch {
    // A malformed escape: the raw spelling is still checked.
  }
  return spellings;
}

/**
 * The network level on the HTTP chain. Runs before Better Auth and the session
 * gate, so it reads the listener's mark rather than a resolved user.
 *
 * @returns The middleware.
 */
export function networkLevelMiddleware(): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    const raw = (c.env.incoming.url ?? c.req.path).split('?')[0] ?? c.req.path;
    const refusal = networkLevelRefusal({
      method: c.req.method,
      paths: pathSpellings(raw, c.req.path),
      facts: honoRequestFacts(c),
    });
    // The problem code; `refusal.code` keeps the spelling its other senders share.
    if (refusal) return problem(c, 'not_from_network', { detail: refusal.error });
    await next();
  };
}

/**
 * The network level on a WebSocket upgrade, which runs no chain.
 *
 * @param req - The upgrade request.
 * @param pathname - The parsed pathname the router routes on.
 * @returns The refusal, or `undefined` when the upgrade may go on.
 */
export function refuseUpgradeFromNetwork(
  req: Pick<IncomingMessage, 'headers' | 'socket' | 'url'>,
  pathname: string
): NetworkLevelRefusal | undefined {
  return networkLevelRefusal({
    method: 'GET',
    paths: [...pathSpellings((req.url ?? pathname).split('?')[0] ?? pathname), pathname],
    facts: upgradeFacts(req),
  });
}
