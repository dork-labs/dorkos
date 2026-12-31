/**
 * What a computer-side mark crossing leaves when its chat has no known run (spec
 * `computer-side-starts-alone` §5.5, C23b part 3): the `turn.mark_refused` row of a refusal, and a
 * rename's level and marks with their `turn.marked` row. Each row names the agent the space's own
 * chat record holds, or DorkOS when it holds none: never who the computer side says it is, and never
 * whoever's request the call happened to run in.
 *
 * @module startup/records/runless-marks
 */
import type { Db } from '@dorkos/db';
import { sessionAgentOf } from '../../services/core/agent-identity/session-agent.js';
import { setRunlessRenameWriter } from '../../services/core/record-producer/record-producer.js';
import { chatRecordKnown } from '../../services/core/turn-power/continuation-hold.js';
import { recordMarkRefused } from '../../services/core/turn-power/mark-record/mark-outcomes.js';
import { launchHomeOf } from '../../services/core/turn-power/turn-rules/launch-home.js';
import { aliasTurnLevel } from '../../services/core/turn-power/turn-levels.js';
import {
  runWithAuditActor,
  type AuditActorContext,
} from '../../services/record/audit/audit-context.js';
import { auditTrail } from '../../services/record/audit/audit-trail.js';
import type { RunStore } from '../../services/runs/run-store.js';
import { setRunlessRefusalWriter } from '../../services/runtimes/shared/policy/mark-refusal-report.js';
import { everyIdOf, primaryOf } from '../../services/session/resolution/session-key-registry.js';

/**
 * Who the space's record of a chat says acts in it: the agent its latest turn launched as, else the
 * agent its chat record holds or its folder belongs to, else DorkOS.
 */
function actorOf(db: Db, chatId: string): AuditActorContext['actor'] | undefined {
  const accounts = auditTrail()?.accounts;
  if (!accounts) return undefined;
  try {
    const launched = launchHomeOf(chatId)?.home;
    if (launched !== undefined) return accounts.agentAtHome(launched);
    for (const id of everyIdOf(chatId)) {
      const home = sessionAgentOf(db, id);
      if (home !== undefined) return accounts.agentAtHome(home);
    }
  } catch {
    // A record that cannot be read names nobody.
  }
  return accounts.system();
}

/** Run a write as the chat's own actor; with no audit trail there is no row to name anyone in. */
function asChatActor(db: Db, chatId: string, write: () => void): void {
  const actor = actorOf(db, chatId);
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
 * @param db - The DorkOS database, for the space's record of a chat.
 * @param storeOf - The run store, once startup installed it.
 */
export function wireRunlessMarks(db: Db, storeOf: () => RunStore | undefined): void {
  setRunlessRefusalWriter((chatId, toolRef, gate) =>
    asChatActor(db, chatId, () => recordMarkRefused({ sessionId: chatId }, toolRef, gate))
  );
  setRunlessRenameWriter((from, to, runSaysSo) => {
    if (runSaysSo) return;
    if (!isAnotherChats(from, to, storeOf())) asChatActor(db, from, () => aliasTurnLevel(from, to));
  });
}
