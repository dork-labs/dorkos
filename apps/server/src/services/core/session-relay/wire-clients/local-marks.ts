/**
 * A mark this computer raises itself, held here before its home has it (spec
 * `space-computer-contract` §5.6, step W20 S4): a turn's runtime is about to
 * read words from outside, and says so in a record.
 *
 * - **Kept first.** The record goes in the outbox before anything else; when
 *   it cannot, its producer is told by a throw, and the read does not run.
 * - **Then held.** Every rules object the chat holds takes the mark at once,
 *   so the next check here sees it. No copy the home signs takes it away again.
 * - **Until its home has it, it holds the chat too.** A turn taken while such a
 *   record waits, or taken already and not started, starts marked, whatever its
 *   copy says. The outbox is what says so, a restart of this computer included; a
 *   record whose chat is no longer known counts for every chat.
 *
 * @module services/core/session-relay/wire-clients/local-marks
 */
import type { ComputerRecord } from '@dorkos/shared/computer-records';
import { raisedRules, type TurnRules, type TurnRulesRaise } from '@dorkos/shared/turn-rules';
import { logger } from '../../../../lib/logger.js';
import type { HeldTurns } from './held-turns.js';
import type { LiveRules } from './live-rules.js';
import { raisesOutsideMark, type ComputerOutbox } from './outbox/outbox-store.js';

/** What a read of outside words makes true of its chat; which tools it holds is the home's to say. */
const READ_OUTSIDE: TurnRulesRaise = {
  marks: { outsider: true, teammate: [] },
  outsideText: { note: false, letThrough: true, chatRead: true },
  heldTools: [],
};

/** What the marks are kept in and raised on. */
export interface LocalMarksDeps {
  outbox: Pick<ComputerOutbox, 'marksOwed'>;
  turns: Pick<HeldTurns, 'chatRanIn' | 'all'>;
  live: Pick<LiveRules, 'raiseChat'>;
  /** Tell what watches a chat that it is marked, whether or not it holds an object. */
  chatMarked(chat: string): void;
}

/** The marks this computer raised that its home may not have yet. */
export class LocalMarks {
  /**
   * Hold nothing: the outbox does.
   *
   * @param deps - See {@link LocalMarksDeps}.
   */
  constructor(private readonly deps: LocalMarksDeps) {}

  /**
   * A record was saved: when it says outside words were read, its chat holds the mark from here.
   *
   * @param record - The record, as it was saved.
   * @throws When the chat it is about is not known here, so nothing can be held to it.
   */
  saved(record: ComputerRecord): void {
    if (!raisesOutsideMark(record)) return;
    const chat = record.runId === undefined ? undefined : this.deps.turns.chatRanIn(record.runId);
    if (chat === undefined) throw new Error('A mark names a run this computer does not know');
    this.deps.live.raiseChat(chat, READ_OUTSIDE);
    // One taken and not built yet has no object to raise: it is built with the mark.
    for (const run of this.deps.turns.all()) if (run.chat === chat) run.startsMarked = true;
    this.deps.chatMarked(chat);
  }

  /**
   * Whether a chat's next turn must start marked: its home has yet to answer a mark raised here.
   *
   * @param chat - The chat, by the id it is kept under here.
   */
  owedFor(chat: string): boolean {
    try {
      return this.deps.outbox.marksOwed().some((runId) => {
        const theirs = runId === null ? undefined : this.deps.turns.chatRanIn(runId);
        return theirs === undefined || theirs === chat;
      });
    } catch (error) {
      logger.warn('[SessionRelay] the marks waiting here could not be read; a turn starts marked', {
        error: (error as Error).name,
      });
      return true;
    }
  }
}

/**
 * A turn's rules object with what a read of outside words makes true.
 *
 * @param object - The object, as its copy says.
 */
export function asMarked(object: TurnRules): TurnRules {
  return raisedRules(object, READ_OUTSIDE);
}
