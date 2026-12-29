/**
 * Whether whoever sent a run may still send, as startup answers it for the run
 * record (`SpaceTurnPortDeps.callerRevoked`, spec `send-to-an-agent` §8.6).
 *
 * @module startup/steps/permissions/run-sender
 */
import { agents, and, chatMessages, eq, inArray, or, type Db } from '@dorkos/db';
import { AgentIdentityService } from '../../../services/core/agent-identity/index.js';
import { liveProgramIds } from '../../../services/core/auth/programs/program-store.js';
import { CHAT_MESSAGE_SOURCE } from '../../../services/conversations/chat-messages/sending/chat-turn-hand-over.js';
import { getRunRecord } from '../../../services/runs/index.js';
import { savedLauncherOf } from '../../../services/runs/effects/start-payload.js';
import type { TurnRun } from '../../../services/runs/run-store.js';
import { AgentSendStore } from '../../../services/runs/sends/send-store.js';

/** A run as its sender is read from it. */
type SentRun = Pick<
  TurnRun,
  'id' | 'createdAt' | 'sourceRef' | 'queueMessageId' | 'continuesRunId'
>;

/** The run a restart's continuations go back to: whoever sent that one sent them all. */
function firstOf(run: SentRun): SentRun {
  const store = getRunRecord()?.store;
  let first = run;
  const seen = new Set([run.id]);
  while (first.continuesRunId !== null && !seen.has(first.continuesRunId)) {
    seen.add(first.continuesRunId);
    const earlier = store?.get(first.continuesRunId);
    if (!earlier) break;
    first = earlier;
  }
  return first;
}

/**
 * The agents whose own words a run carries by chat message: its own message, and
 * any that joined it. DorkOS writes a report, so a report names none.
 */
function chatSendersOf(db: Db, run: SentRun): { home: string; at: string }[] {
  const source = `${CHAT_MESSAGE_SOURCE}:`;
  const own = run.sourceRef?.startsWith(source) ? run.sourceRef.slice(source.length) : undefined;
  return db
    .select({ home: chatMessages.fromAgentPath, at: chatMessages.createdAt })
    .from(chatMessages)
    .where(
      and(
        eq(chatMessages.kind, 'message'),
        or(
          inArray(chatMessages.queueMessageId, [run.id, run.queueMessageId ?? run.id]),
          own !== undefined ? eq(chatMessages.id, own) : undefined
        )
      )
    )
    .all();
}

/**
 * Whether whoever sent a run may no longer send: a program whose key was
 * revoked, disabled or expired, or an agent whose tokens were revoked. The run
 * record asks it at admission, as a launch begins, and once a turn that waited
 * for an agent program gets one. A person, a peer and DorkOS itself answer no.
 *
 * @param db - The machine store, which holds the sends, the starts, the keys and the tokens.
 */
export function runCallerRevoked(db: Db): (run: TurnRun) => boolean {
  const sends = new AgentSendStore(db);
  const identities = new AgentIdentityService(db);
  const keyGone = (keyId: string) => !liveProgramIds(db, [keyId]).has(keyId);
  return (asked) => {
    const run = firstOf(asked);
    const key = sends.ofRun(run.id)?.caller.key;
    if (key?.startsWith('program:')) return keyGone(key.slice('program:'.length));
    if (key?.startsWith('agent:')) {
      const sender = db
        .select({ home: agents.projectPath })
        .from(agents)
        .where(eq(agents.id, key.slice('agent:'.length)))
        .get();
      // Removed since: its tokens went with it.
      return !sender || identities.revokedSince(sender.home, run.createdAt);
    }
    if (key !== undefined) return false;
    const launcher = savedLauncherOf(db, run.id);
    if (launcher?.kind === 'program') return keyGone(launcher.keyId);
    if (launcher?.kind === 'agent') {
      return identities.revokedSince(launcher.agentPath, run.createdAt);
    }
    return chatSendersOf(db, run).some(({ home, at }) => identities.revokedSince(home, at));
  };
}
