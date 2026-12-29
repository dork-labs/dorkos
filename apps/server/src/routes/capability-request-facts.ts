/**
 * The request facts a capability declares (`http.requestFacts`, DOR-4978 "gap E"): what the
 * mount reads from the real request for it, and refuses a request without.
 *
 * Both HTTP doors run this through the dispatcher (`capability-dispatch.ts`): the capability's
 * own REST path and `POST /api/capabilities/{id}/invoke` read the same header from the request
 * that arrived, so `/invoke` answers exactly as the REST path does. It runs right after the
 * caller bar, inside the bar's own check, so the order matches the hand guards these facts
 * came from (the owner first, then the window), and a held call's confirm reads its own request
 * afresh. Never from the input or the body. Compose lets only a capability behind a caller bar
 * declare a fact, and every such bar refuses below the mount, so no MCP or in-process call
 * reaches a handler that reads one.
 *
 * @module routes/capability-request-facts
 */
import { problemBody } from '@dorkos/http-kit';
import {
  CLIENT_ID_HEADER,
  CLIENT_ID_PATTERN,
  CLIENT_ID_REQUIRED,
  type HttpSurface,
} from '@dorkos/shared/capabilities';

import type { RequestFacts } from '../http/request-facts.js';
import type { CapabilityRequestFacts } from '../services/core/capabilities/index.js';
import type { ConfigWriteAuthority } from '../services/core/operator/config-write.js';
import { requirePersonAtThisComputer } from '../lib/caller-authority.js';
import { presentsProgramCredential } from '../lib/http/program-credential.js';
import { callerFactsFor } from './capability-caller-facts.js';
import type { CallerBarCheck } from './capability-person-bars.js';
import { settingsCallerOf } from './config-caller.js';
import { requestConfigWriteAuthority } from './config-write-authority.js';
import { assessFrontDoor } from '../lib/http/front-door-bar.js';

/**
 * The request's app window id (`X-Client-Id`), when it has a valid one.
 *
 * @param facts - The real inbound request's facts.
 * @returns The id, or `undefined` when the header is missing or not a valid id.
 */
function clientIdOf(facts: Pick<RequestFacts, 'headers'>): string | undefined {
  const raw = facts.headers[CLIENT_ID_HEADER];
  return typeof raw === 'string' && CLIENT_ID_PATTERN.test(raw) ? raw : undefined;
}

/**
 * The declared request facts' values for one request, for `context.request`: only the facts the
 * surface declares, and only those the request carried. `configWrite` and `frontDoorPerCall` ask
 * nothing of the request until the handler asks them, as their hand routes asked, and
 * `configCaller` works nothing out until the settings read asks. The answers about the caller it
 * declares (`http.callerFacts`) ride along the same way.
 *
 * @param facts - The real inbound request's facts.
 * @param http - The capability's HTTP surface, if it has one.
 */
export function requestFactValues(
  facts: RequestFacts,
  http: Pick<HttpSurface, 'requestFacts' | 'callerFacts'> | undefined
): Pick<
  CapabilityRequestFacts,
  'clientId' | 'configWrite' | 'configCaller' | 'frontDoorPerCall' | 'callerFacts'
> {
  const declared = http?.requestFacts ?? [];
  const clientId = declared.includes('clientId') ? clientIdOf(facts) : undefined;
  const configWrite: ConfigWriteAuthority | undefined = declared.includes('configWrite')
    ? {
        refuseOperatorOnly: (paths) => requestConfigWriteAuthority(facts).refuseOperatorOnly(paths),
      }
    : undefined;
  const callerFacts = callerFactsFor(facts, http);
  return {
    ...(callerFacts ? { callerFacts } : {}),
    ...(clientId === undefined ? {} : { clientId }),
    ...(configWrite ? { configWrite } : {}),
    ...(declared.includes('frontDoorPerCall')
      ? { frontDoorPerCall: () => assessFrontDoor(facts, 'network access') }
      : {}),
    ...(declared.includes('configCaller') ? { configCaller: () => settingsCallerOf(facts) } : {}),
  };
}

/**
 * The caller bar with the surface's declared request facts checked after it: a request the bar
 * lets through but that lacks a declared fact is refused `400 invalid_request`, before the input
 * is read. A surface that declares no fact gets its bar back unchanged.
 *
 * @param http - The capability's HTTP surface.
 * @param bar - Its caller bar, if it declares one (compose requires one beside a fact).
 */
export function withRequestFacts(
  http: Pick<HttpSurface, 'requestFacts'>,
  bar: CallerBarCheck | undefined
): CallerBarCheck | undefined {
  if (!bar || !http.requestFacts?.includes('clientId')) return bar;
  return (facts) => {
    const asked = bar(facts);
    if (!asked.ok || clientIdOf(facts) !== undefined) return asked;
    return { ok: false, problem: problemBody('invalid_request', { detail: CLIENT_ID_REQUIRED }) };
  };
}

/**
 * Add the request facts worked out only when a handler first reads them, and once, to the
 * answers `capabilityRequestFacts` (`capability-dispatch.ts`) built: a fact whose check records a
 * refusal (the person bar's missing session) must run only for a handler that asks.
 *
 * - `personAtThisComputer`: the person at this computer, or on an encrypted connection, with no
 *   program credential (`presentsProgramCredential`, `requirePersonAtThisComputer`): who goes on
 *   with no sheet while no owner exists, as the chat connection routes' `noOwnerRefusal` asked.
 *
 * @param answers - The answers built so far; they gain the getters.
 * @param facts - The real inbound request's facts.
 */
export function withLazyRequestFacts<T extends object>(
  answers: T,
  facts: RequestFacts
): T & { readonly personAtThisComputer: boolean } {
  let personHere: boolean | undefined;
  return Object.defineProperties(answers, {
    personAtThisComputer: {
      enumerable: true,
      get: () =>
        (personHere ??=
          !presentsProgramCredential(facts) && requirePersonAtThisComputer(facts) === undefined),
    },
  }) as T & { readonly personAtThisComputer: boolean };
}
