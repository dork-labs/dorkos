/**
 * The title of a chat a direct send opens (spec `send-to-an-agent` §6.4):
 * "From <caller>", so the owner can tell a program's chats apart, until
 * somebody names the chat. A chat the person opened keeps the title any chat
 * of theirs gets.
 *
 * Set once, when the chat's first turn is under way. A runtime may have no
 * transcript to title yet then, so a try that failed is made once more when
 * the turn ends. Nothing is tried again after a restart: by then somebody may
 * have named the chat, and a missing title loses nobody anything.
 *
 * @module services/runs/sends/send-titles
 */
import { sanitizeIdentity } from '@dorkos/shared/untrusted-text';
import { logger, logError } from '../../../lib/logger.js';
import type { TurnRun } from '../run-types.js';
import type { SpaceTurnPort } from '../turn-port.js';
import type { AgentSendStore, AgentSendSeat } from './send-store.js';

/** What titling a send's chat reads and does. */
export interface SendTitleDeps {
  /** The sends, for who opened a chat. */
  readonly store: Pick<AgentSendStore, 'ofRun'>;
  /** The caller's name now, or `undefined` for one whose chats get no such title. */
  readonly nameOf: (caller: AgentSendSeat['caller']) => string | undefined;
  /** Set a chat's title on the runtime its run ran on. */
  readonly rename: (runtime: string, chatId: string, title: string, cwd: string) => Promise<void>;
}

/** Whether a run is the first of its chat. */
function opensChat(port: SpaceTurnPort, run: TurnRun): boolean {
  return port.list(run.sessionId).every((other) => other.chatSeq >= run.chatSeq);
}

/**
 * Title each chat a direct send opens, from now on.
 *
 * @param port - The space face, whose runs this hears.
 * @param deps - The sends, the callers' names and the rename.
 * @returns A function that stops listening.
 */
export function titleSentChats(port: SpaceTurnPort, deps: SendTitleDeps): () => void {
  /** The runs whose title is being tried, and whether it took. */
  const tries = new Map<string, Promise<boolean>>();

  const attempt = async (run: TurnRun): Promise<boolean> => {
    const caller = deps.store.ofRun(run.id)?.caller;
    const name = caller && sanitizeIdentity(deps.nameOf(caller) ?? '');
    const cwd = port.cwdOf(run.id);
    if (!name || !cwd || run.runtime === null) return true;
    try {
      await deps.rename(run.runtime, run.sessionId, `From ${name}`, cwd);
      return true;
    } catch (err) {
      logger.info('[agent.send] a chat’s title is not set yet', {
        sessionId: run.sessionId,
        ...logError(err),
      });
      return false;
    }
  };

  return port.watch((run) => {
    if (run.status === 'started' || run.status === 'running') {
      if (!tries.has(run.id) && deps.store.ofRun(run.id) && opensChat(port, run)) {
        tries.set(run.id, attempt(run));
      }
      return;
    }
    const first = tries.get(run.id);
    if (!first || run.endedAt === null) return;
    tries.delete(run.id);
    void first.then((took) => (took ? undefined : attempt(run)));
  });
}
