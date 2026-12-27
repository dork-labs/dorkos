/**
 * The approval card for another computer's runtime tool ask (spec
 * `space-computer-contract` §5.2 "Answers", §6; step W16): the native ask a
 * remote run's runtime raised, shown on Needs you.
 *
 * **The passkey rule gates on what an answer grants, not where the run is**
 * (Security's ruling on W16). A one-time yes or no to one tool call grants
 * nothing lasting, so it needs no passkey from away, on this card as in the
 * chat, exactly as a local runtime tool's one-time answer
 * (`runtime-tool-once`). The card offers no Always allow, so it can grant
 * nothing lasting.
 *
 * @module services/core/approvals/model/runtime-tool-asks
 */

/** The action id the card names: an ask, never a capability anyone can invoke. */
export const RUNTIME_TOOL_ASK_ID = 'computers.native_ask';

/**
 * What a decision on a card grants, for the answer policy (`grantsPower`):
 * a one-time answer on a runtime tool ask's card is `runtime-tool-once`;
 * every other yes approves a capability.
 *
 * @param capabilityId - The card's action id.
 * @param answer - The person's answer: `once` or `always`.
 */
export function cardDecisionEffect(
  capabilityId: string | undefined,
  answer: string
): 'runtime-tool-once' | 'capability-approve' {
  return capabilityId === RUNTIME_TOOL_ASK_ID && answer === 'once'
    ? 'runtime-tool-once'
    : 'capability-approve';
}
