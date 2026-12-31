/**
 * An agent computer's half of a call refused because of a mark, and of a chat's
 * new id, in a chat with no run it knows (step W20 S4a). Each goes home as a
 * record that needs no run, and its home decides what it may name
 * (`runs/records/runless-lines.ts`).
 *
 * A gate can refuse the same call over and over, so each chat, gate and tool
 * gets one record an hour, and one more at its end that counts the repeats.
 *
 * @module services/core/record-producer/runless-records
 */
import { recordCount, type ComputerRecordOf } from '@dorkos/shared/computer-records';
import { recordProducer } from './record-producer.js';

/** The producer, declared as this module loads so boot's check sees it (R4). */
const reportRefusal = recordProducer('runless-refusals', ['runless_refusal']);
const reportRename = recordProducer('runless-renames', ['runless_rename']);

/** The computer itself, as the record's schema names it. */
const BY_THIS_COMPUTER = { kind: 'runtime', runtime: 'dorkos' } as const;

const HOUR_MS = 60 * 60_000;

/** The most refusals counted apart; past it the oldest is said, then counted anew. */
const REFUSALS_MAX = 1_000;

type Refusal = Pick<ComputerRecordOf<'runless_refusal'>, 'chatId' | 'toolRef' | 'gate'>;

/** One chat, gate and tool, this hour. */
interface Hour {
  refusal: Refusal;
  /** How many got no record of their own. */
  more: number;
  timer: ReturnType<typeof setTimeout>;
}

/** The writer of refusals in a chat with no run, and how to say what is still counted. */
export interface RunlessRefusalsHome {
  /** Report one refusal, or count it. */
  write(chatId: string, toolRef: string, gate: Refusal['gate']): void;
  /** Say every count still owed, for a normal stop. */
  flush(): void;
}

/**
 * The writer of refusals in a chat with no run, on an agent computer.
 *
 * @param now - The computer's clock.
 */
export function runlessRefusalsHome(now: () => number = Date.now): RunlessRefusalsHome {
  const hours = new Map<string, Hour>();
  const say = (refusal: Refusal, moreTimes?: number) =>
    reportRefusal({
      kind: 'runless_refusal',
      actor: BY_THIS_COMPUTER,
      at: now(),
      ...refusal,
      ...(moreTimes !== undefined ? { moreTimes: recordCount(moreTimes) } : {}),
    });
  /** The hour is over: the next one is said again. A record that cannot be saved is kept (`kept-until-taken.ts`). */
  const end = (key: string, hour: Hour) => {
    clearTimeout(hour.timer);
    hours.delete(key);
    if (hour.more > 0) say(hour.refusal, hour.more);
  };
  return {
    write: (chatId, toolRef, gate) => {
      const key = `${chatId}\n${gate}\n${toolRef}`;
      const hour = hours.get(key);
      if (hour) {
        hour.more += 1;
        return;
      }
      const refusal = { chatId, toolRef, gate };
      say(refusal);
      const timer = setTimeout(() => end(key, hours.get(key)!), HOUR_MS);
      timer.unref?.();
      hours.set(key, { refusal, more: 0, timer });
      if (hours.size > REFUSALS_MAX) end(...hours.entries().next().value!);
    },
    flush: () => {
      for (const [key, hour] of hours) end(key, hour);
    },
  };
}

/** What this computer holds of the marks and renames its home may not have (`local-marks.ts`). */
export interface RenamesHeldHere {
  /** Hold a chat's new id, and say what to send; `undefined` when the same rename waits already. */
  renamed(from: string, to: string): { outside: boolean } | undefined;
  /** Whether the rename that gave a chat its id waits here. */
  renameOwed(chat: string): boolean;
}

/**
 * The writer of a rename in a chat with no run, on an agent computer. One whose run already says it
 * goes this way too while an earlier rename of the same chat waits: the home's record of the old id
 * does not hold every limit yet, and this one is sent only after that.
 *
 * @param held - What holds the new id until its home takes it.
 * @param now - The computer's clock.
 */
export function runlessRenamesHome(
  held: RenamesHeldHere,
  now: () => number = Date.now
): (from: string, to: string, runSaysSo: boolean) => void {
  return (from, to, runSaysSo) => {
    if (runSaysSo && !held.renameOwed(from)) return;
    // Held first, so a turn under the new id is marked whatever becomes of the record.
    const rename = held.renamed(from, to);
    if (!rename) return;
    reportRename({
      kind: 'runless_rename',
      actor: BY_THIS_COMPUTER,
      at: now(),
      fromChatId: from,
      toChatId: to,
      ...(rename.outside ? { outside: true as const } : {}),
    });
  };
}
