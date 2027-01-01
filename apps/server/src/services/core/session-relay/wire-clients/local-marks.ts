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
 *   chat, which it knows until it stops. So a turn built under an id sends again each rename that
 *   leads on from that id, and a mark raised here sends all of the chat's; the home gives the new id
 *   what the old one has by then. A rename still waiting goes again once its home took it, as does
 *   one an earlier boot left here: what rose while it waited may have come home after it.
 * - **A mark an earlier boot left waiting may be any chat's**, so it holds every chat here but is
 *   never said of one: a rename sent while it waits goes again once the home has it.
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

/** A new id a chat was given, as this boot knows it. */
interface Renamed {
  readonly from: string;
  readonly to: string;
  /** Whether its home has yet to answer the rename sent last. At most one waits. */
  waits: boolean;
  /** What rose while it waited: it goes again for these once answered. */
  again: Rise[];
  /** Whether it was sent while a mark waited that may be its chat's. */
  unsure: boolean;
}

/** One rise in what an id is held to. */
interface Rise {
  /** The id it rose on. */
  readonly id: string;
  /** Whether it is a mark for outside words. */
  readonly outside: boolean;
  /** The renames that take it on, each after the one it leads on from. Only a new one is added, so a rise ends. */
  readonly renames: Renamed[];
}

/** The marks this computer raised that its home may not have yet. */
export class LocalMarks {
  /** Every rename of this boot, and those an earlier one left waiting, in order. */
  private readonly renames: Renamed[] = [];
  /** Whether what an earlier boot left waiting was read. */
  private leftRead = false;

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
   * What a turn of the chat is held to rose, or a turn was built: each id the chat was given later
   * takes it too.
   *
   * @param chat - The chat, by the id it is kept under here.
   * @param outside - Whether the turn holds outside words.
   * @param sessionId - The id the turn runs under, whose limits the home has already; none for a
   *   mark raised here, which every id takes.
   */
  follow(chat: string, outside: boolean, sessionId?: string): void {
    this.readLeft();
    this.sureAgain();
    // An id no rename names is the chat's by a run's own word, so any of them may lead on from it.
    const named = this.renames.some(({ from, to }) => from === sessionId || to === sessionId);
    const id = sessionId !== undefined && named ? sessionId : chat;
    this.carry({ id, outside, renames: this.leadingOn(id, !named) });
  }

  /** The renames that lead on from an id, each after the one it leads on from. */
  private leadingOn(id: string, byChat = false): Renamed[] {
    const reached = [id];
    const found = new Set<Renamed>();
    for (const one of reached) {
      for (const rename of this.renames) {
        const { from, to } = rename;
        // The chat's own id may be the newest, which a rename gave it.
        if (found.has(rename) || (to === id && !byChat)) continue;
        if (from !== one && !(byChat && this.deps.chatKeyOf(from) === one)) continue;
        found.add(rename);
        reached.push(to);
      }
    }
    return [...found];
  }

  /** Send a rise's renames again, in order; one that waits goes once it is answered. */
  private carry(rise: Rise, after?: Renamed): void {
    const { outside, renames } = rise;
    for (const rename of after ? renamesAfter(rise, after) : [...renames]) {
      if (!rename.waits) this.send(rename, outside);
      else {
        // One that leads on to no more than this does is not kept, so a long wait gathers few.
        const next = renamesAfter(rise, rename);
        const covered = (one: Rise) =>
          one.outside === outside && renamesAfter(one, rename).every((each) => next.includes(each));
        rename.again = [...rename.again.filter((one) => !covered(one)), rise];
      }
    }
  }

  private send(rename: Renamed, raised: boolean): void {
    const { from, to } = rename;
    this.deps.sendRename({ from, to, outside: this.sending(rename) || raised });
  }

  /** A rename is on its way: whether a mark of its chat's is not home yet. */
  private sending(rename: Renamed): boolean {
    const { theirs, unknown } = this.marksWaiting(this.deps.chatKeyOf(rename.from));
    rename.waits = true;
    rename.unsure = unknown;
    return theirs;
  }

  /**
   * A chat goes by a new id and no run says so: the new id is held from here, marked or not.
   *
   * @param from - The id it went by.
   * @param to - The id it goes by now.
   * @returns The rename to send, or `undefined` when the same one waits already or was taken.
   */
  renamed(from: string, to: string): RenameOwed | undefined {
    this.readLeft();
    const known = this.find(from, to);
    if (known && !known.waits) return undefined;
    const rename = known ?? { from, to, waits: true, again: [], unsure: false };
    const outside = known ? false : this.sending(rename);
    if (!known) {
      this.renames.push(rename);
      const later = this.join(rename);
      // Back to an id it had before: the ids after that one take what it is held to by now.
      if (later.length > 0) rename.again = [{ id: from, outside, renames: [rename, ...later] }];
    }
    this.hold(this.deps.chatKeyOf(to));
    return known ? undefined : { from, to, outside };
  }

  /** Give a rename just added here to each rise still on its way; the renames that lead on from it. */
  private join(rename: Renamed): Renamed[] {
    const { from, to } = rename;
    const later = this.leadingOn(to);
    const ids = [from, this.deps.chatKeyOf(from)];
    for (const { id, renames } of new Set(this.renames.flatMap(({ again }) => again))) {
      if (!ids.includes(id) && !renames.some((one) => one.to === from)) continue;
      renames.push(...[rename, ...later].filter((one) => !renames.includes(one)));
    }
    return later;
  }

  /**
   * Whether a rename that gave a chat this id waits for its home, or must go again.
   *
   * @param chat - The chat, by either id.
   */
  renameOwed(chat: string): boolean {
    if (!this.readLeft()) return true;
    const key = this.deps.chatKeyOf(chat);
    return this.renames.some(
      ({ to, waits, unsure }) =>
        (waits || unsure) && (to === chat || this.deps.chatKeyOf(to) === key)
    );
  }

  /**
   * The home answered an outbox entry: a rename it took is held here no more, unless it goes again.
   *
   * @param entry - The entry, as the outbox held it.
   */
  answered({ body }: { body: unknown }): void {
    const taken = renameOf(body);
    if (taken) this.taken(taken);
    this.sureAgain();
  }

  private taken(taken: RenameOwed): void {
    this.readLeft();
    // One an earlier boot left may be gone from the disk before this read it.
    const rename = this.find(taken.from, taken.to) ?? this.addLeft([taken])[0]!;
    const { again } = rename;
    rename.waits = false;
    rename.again = [];
    if (again.length === 0) return;
    this.send(
      rename,
      again.some(({ outside }) => outside)
    );
    // One that leads on from it may have gone again before it did.
    for (const rise of again) this.carry(rise, rename);
  }

  /** Add renames an earlier boot left: what rose since each was sent is not known, so it goes again. */
  private addLeft(left: readonly RenameOwed[]): Renamed[] {
    const added = left.map(({ from, to }): Renamed => ({
      from,
      to,
      waits: true,
      again: [],
      unsure: false,
    }));
    this.renames.unshift(...added);
    for (const rename of added) {
      const renames = [rename, ...this.join(rename)];
      rename.again = [{ id: rename.from, outside: false, renames }];
    }
    return added;
  }

  /** Send again what was sent while a mark waited that may be its chat's, once none does. */
  private sureAgain(): void {
    const unsure = this.renames.filter((rename) => rename.unsure);
    if (unsure.length === 0 || this.marksWaiting('').unknown) return;
    for (const rename of unsure) rename.unsure = false;
    for (const rename of unsure) {
      const { from } = rename;
      this.carry({ id: from, outside: false, renames: [rename, ...this.leadingOn(rename.to)] });
    }
  }

  private find(from: string, to: string): Renamed | undefined {
    return this.renames.find((one) => one.from === from && one.to === to);
  }

  /** Read what an earlier boot left waiting, once; `false` while the disk cannot be read. */
  private readLeft(): boolean {
    if (this.leftRead) return true;
    try {
      const left = this.deps.outbox
        .renamesOwed()
        .filter(
          ({ from, to }, at, all) =>
            !this.find(from, to) &&
            all.findIndex((one) => one.from === from && one.to === to) === at
        );
      this.addLeft(left);
      this.leftRead = true;
    } catch (error) {
      logger.warn('[SessionRelay] the renames waiting here could not be read', {
        error: (error as Error).name,
      });
    }
    return this.leftRead;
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
    const { theirs, unknown } = this.marksWaiting(chat);
    return theirs || unknown;
  }

  /** Whether a mark raised here on a chat waits for its home, and whether one waits that may be any chat's. */
  private marksWaiting(chat: string): { theirs: boolean; unknown: boolean } {
    try {
      const chats = this.deps.outbox
        .marksOwed()
        .map((runId) => (runId === null ? undefined : this.deps.turns.chatRanIn(runId)));
      return { theirs: chats.includes(chat), unknown: chats.includes(undefined) };
    } catch (error) {
      logger.warn('[SessionRelay] the marks waiting here could not be read; a turn starts marked', {
        error: (error as Error).name,
      });
      return { theirs: false, unknown: true };
    }
  }
}

/** A rise's renames that come after one of them. */
function renamesAfter({ renames }: Rise, one: Renamed): Renamed[] {
  return renames.slice(renames.indexOf(one) + 1);
}

/**
 * A turn's rules object with what a read of outside words makes true.
 *
 * @param object - The object, as its copy says.
 */
export function asMarked(object: TurnRules): TurnRules {
  return raisedRules(object, READ_OUTSIDE);
}
