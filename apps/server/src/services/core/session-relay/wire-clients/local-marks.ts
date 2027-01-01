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
 * - **A chat's new id is held the same way** when no run says so, from the rename until its home
 *   takes it: only the home knows every limit the old id has. It is held in memory too, for a
 *   rename the disk did not take.
 * - **What the chat is held to after that follows it too.** The home keeps a turn's marks and key
 *   limit on the one id the turn came under, and only this computer knows that two ids are one
 *   chat. So each turn built under an older id, and each mark that rises in the chat, sends the
 *   rename again, and the home gives the new id what the old one has by then.
 *
 * @module services/core/session-relay/wire-clients/local-marks
 */
import type { ComputerRecord } from '@dorkos/shared/computer-records';
import { raisedRules, type TurnRules, type TurnRulesRaise } from '@dorkos/shared/turn-rules';
import { logger } from '../../../../lib/logger.js';
import type { HeldTurns } from './held-turns.js';
import type { LiveRules } from './live-rules.js';
import {
  raisesOutsideMark,
  renameOf,
  type ComputerOutbox,
  type RenameOwed,
} from './outbox/outbox-store.js';

/** What a read of outside words makes true of its chat; which tools it holds is the home's to say. */
const READ_OUTSIDE: TurnRulesRaise = {
  marks: { outsider: true, teammate: [] },
  outsideText: { note: false, letThrough: true, chatRead: true },
  heldTools: [],
};

/** What the marks are kept in and raised on. */
export interface LocalMarksDeps {
  outbox: Pick<ComputerOutbox, 'marksOwed' | 'renamesOwed'>;
  turns: Pick<HeldTurns, 'chatRanIn' | 'all'>;
  live: Pick<LiveRules, 'raiseChat'>;
  /** The id a chat is kept under here. */
  chatKeyOf(sessionId: string): string;
  /** Save a rename to send home once more. It must not throw: one not saved is kept and tried. */
  sendRename(rename: RenameOwed): void;
  /** Tell what watches a chat that it is marked, whether or not it holds an object. */
  chatMarked(chat: string): void;
}

/** The marks this computer raised that its home may not have yet. */
export class LocalMarks {
  /** The renames of this boot its home has not answered. */
  private readonly renames: RenameOwed[] = [];
  /** The renames of this boot its home took, in order. An id is one chat with another only for a boot. */
  private readonly given: Omit<RenameOwed, 'outside'>[] = [];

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
    this.hold(chat);
    this.follow(chat, true);
  }

  /**
   * What a turn of the chat is held to rose, or a turn was built: each id the home gave the chat
   * later takes it too.
   *
   * @param chat - The chat, by the id it is kept under here.
   * @param outside - Whether the turn holds outside words.
   * @param sessionId - The id the turn runs under, whose limits the home has already.
   */
  follow(chat: string, outside: boolean, sessionId?: string): void {
    const reached = new Set([chat]);
    for (const { from, to } of this.given) {
      if (!reached.has(from) && !reached.has(this.deps.chatKeyOf(from))) continue;
      reached.add(to);
      if (to === sessionId) continue;
      const again = { from, to, outside };
      this.renames.push(again);
      this.deps.sendRename(again);
    }
  }

  /**
   * A chat goes by a new id and no run says so: the new id is held from here, marked or not.
   *
   * @param from - The id it went by.
   * @param to - The id it goes by now.
   * @returns The rename to send, or `undefined` when the same one waits already or was taken.
   */
  renamed(from: string, to: string): RenameOwed | undefined {
    if (this.wasGiven(from, to)) return undefined;
    const rename = { from, to, outside: this.markOwed(from) };
    const waits = this.renamesWaiting()?.some(
      (one) => one.from === from && one.to === to && (one.outside || !rename.outside)
    );
    if (!waits) this.renames.push(rename);
    this.hold(this.deps.chatKeyOf(to));
    return waits ? undefined : rename;
  }

  /**
   * Whether a rename that gave a chat this id waits for its home.
   *
   * @param chat - The chat, by either id.
   */
  renameOwed(chat: string): boolean {
    const key = this.deps.chatKeyOf(chat);
    return (
      this.renamesWaiting()?.some(({ to }) => to === chat || this.deps.chatKeyOf(to) === key) ??
      true
    );
  }

  /**
   * The home answered an outbox entry: a rename it took is held here no more.
   *
   * @param entry - The entry, as the outbox held it.
   */
  answered({ body }: { body: unknown }): void {
    const taken = renameOf(body);
    if (!taken) return;
    if (!this.wasGiven(taken.from, taken.to)) this.given.push({ from: taken.from, to: taken.to });
    const at = this.renames.findIndex(
      ({ from, to, outside }) => from === taken.from && to === taken.to && outside === taken.outside
    );
    if (at >= 0) this.renames.splice(at, 1);
  }

  private wasGiven(from: string, to: string): boolean {
    return this.given.some((one) => one.from === from && one.to === to);
  }

  /** Every rename waiting, on disk or not; `undefined` when the disk cannot be read. */
  private renamesWaiting(): RenameOwed[] | undefined {
    try {
      return [...this.renames, ...this.deps.outbox.renamesOwed()];
    } catch (error) {
      logger.warn('[SessionRelay] the renames waiting here could not be read', {
        error: (error as Error).name,
      });
      return undefined;
    }
  }

  /** Mark all a chat holds here now. */
  private hold(chat: string): void {
    this.deps.live.raiseChat(chat, READ_OUTSIDE);
    // One taken and not built yet has no object to raise: it is built with the mark.
    for (const run of this.deps.turns.all()) if (run.chat === chat) run.startsMarked = true;
    this.deps.chatMarked(chat);
  }

  /**
   * Whether a chat's next turn must start marked: its home has yet to answer a mark raised here,
   * or the rename that gave the chat this id.
   *
   * @param chat - The chat, by the id it is kept under here.
   */
  owedFor(chat: string): boolean {
    return this.markOwed(chat) || this.renameOwed(chat);
  }

  private markOwed(chat: string): boolean {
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
