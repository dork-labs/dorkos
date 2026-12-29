/**
 * The capabilities that answer only on their own REST path, never by id (DOR-4978).
 * `POST /api/capabilities/{id}/invoke` (`routes/capabilities-invoke.ts`) reads this one rule and
 * answers for them as it does for an id nobody has.
 *
 * Two bars are always own-path-only, so a capability behind one cannot be forgotten:
 *
 * - `agent-shell` (DOR-5645): the network level refuses those doors by their path.
 * - `mini-app`: its check is about the mini app the path names.
 *
 * Any other capability joins by name in {@link OWN_PATH_ONLY_IDS}, a reviewed edit.
 * `__tests__/own-path-only.test.ts` pins every id the rule covers.
 *
 * @module routes/own-path-only
 */
import type { HttpCallerBar } from '@dorkos/shared/capabilities';
import { LINEAR_QUERY_CAPABILITY_ID } from '../services/connectors/execution/linear-query/linear-query-capability.js';
import type { CapabilityDefinition } from '../services/core/capabilities/capability-definition.js';

/** The bars whose capabilities are always own-path-only. */
const OWN_PATH_ONLY_BARS: ReadonlySet<HttpCallerBar> = new Set(['agent-shell', 'mini-app']);

/** The other own-path-only capabilities, by id. */
const OWN_PATH_ONLY_IDS: ReadonlySet<string> = new Set([
  // The checked Linear query: only the agent-shell read door reaches it (DOR-5645).
  LINEAR_QUERY_CAPABILITY_ID,
  // Starting a chat for a mini app: a person's click in the app, at one door only (DOR-4978).
  'extensions.start_work',
  // Reading a saved chat folder back: its person check answers by the arriving request's method.
  'sessions.read_location',
]);

/**
 * Whether a capability answers only on its own path.
 *
 * @param capability - The capability, as the live registry holds it.
 */
export function answersOnOwnPathOnly(
  capability: Pick<CapabilityDefinition, 'id' | 'surfaces'>
): boolean {
  const bar = capability.surfaces.http?.callerBar;
  return OWN_PATH_ONLY_IDS.has(capability.id) || (bar !== undefined && OWN_PATH_ONLY_BARS.has(bar));
}
