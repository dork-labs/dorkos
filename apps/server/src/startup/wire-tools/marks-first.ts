/**
 * A tool's answer goes to an agent computer only once that computer holds every
 * mark its run carries (spec `space-computer-contract` §5.3; step W20). A read
 * on the home marks the run as its answer is made, so the words would otherwise
 * reach the turn before the rules that hold it do.
 *
 * @module startup/wire-tools/marks-first
 */
import type { ToolsPortOutcome } from '@dorkos/shared/tools-port';
import { WIRE_TOOL_CALL_ENDINGS } from '@dorkos/shared/wire/tools';
import { logger } from '../../lib/logger.js';
import { remoteRunRules } from '../../services/core/hub-relay/rules-copy/remote-run-rules.js';
import { marksNow } from '../../services/core/turn-power/turn-rules/held-marks.js';
import { hasMarks } from '../../services/core/turn-power/turn-marks.js';
import { getRunRecord } from '../../services/runs/index.js';
import { runMarksOf } from '../../services/runs/remote-runs/run-bounds.js';
import { everyIdOf } from '../../services/session/resolution/session-key-registry.js';
import { chatMarksKept } from '../computers/remote-chat-marks.js';

/** Whether anything marks a chat now, by the home's own stores. */
function chatIsMarkedNow(sessionId: string, agentPath: string): boolean {
  const { marks, outsideText } = marksNow(everyIdOf(sessionId), agentPath);
  return (
    marks.outsider ||
    marks.teammate.length > 0 ||
    outsideText.note ||
    outsideText.letThrough ||
    outsideText.chatRead
  );
}

/** Whether the run's row or its chat's keeps a mark; one that cannot be read counts as marked. */
function rowsAreMarked(run: { readonly id: string; readonly sessionId: string }): boolean {
  const store = getRunRecord()?.store;
  const own = store && runMarksOf(store.frozen, run.id);
  return own === undefined || hasMarks(own) || hasMarks(chatMarksKept(run.sessionId));
}

/** Whether the computer holds every mark the run carries; what cannot be told counts as not. */
async function marksAreThere(
  run: { readonly id: string; readonly sessionId: string },
  agentPath: string
): Promise<boolean> {
  const kept = remoteRunRules();
  try {
    // After a restart the home keeps no rules for a run until its computer's next status, and
    // what it noted in memory is gone: only the saved rows still say what the run read.
    if (!kept?.keeps(run.id))
      return !rowsAreMarked(run) && !chatIsMarkedNow(run.sessionId, agentPath);
    return await kept.marksArrived(run.id);
  } catch (error) {
    logger.warn('[wire-tools] could not tell whether a computer holds a run’s marks', {
      error: (error as Error).name,
    });
    return false;
  }
}

/**
 * An answer once its marks arrived, or one that says it was kept back. The call's receipt keeps
 * the answer itself, so a repeat of the call gets it once they have.
 *
 * @param run - The run the call was bound to.
 * @param agentPath - The calling agent's home.
 * @param outcome - The call's answer.
 */
export async function afterItsMarks<T>(
  run: { readonly id: string; readonly sessionId: string },
  agentPath: string,
  outcome: T
): Promise<T | ToolsPortOutcome> {
  if (await marksAreThere(run, agentPath)) return outcome;
  const code = 'call_answer_withheld';
  return { ok: false, code, message: WIRE_TOOL_CALL_ENDINGS[code] };
}
