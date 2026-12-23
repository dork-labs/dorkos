/**
 * What the home does with a `kit.call` it sent when the connection drops
 * (spec `space-computer-contract` §5.4, step W13, D10). A `kit.call` has no
 * timeout of its own: it ends with the computer's answer, the home's `cancel`,
 * or this rule.
 *
 * The computer keeps each call's outcome by its `callId` in memory, so a call
 * sent again to the same boot joins the run or gets the stored outcome. A boot
 * that has started since then has none of that memory: whether the tool ran is
 * not known, so the call is answered `call_interrupted` and never sent again
 * (fail closed). The home's sender (slice 2) calls this on every reconnect.
 *
 * @module services/core/hub-relay/kit-sender/kit-resend
 */
import type { KitCallAnswer } from '@dorkos/shared/wire/kit';
import { WIRE_TOOL_CALL_ENDINGS } from '@dorkos/shared/wire/tools';

/** A call sent to a boot that has since restarted: whether it ran is not known. */
export const KIT_CALL_INTERRUPTED: KitCallAnswer = {
  ok: false,
  code: 'call_interrupted',
  message: WIRE_TOOL_CALL_ENDINGS.call_interrupted,
};

/**
 * What a `kit.call` still waiting at a reconnect comes to.
 *
 * @param sentToBoot - The computer's `bootId` when the call was sent.
 * @param bootNow - The `bootId` the computer reports on the new connection.
 * @returns `send-again` for the same boot, or the `call_interrupted` answer.
 */
export function kitCallOnReconnect(
  sentToBoot: string,
  bootNow: string
): { kind: 'send-again' } | { kind: 'answer'; answer: KitCallAnswer } {
  return sentToBoot === bootNow
    ? { kind: 'send-again' }
    : { kind: 'answer', answer: KIT_CALL_INTERRUPTED };
}
