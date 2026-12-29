/**
 * The spaces experiment (DOR-2740) and its one exception, the official space (spec
 * `official-community-space` D5), as the server's route gates.
 *
 * Every route that reaches a space (a Community on another server) sits behind one of the gates
 * below, mounted where DOR-2740 mounted its whole-feature gate: `/api/communities`,
 * `/api/community-connections` and `/api/cloud/communities`. While the experiment is off each
 * refuses with 404 {@link SPACES_DISABLED_CODE}, so a client can tell "this feature is off" from
 * "that space does not exist", except for what the official space needs. This machine's own
 * rooms never pass through here. Nothing is deleted while spaces are off: turning them back on
 * finds every connection where it was left.
 *
 * @module middleware/spaces-enabled
 */
import type { IncomingMessage } from 'node:http';
import type { HttpBindings } from '@hono/node-server';
import type { MiddlewareHandler } from 'hono';
import type { CommunityRef } from '@dorkos/shared/community-adapter';
import type { SpaceGate as SpaceGateRule } from '@dorkos/shared/capabilities';
import type { Problem } from '@dorkos/shared/problem';
import { problem, problemBody } from '@dorkos/http-kit';
import { spacesEnabled } from '../services/communities/spaces-config.js';
import { getOfficialSpace } from '../services/communities/remote/state.js';

export { spacesEnabled };

/** The problem code a space route answers with while the spaces experiment is off. */
const SPACES_DISABLED_CODE = 'spaces_disabled';

/**
 * `spaceReachable(ref)` (spec `official-community-space` D5): whether one space may be reached
 * right now. True while the spaces experiment is on, and for the official space whatever the
 * experiment says. Every space surface that names a connection asks this, not the experiment
 * alone.
 *
 * @param ref - The local connection ref.
 */
export function spaceReachable(ref: CommunityRef): boolean {
  return getOfficialSpace().reachable(ref);
}

/** The sentence of the 404 problem every space route answers with while spaces are off. */
const SPACES_DISABLED_DETAIL =
  'Spaces are switched off. Turn them on in Settings → Advanced → Experiments.';

/**
 * What a space gate asks about the official space (spec `official-community-space` D5). The
 * production answer is {@link getOfficialSpace}; a test passes its own.
 */
export interface SpaceAccess {
  /** `spaceReachable(ref)`: the experiment is on, or this is the official space. */
  reachable(ref: CommunityRef): boolean;
  /** Whether a typed link is the configured official link. */
  isOfficialLink(url: string): boolean;
  /** The official link's origin, or `null` when there is no official space. */
  origin(): string | null;
}

/** What a space gate decided about one request. */
type GateDecision =
  /** Refuse it: 404 {@link SPACES_DISABLED_CODE}. */
  | { pass: false }
  /** Let it through; `officialOrigin` is set when only the official space may be answered. */
  | { pass: true; officialOrigin?: string };

/**
 * Names the connection a request is about (its `:ref`), `'official-only'` for a request the
 * router itself narrows to the official space, or `null` for one that stays off.
 */
type GateRule = (
  method: string,
  segments: readonly string[],
  body: unknown,
  access: SpaceAccess
) => string | null;

/**
 * Decide one space router's gate (spec `official-community-space` D5). DOR-2740 gated each of
 * these routers whole at its mount; this keeps that mount and the same refusal, and lets
 * through, while the experiment is off, only what the official space needs. A `:ref` passes
 * only when `spaceReachable(ref)` says so, so a route added later under a ref is covered by
 * construction, and one added without a ref is off until the rule says otherwise.
 *
 * @param rule - What this router lets through for the official space.
 * @param method - The request method, as sent (`HEAD` is not `GET`).
 * @param path - The request path below the router's mount.
 * @param body - The parsed request body, for a rule that reads one.
 * @param access - The official-space answer.
 */
function decideSpaceGate(
  rule: GateRule,
  method: string,
  path: string,
  body: unknown,
  access: SpaceAccess
): GateDecision {
  if (spacesEnabled()) return { pass: true };
  // No official space configured: the exception is dormant and every request refuses, exactly
  // as DOR-2740 shipped it.
  const origin = access.origin();
  if (origin === null) return { pass: false };
  const decision = rule(method, path.split('/').filter(Boolean), body, access);
  if (decision === 'official-only') return { pass: true, officialOrigin: origin };
  if (decision !== null && access.reachable(decision as CommunityRef)) return { pass: true };
  return { pass: false };
}

/**
 * The official space's origin, for a request a gate let through for the official space alone.
 * Keyed by the raw request, so nothing outlives it.
 */
const officialOrigins = new WeakMap<IncomingMessage, string>();

/**
 * What a space gate reads: the raw Node request, and the body the chain parsed (`c.var.body`,
 * `http/request-body.ts`), for a rule that reads one.
 */
type SpaceGateEnv = { Bindings: HttpBindings; Variables: { body?: unknown } };

/**
 * One space router's gate on the Hono chain; see {@link decideSpaceGate}. Mount it with
 * `use('<mount>/*', …)`: it reads the path below that mount, so it covers the mount itself and
 * every path under it, a route there or not.
 */
function spaceGate<E extends SpaceGateEnv>(
  rule: GateRule,
  access: () => SpaceAccess
): MiddlewareHandler<E> {
  return async (c, next) => {
    const mount = c.req.routePath.replace(/\/\*$/, '');
    const below = c.req.path.slice(mount.length);
    const decision = decideSpaceGate(rule, c.req.method, below, c.get('body'), access());
    if (!decision.pass) return problem(c, SPACES_DISABLED_CODE, { detail: SPACES_DISABLED_DETAIL });
    if (decision.officialOrigin !== undefined) {
      officialOrigins.set(c.env.incoming, decision.officialOrigin);
    }
    await next();
  };
}

/** The `ref` a JSON body names, or `null`. */
function bodyRef(body: unknown): string | null {
  const ref = (body as { ref?: unknown } | undefined)?.ref;
  return typeof ref === 'string' && ref ? ref : null;
}

/**
 * Gate for `/api/community-connections` while spaces are off: the list (narrowed to the official
 * row), starting a pairing from the official link only, the navigation reads and writes about
 * the official space, and every `/:ref` route for the official connection.
 *
 * @param access - The official-space answer, read per request.
 */
export function gateCommunityConnections<E extends SpaceGateEnv>(
  access: () => SpaceAccess = getOfficialSpace
): MiddlewareHandler<E> {
  return spaceGate((method, segments, body, current) => {
    if (segments.length === 0) {
      if (method === 'GET') return 'official-only';
      if (method === 'POST') {
        const url = (body as { url?: unknown } | undefined)?.url;
        return typeof url === 'string' && current.isOfficialLink(url) ? 'official-only' : null;
      }
      return null;
    }
    if (segments[0] === 'navigation') {
      const [, second, third] = segments;
      if (segments.length === 1) return method === 'GET' ? 'official-only' : null;
      if (segments.length === 2 && second === 'installation')
        return method === 'PUT' ? 'official-only' : null;
      if (segments.length === 2 && (second === 'move' || second === 'destination'))
        return bodyRef(body);
      if (segments.length === 3 && third === 'destination') return second ?? null;
      return null;
    }
    return segments[0] ?? null;
  }, access);
}

/**
 * Gate for `/api/communities`: every route there names a connection as its first segment, so
 * with spaces off only the official one answers.
 *
 * @param access - The official-space answer, read per request.
 */
export function gateRemoteCommunities<E extends SpaceGateEnv>(
  access: () => SpaceAccess = getOfficialSpace
): MiddlewareHandler<E> {
  return spaceGate((_method, segments) => segments[0] ?? null, access);
}

/**
 * Gate for what `/api/cloud/communities` still serves by hand: with spaces off nothing there
 * answers. The one read about the official space's server is a capability with a check of its own
 * ({@link officialSpaceRefusal}).
 */
export function gateCloudCommunities<E extends SpaceGateEnv>(): MiddlewareHandler<E> {
  return spaceGate(() => null, getOfficialSpace);
}

/** The problem everything about a space answers with while spaces are off. */
export function spacesOffProblem(): Problem {
  return problemBody(SPACES_DISABLED_CODE, { detail: SPACES_DISABLED_DETAIL });
}

/**
 * What a read about the official space alone answers first (`http.precheck: 'official-space'`,
 * spec `official-community-space` D5): nothing while spaces are on, or while they are off and an
 * official space is configured. A `HEAD` is refused while they are off, as the group's gate
 * always refused it.
 *
 * @param method - The request's method, as sent.
 * @param access - The official-space answer, read per request.
 * @returns The `404`, or `undefined` to go on.
 */
export function officialSpaceRefusal(
  method: string,
  access: () => Pick<SpaceAccess, 'origin'> = getOfficialSpace
): Problem | undefined {
  if (spacesEnabled()) return undefined;
  return method === 'HEAD' || access().origin() === null ? spacesOffProblem() : undefined;
}

/** What a call says about the space it is for, as a `spaceGate` reads it. */
export interface SpaceCall {
  /** The request's method, as sent. */
  readonly method: string;
  /** Every space the call names: its path's or its input's, raw and as the schema reads it. */
  readonly refs: readonly unknown[];
  /** The link the call names. */
  readonly url: unknown;
}

/**
 * What a capability about spaces answers first (`http.spaceGate`): nothing while spaces are on.
 * While they are off, only the official space answers, and every space the call names must be it.
 *
 * @param gate - The capability's declared gate.
 * @param call - What the call names.
 * @param access - The official-space answer, read per request.
 * @returns The `404`, or `undefined` to go on.
 */
export function spaceGateRefusal(
  gate: SpaceGateRule,
  call: SpaceCall,
  access: () => SpaceAccess = getOfficialSpace
): Problem | undefined {
  if (spacesEnabled()) return undefined;
  const official = access();
  if (official.origin() === null) return spacesOffProblem();
  const passes = {
    ref: () =>
      call.refs.length > 0 &&
      call.refs.every((ref) => typeof ref === 'string' && official.reachable(ref as CommunityRef)),
    'official-link': () => typeof call.url === 'string' && official.isOfficialLink(call.url),
    // A list's `HEAD` stays off, as the hand gate kept it.
    'official-only': () => call.method !== 'HEAD',
  }[gate]();
  return passes ? undefined : spacesOffProblem();
}

/**
 * The official space's origin when a space gate let this request through for it alone, or
 * `null` when spaces are on. A route that answers with a list narrows it to the official space
 * when this is set, so the gate and the route agree on one rule without the route reading config
 * itself.
 *
 * @param c - The request's context.
 */
export function officialOnlyOrigin(c: { env: HttpBindings }): string | null {
  return officialOrigins.get(c.env.incoming) ?? null;
}
