/**
 * When a person's yes to a mini app waits on "Confirm it's you", for the doors the capability
 * mount serves (`extension-approve-capabilities.ts`, `extension-project-settings-capability.ts`,
 * `extension-decision-answer-capabilities.ts`, `extension-forward-capabilities.ts`,
 * `extension-room-capabilities.ts`, DOR-4978): the same questions, in the same order, for each.
 *
 * Every answer comes from the request that runs the call, on the ask and again on the confirm,
 * never from the input. A call whose request carries no such answer is refused.
 *
 * @module services/extensions/http-capabilities/extension-power-hold
 */
import type { HttpCallerFact } from '@dorkos/shared/capabilities';

import type { CapabilityRequestFacts } from '../../core/capabilities/context/request-facts.js';
import type { CapabilityToolError } from '../../core/capabilities/capability-definition.js';

/** The caller facts these holds read (`http.callerFacts`). */
export const POWER_HOLD_FACTS = [
  'atThisComputer',
  'signedInSession',
  'goesOnWithoutSheet',
] as const satisfies readonly HttpCallerFact[];

/** What the holds refuse with, to spread into a capability's `ownRefusals`. */
export const POWER_HOLD_REFUSALS = {
  EXTENSION_YES_FROM_NETWORK: {
    status: 403,
    code: 'not_from_network',
    detail: 'Answer at your computer or over Remote Access.',
    when: 'a yes sent over your network',
  },
  EXTENSION_YES_NEEDS_SIGN_IN: {
    status: 403,
    code: 'person_only',
    detail: 'Sign in to DorkOS to decide an approval.',
    when: 'a yes from another device with no signed-in session',
  },
} as const;

/** Throws one of {@link POWER_HOLD_REFUSALS}, from the capability's own table. */
type RefusePower = (key: keyof typeof POWER_HOLD_REFUSALS) => CapabilityToolError;

/** The three caller facts, or the refusal when the request carries none. */
function factsOf(request: CapabilityRequestFacts | undefined, refuse: RefusePower) {
  const { atThisComputer, signedInSession, goesOnWithoutSheet } = request?.callerFacts ?? {};
  if (
    atThisComputer === undefined ||
    signedInSession === undefined ||
    goesOnWithoutSheet === undefined
  ) {
    throw refuse('EXTENSION_YES_NEEDS_SIGN_IN');
  }
  return { atThisComputer, signedInSession, goesOnWithoutSheet };
}

/**
 * Whether allowing code to run is held: always, but for the person at this computer while no
 * owner exists, so there is no password to ask for.
 *
 * @param request - The request that runs the call.
 * @param refuse - The capability's own refusals.
 * @throws From the network, or from another device with no signed-in session.
 */
export function allowingIsHeld(
  request: CapabilityRequestFacts | undefined,
  refuse: RefusePower
): boolean {
  if (request?.fromNetwork !== false) throw refuse('EXTENSION_YES_FROM_NETWORK');
  const { atThisComputer, signedInSession, goesOnWithoutSheet } = factsOf(request, refuse);
  if (goesOnWithoutSheet) return false;
  if (!atThisComputer && !signedInSession) throw refuse('EXTENSION_YES_NEEDS_SIGN_IN');
  return true;
}

/**
 * Whether changing a mini app's project settings is held: from any other device, never at this
 * computer.
 *
 * @param request - The request that runs the call.
 * @param refuse - The capability's own refusals.
 * @throws From the network, or from another device with no signed-in session.
 */
export function settingsChangeIsHeld(
  request: CapabilityRequestFacts | undefined,
  refuse: RefusePower
): boolean {
  const { atThisComputer, signedInSession } = factsOf(request, refuse);
  if (atThisComputer) return false;
  if (request?.fromNetwork !== false) throw refuse('EXTENSION_YES_FROM_NETWORK');
  if (!signedInSession) throw refuse('EXTENSION_YES_NEEDS_SIGN_IN');
  return true;
}
