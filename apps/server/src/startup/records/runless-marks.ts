/**
 * What a computer-side mark crossing leaves when its chat has no known run (spec
 * `computer-side-starts-alone` §5.5, C23b part 3): the `turn.mark_refused` row of a refusal, and a
 * rename's level and marks with their `turn.marked` row. With no run there is no agent to name, so
 * each row names DorkOS, never whoever's request the call happened to run in.
 *
 * @module startup/records/runless-marks
 */
import { setRunlessRenameWriter } from '../../services/core/record-producer/record-producer.js';
import { chatRecordKnown } from '../../services/core/turn-power/continuation-hold.js';
import { recordMarkRefused } from '../../services/core/turn-power/mark-record/mark-outcomes.js';
import { aliasTurnLevel } from '../../services/core/turn-power/turn-levels.js';
import { runWithAuditActor } from '../../services/record/audit/audit-context.js';
import { auditTrail } from '../../services/record/audit/audit-trail.js';
import type { RunStore } from '../../services/runs/run-store.js';
import { setRunlessRefusalWriter } from '../../services/runtimes/shared/policy/mark-refusal-report.js';
import { primaryOf } from '../../services/session/resolution/session-key-registry.js';

/** Run a write as DorkOS itself; with no audit trail there is no row to name anyone in. */
function asDorkos(write: () => void): void {
  const actor = auditTrail()?.accounts.system();
  if (actor) runWithAuditActor({ actor, surface: 'system' }, write);
  else write();
}

/** Whether an id is another chat's, by the space's own records: a rename never lands on one. */
function isAnotherChats(from: string, to: string, store: RunStore | undefined): boolean {
  if (primaryOf(from) === primaryOf(to)) return false;
  return chatRecordKnown(to) || (store?.listForChat(to).length ?? 0) > 0;
}

/**
 * Hand the computer side its writers for a crossing in a chat with no known run.
 *
 * @param storeOf - The run store, once startup installed it.
 */
export function wireRunlessMarks(storeOf: () => RunStore | undefined): void {
  setRunlessRefusalWriter((chatId, toolRef, gate) =>
    asDorkos(() => recordMarkRefused({ sessionId: chatId }, toolRef, gate))
  );
  setRunlessRenameWriter((from, to) => {
    if (!isAnotherChats(from, to, storeOf())) asDorkos(() => aliasTurnLevel(from, to));
  });
}
