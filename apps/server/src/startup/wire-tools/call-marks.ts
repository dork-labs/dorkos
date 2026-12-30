/**
 * What a `tools.call` says about its turn's marks (spec `space-computer-contract` §5.3).
 * `marks: {}` says the computer raised nothing; `{ outsider: true }` says it raised the
 * mark. A call with no `marks`, or on a connection that did not agree `tools.call.marks`, says
 * nothing, and the home decides it as a marked turn's (`turn-power/running-turn-marks.ts`). What a
 * call says settles this only for a computer the owner linked: the home decides every call from a
 * computer someone else linked as a marked turn's.
 *
 * @module startup/wire-tools/call-marks
 */
import type { WireToolsCall } from '../../services/core/hub-relay/tools-receiver/index.js';
import type { WireComputerProof } from '../../services/core/capabilities/wire/wire-proof.js';
import { logger } from '../../lib/logger.js';

/**
 * Whether a call says what marks its turn carries. One that does not, from a computer the owner
 * linked, is logged as a fault that names the computer and the run, never what the call holds.
 *
 * @param call - The call.
 * @param agreed - The features the connection agreed.
 * @param proof - The computer it came from.
 * @param runId - The run it was bound to.
 */
export function saysItsMarks(
  call: Extract<WireToolsCall, { op: 'tools.call' }>,
  agreed: readonly string[],
  proof: WireComputerProof,
  runId: string
): boolean {
  const canSay = agreed.includes('tools.call.marks');
  if (canSay && call.marks !== undefined) return true;
  if (proof.ownerLinked) {
    logger.error('[wire-tools] a tool call came without its marks; deciding it as marked', {
      hostId: proof.hostId,
      runId,
      agreed: canSay,
    });
  }
  return false;
}
