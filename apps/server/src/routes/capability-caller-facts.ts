/**
 * The answers about its caller a capability declares (`http.callerFacts`): each the function its
 * hand route called, run on the real request that arrived, on the capability's own path and on
 * `/invoke` alike. On a held call's confirm they are the confirming request's.
 *
 * Each is worked out when the handler (or its hold) first reads it, and once, since some record
 * what they refused (a missing person session). Nothing here refuses a request.
 *
 * @module routes/capability-caller-facts
 */
import {
  CLIENT_ID_HEADER,
  type HttpCallerFact,
  type HttpSurface,
} from '@dorkos/shared/capabilities';
import {
  CONNECTOR_AUTH_SETUP_HEADER,
  CONNECTOR_AUTH_SETUP_VERSION,
} from '@dorkos/shared/connector-provider';

import type { RequestFacts } from '../http/request-facts.js';
import type { HttpCallerFacts } from '../services/core/capabilities/context/caller-facts.js';

/** How each declared fact is worked out from one request. */
const FACTS: {
  readonly [Name in keyof HttpCallerFacts]-?: (facts: RequestFacts) => HttpCallerFacts[Name];
} = {
  clientIdAsSent: (facts) => {
    const raw = facts.headers[CLIENT_ID_HEADER];
    return typeof raw === 'string' ? raw : undefined;
  },
  connectorSetupAsked: (facts) =>
    facts.headers[CONNECTOR_AUTH_SETUP_HEADER] === CONNECTOR_AUTH_SETUP_VERSION,
};

/**
 * The declared answers for one request, frozen, or `undefined` for a surface that declares none.
 *
 * @param facts - The real inbound request's facts.
 * @param http - The capability's HTTP surface, if it has one.
 */
export function callerFactsFor(
  facts: RequestFacts,
  http: Pick<HttpSurface, 'callerFacts'> | undefined
): HttpCallerFacts | undefined {
  if (!http?.callerFacts) return undefined;
  const makers: Partial<Record<HttpCallerFact, (facts: RequestFacts) => unknown>> = FACTS;
  const answers = {};
  for (const name of http.callerFacts) {
    let read: { readonly value: unknown } | undefined;
    Object.defineProperty(answers, name, {
      enumerable: true,
      get: () => (read ??= { value: makers[name]?.(facts) }).value,
    });
  }
  return Object.freeze(answers);
}
