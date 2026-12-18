/**
 * How a call from an agent computer that waited on a person ends when its
 * signal aborts first (spec `space-computer-contract` §5.3, step W12): the
 * computer gave it up, or a later boot of the computer, or its unlinking, ended
 * it.
 *
 * Such a call ran nothing, so its card is withdrawn from the person's Needs you
 * list, and one a later boot or an unlink ended answers `call_abandoned`. A
 * call whose tool already ran keeps its answer, whatever ended it after.
 *
 * @module startup/wire-tools/held-call-ending
 */
import type { Db } from '@dorkos/db';
import type { ToolsPortOutcome } from '@dorkos/shared/tools-port';
import { WIRE_TOOL_CALL_ENDINGS } from '@dorkos/shared/wire/tools';
import { withdrawOwnApproval } from '../../services/core/approvals/approval-withdrawal.js';
import { CallAbandoned } from '../../services/core/hub-relay/tools-receiver/index.js';
import { logger } from '../../lib/logger.js';

/** The approval a check-back answer names, or `undefined` for any other answer. */
function checkBackApprovalId(outcome: ToolsPortOutcome): string | undefined {
  if (!outcome.ok) return undefined;
  let output: unknown = outcome.output;
  if (typeof output === 'string') {
    try {
      output = JSON.parse(output) as unknown;
    } catch {
      return undefined;
    }
  }
  const payload = output as { status?: unknown; approvalId?: unknown } | null;
  return payload?.status === 'approval_required' && typeof payload.approvalId === 'string'
    ? payload.approvalId
    : undefined;
}

/**
 * The answer for a call that just ended, after withdrawing the card of one that waited on a
 * person and was given up or ended.
 *
 * @param db - The machine store the card is in.
 * @param outcome - What the call came to.
 * @param signal - The call's signal.
 * @param agentPath - The calling agent's folder on the home: only its own card is withdrawn.
 */
export function endHeldCall(
  db: Db,
  outcome: ToolsPortOutcome,
  signal: AbortSignal,
  agentPath: string
): ToolsPortOutcome {
  const approvalId = signal.aborted ? checkBackApprovalId(outcome) : undefined;
  if (approvalId === undefined) return outcome;
  const withdrawn = withdrawOwnApproval(db, approvalId, {
    agentPath,
    reason: 'Its agent computer gave up the call.',
  });
  if (!withdrawn.ok) {
    logger.debug('[wire-tools] a held call’s card was not withdrawn', { code: withdrawn.code });
  }
  if (!(signal.reason instanceof CallAbandoned)) return outcome;
  return { ok: false, code: 'call_abandoned', message: WIRE_TOOL_CALL_ENDINGS.call_abandoned };
}
