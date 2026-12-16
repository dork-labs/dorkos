/**
 * The home's half of `asks.raise` (spec `space-computer-contract` §5.7 and
 * §15 D5, step W14): an ask another computer raises for a person's decision.
 *
 * - **Who asked** is the connection's proven computer record and its boot,
 *   never anything the ask says.
 * - **Once.** An ask is keyed by that computer, that boot and the ask's own
 *   id. A repeat of the same key while the card waits joins it and gets the
 *   same answer; a repeat after it was decided gets the answer kept in its
 *   receipt (`wire_receipts`, `outcome_json`). A receipt still `running` when
 *   no card waits (the home restarted while it waited) answers `expired`: that
 *   card is gone and its answer is never given.
 * - **Who decides** is the decider startup hands in. Until a person's yes to
 *   another computer's ask can be kept apart from this home's own consent (a
 *   yes names that computer's folders, and this home's consent lists are keyed
 *   by folder), the decider answers every ask from another computer
 *   `unwired`: nobody is asked and nothing is recorded, so the computer goes
 *   on as if it had no home to ask ({@link refuseRemoteAsks}).
 *
 * @module services/runs/wire-receipts/wire-asks
 */
import { and, eq, wireReceipts, type Db } from '@dorkos/db';
import { AskAnswerSchema, type AskAnswer, type AskRequest } from '@dorkos/shared/computer-asks';
import type { AsksRaiseCall } from '@dorkos/shared/wire/records';
import { decodeTime } from 'ulidx';
import { outcomeJsonOf } from './wire-receiver.js';

/** The computer an ask came on, as the channel proved it. */
interface AskCaller {
  /** Its computer record, `dork:host:` and a ULID. */
  hostId: string;
  /** The boot of the connection it came on. */
  bootId: string;
}

/**
 * Decides one ask from another computer. Never rejects. A decider that puts
 * nothing in front of anyone and records nothing says so (`recordsNothing`):
 * its answers need no receipt, since asking again changes nothing.
 *
 * @internal Exported for testing.
 */
export type WireAskDecider = ((ask: AskRequest, caller: AskCaller) => Promise<AskAnswer>) & {
  readonly recordsNothing?: true;
};

/** How far an ask's id may be from the home's clock: the receipts' life, and a little ahead. */
const ASK_ID_PAST_MS = 7 * 24 * 60 * 60 * 1_000;
const ASK_ID_AHEAD_MS = 5 * 60 * 1_000;

/** Takes the asks another computer raises. */
interface WireAsks {
  /**
   * Raise one ask, or join the one already raised under the same key.
   *
   * @param call - The ask, as its frame carried it.
   * @param caller - The computer and boot it came on.
   */
  raise(call: AsksRaiseCall, caller: AskCaller): Promise<AskAnswer>;
}

/**
 * The decider until another computer's consent is kept apart from this
 * home's: every ask is answered `unwired`, so nobody is asked and nothing is
 * recorded. Each is counted as a drop ({@link WireAsksOptions.dropped}).
 */
export function refuseRemoteAsks(): WireAskDecider {
  const decide = async (): Promise<AskAnswer> => ({ outcome: 'unwired' });
  return Object.assign(decide, { recordsNothing: true as const });
}

/** What the asks take besides the store and the decider. */
interface WireAsksOptions {
  /** The clock (ms); the wall clock when not given. */
  now?: () => number;
  /**
   * Log and count an ask answered `unwired`, per computer: the receiver's own
   * drop counter (`WireReceiver.dropped`), so reports and asks are counted together.
   */
  dropped?: (caller: AskCaller, op: 'asks.raise', why: string) => void;
}

/**
 * Open the asks over the receipts.
 *
 * @param db - The machine store.
 * @param decide - Who decides an ask.
 * @param options - The clock and the drop counter.
 */
export function createWireAsks(
  db: Db,
  decide: WireAskDecider,
  options: WireAsksOptions = {}
): WireAsks {
  const now = options.now ?? Date.now;
  const unwired = (caller: AskCaller, why: string): AskAnswer => {
    options.dropped?.(caller, 'asks.raise', why);
    return { outcome: 'unwired' };
  };
  const waiting = new Map<string, Promise<AskAnswer>>();
  const keyOf = (caller: AskCaller, id: string) => `${caller.hostId} ${caller.bootId} ${id}`;
  const rowOf = (caller: AskCaller, id: string) =>
    and(
      eq(wireReceipts.hostId, caller.hostId),
      eq(wireReceipts.bootId, caller.bootId),
      eq(wireReceipts.callId, id)
    );

  /** The answer a receipt keeps, or `undefined` when there is no receipt. */
  function kept(caller: AskCaller, id: string): AskAnswer | undefined {
    const row = db.select().from(wireReceipts).where(rowOf(caller, id)).get();
    if (!row) return undefined;
    // An id already used for a report, or a card a restart left waiting, is never answered yes.
    if (row.op !== 'asks.raise') return { outcome: 'unknown' };
    if (row.state === 'running') return { outcome: 'expired' };
    const answer = AskAnswerSchema.safeParse(JSON.parse(row.outcomeJson ?? 'null'));
    return answer.success ? answer.data : { outcome: 'unknown' };
  }

  /** When an ask's id says it was made, or `undefined` when that is too far from this home's clock to take (as for reports). */
  function madeAt(id: string): number | undefined {
    let made: number;
    try {
      made = decodeTime(id);
    } catch {
      return undefined;
    }
    return made < now() - ASK_ID_PAST_MS || made > now() + ASK_ID_AHEAD_MS ? undefined : made;
  }

  /** Ask the decider, a throw included, never rejecting; an `unwired` answer is counted. */
  const asked = (call: AsksRaiseCall, caller: AskCaller) =>
    Promise.resolve()
      .then(() => decide(call.ask, caller))
      .catch((): AskAnswer => ({ outcome: 'unknown' }))
      .then((answer) =>
        answer.outcome === 'unwired'
          ? unwired(caller, 'another computer’s ask, not shown yet')
          : answer
      );

  return {
    raise(call, caller) {
      const made = madeAt(call.id);
      if (made === undefined) return Promise.resolve(unwired(caller, 'an id far from this clock'));
      // Nothing shown and nothing recorded: asking again is the same, so no receipt is kept.
      if (decide.recordsNothing) return asked(call, caller);
      const key = keyOf(caller, call.id);
      const joined = waiting.get(key);
      if (joined) return joined;
      const done = kept(caller, call.id);
      if (done) return Promise.resolve(done);
      db.insert(wireReceipts)
        .values({
          hostId: caller.hostId,
          bootId: caller.bootId,
          callId: call.id,
          op: 'asks.raise',
          runId: null,
          state: 'running',
          // The later of now and the id's own time, so the receipt outlives every repeat of it.
          createdAt: Math.max(now(), made),
        })
        .run();
      const answer = asked(call, caller)
        .then((decided) => {
          db.update(wireReceipts)
            .set({ state: 'done', outcome: 'answered', outcomeJson: outcomeJsonOf(decided) })
            .where(rowOf(caller, call.id))
            .run();
          return decided;
        })
        .finally(() => waiting.delete(key));
      waiting.set(key, answer);
      return answer;
    },
  };
}
