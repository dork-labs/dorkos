/**
 * The home's half of a new id another computer gives a chat with no run it knows (step W20 S4a).
 *
 * The home ties the new id to that computer, on that computer's word, only when:
 * - the old id is tied to that computer, by the binding this home wrote; and
 * - the new id is that computer's already, or no record here or runtime on this Mac knows it.
 *
 * **Every limit the old id has goes with it**, from this home's own records only: its settings, who
 * started it, its hold, its key limit, its teammates, whose words it holds, and the level its last
 * turn here ran at, unless that was Full. A new id that is that computer's already keeps the stricter
 * of the two. Everything is written in the report's own transaction, so all of it lands or none.
 *
 * Whatever cannot be read, placed or saved leaves the rename waiting on that computer, which starts
 * the new id's turns marked meanwhile.
 *
 * @module startup/computers/renames/rename-remote
 */
import { eq, sessionMetadata, type Db } from '@dorkos/db';
import { chatKeyLimit } from '../../../services/core/turn-power/chat-row/chat-key-limit.js';
import {
  carryBridgedSender,
  chatHeldStrangerWords,
  chatKeys,
} from '../../../services/core/turn-power/continuation-hold.js';
import { isFullLevel } from '../../../services/core/turn-power/full-autonomy.js';
import {
  carryTurnLevel,
  latestTurnLevelAmong,
} from '../../../services/core/turn-power/turn-levels.js';
import { hasMarks } from '../../../services/core/turn-power/turn-marks.js';
import { carryChainOrigin } from '../../../services/core/turn-power/turn-start-marks.js';
import { destinationRefusal } from '../../../services/conversations/chat-origin/chat-rekey.js';
import type { RecordPorts } from '../../../services/runs/records/ports.js';
import { ChatComputerBindings } from '../../../services/runs/remote-runs/chat-bindings.js';
import type { RunStore } from '../../../services/runs/run-store.js';
import { addOutsiderMark } from '../../../services/runs/turn-levels/run-marks.js';
import { RenameWaitsError } from '../../../services/runs/wire-receipts/renames.js';
import { everyIdOf, primaryOf } from '../../../services/session/resolution/session-key-registry.js';
import type { NativeChat } from './native-chats.js';
import { chatMarksKept, keepChatMarks, noteReadElsewhere } from '../remote-chat-marks.js';

/**
 * Most new ids one computer may tie in an hour; past it a rename waits.
 *
 * @internal Exported for testing.
 */
export const NEW_IDS_PER_HOUR = 60;

const HOUR_MS = 60 * 60_000;

/** What a rename is decided from, beside the machine store. */
export interface RemoteRenameDeps {
  /** The run store, once startup installed it. */
  storeOf(): RunStore | undefined;
  /** Whether a runtime on this Mac has a chat ({@link NativeChat}). */
  native(chatId: string): NativeChat;
  /** The clock (ms). */
  now?(): number;
}

/**
 * Open the writer.
 *
 * @param db - The machine store.
 * @param deps - See {@link RemoteRenameDeps}.
 */
export function remoteRenames(
  db: Db,
  { storeOf, native, now = Date.now }: RemoteRenameDeps
): NonNullable<RecordPorts['carryRename']> {
  const bindings = new ChatComputerBindings(db);
  const tiedAt = new Map<string, number[]>();

  /** Keep the old chat marked, and wait: the new id cannot be used now. */
  const wait = (from: string, why: string) =>
    new RenameWaitsError(why, () => {
      if (chatMarksKept(from).outsider !== true) keepChatMarks(from, { outsider: true });
    });

  const tiedLately = (hostId: string) =>
    (tiedAt.get(hostId) ?? []).filter((at) => now() - at < HOUR_MS);

  /** Whether anything here but a binding knows an id as another chat's. */
  function known(from: string, to: string): boolean {
    if (everyIdOf(to).length > 1 && primaryOf(to) !== primaryOf(from)) return true;
    const store = storeOf();
    if (!store || store.listForChat(to).length > 0) return true;
    const row = db.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, to)).get();
    if (row) return true;
    return db.transaction((tx) => destinationRefusal(tx, from, to, null, false)) !== undefined;
  }

  /** Tie a new id nothing here knows, with the old id's own row. */
  function tie(from: string, to: string, hostId: string): void {
    if (known(from, to)) throw wait(from, 'the new id is another chat’s');
    const here = native(to);
    // Not marked for this: the lookup is over by the next try.
    if (here === 'asking') throw new RenameWaitsError('this Mac’s runtimes are still asked');
    if (here === 'here') throw wait(from, 'the new id is a chat of this Mac’s');
    if (tiedLately(hostId).length >= NEW_IDS_PER_HOUR)
      throw wait(from, 'too many new ids this hour');
    const binding = bindings.get(from)!;
    const row = db.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, from)).get();
    // Its row is written with its binding, so one that is gone says nothing of its limits.
    if (!row) throw wait(from, 'the old id has no record');
    const at = new Date(now()).toISOString();
    if (!bindings.bind({ ...binding, sessionId: to, boundAt: at })) {
      throw wait(from, 'the new id is another computer’s');
    }
    // A billing launch stays the old id's own.
    const own = { requiredLaunchId: null, lastAutoResumeFor: null, createdAt: at };
    db.insert(sessionMetadata)
      .values({ ...row, ...own, sessionId: to })
      .run();
  }

  /** Give the new id what the old one is held to, keeping the stricter of the two. */
  function carryLimits(
    { from, to, outside }: { from: string; to: string; outside: boolean },
    markedBefore: boolean
  ): 'marked' | 'tied' {
    const marks = { ...chatMarksKept(from), ...(outside ? { outsider: true as const } : {}) };
    const limit = chatKeyLimit(from);
    carryBridgedSender(from, to);
    if (chatHeldStrangerWords(from) && !chatHeldStrangerWords(to)) {
      throw wait(from, 'whose words it holds could not be carried');
    }
    if (hasMarks(marks) || limit !== undefined) keepChatMarks(to, marks, limit);
    const level = latestTurnLevelAmong(chatKeys(from));
    // Full is chosen for one chat on this Mac, so it never follows to an id of another computer's.
    if (level !== undefined && !isFullLevel(level)) carryTurnLevel(from, to);
    else carryChainOrigin(from, to);
    if (marks.outsider !== true) return 'tied';
    noteReadElsewhere(to);
    // A turn already going there took its rules before this.
    const store = storeOf();
    const live = store?.liveRunOf(to);
    if (store && live) addOutsiderMark(store, live.id);
    return markedBefore ? 'tied' : 'marked';
  }

  return (rename, hostId) => {
    const { from, to } = rename;
    if (bindings.get(from)?.hostId !== hostId) {
      // Its own rename may still be on its way, so this one is not another chat's yet.
      throw new RenameWaitsError('the old id is not tied to that computer');
    }
    if (from === to) return 'tied';
    if (bindings.get(to)?.hostId === hostId)
      return carryLimits(rename, chatMarksKept(to).outsider === true);
    tie(from, to, hostId);
    const carried = carryLimits(rename, false);
    tiedAt.set(hostId, [...tiedLately(hostId), now()]);
    return carried;
  };
}
