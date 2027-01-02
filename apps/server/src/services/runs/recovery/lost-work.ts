/**
 * `lost_work_wake` (spec `turns-survive-restarts` §6.2, §7.3 step 4): today's
 * background-work wake (DOR-2065), routed through the run record and
 * unchanged for the user. After a restart, a chat whose ended turn left
 * background work running gets a new turn with the same message, under the
 * same skips: a busy chat, a room's or a task's chat.
 *
 * Recovery saves one effect per record that wakes, before the worker starts,
 * and only for a chat whose runtime declares `wakesForLostBackgroundWork`
 * (§7.2), read per runtime, never assumed. The handler wakes the chat through
 * the computer face's seam (`wakeChatForLostWork`), whose run carries the
 * effect's key as its `start_key` (`lost-work:<sessionId>:<since>`, numbered
 * when an earlier one never began): a boot that dies mid-wake finds that run
 * and wakes nobody twice. A record is let go once its chat is settled: its turn
 * began, or the chat was busy or gone. A wake that throws is tried again with
 * the worker's backoff.
 *
 * **When the tries run out** (the effect's hour, its last failed try, or a
 * record already past `RUNS.RESTART_AGE_BOUND_MS` at a restart) the person gets
 * one card, saved in the write that ends the effect, and the record is let go
 * after it. That card is the last word: no later boot tries again, and a wake
 * still on its way starts no turn ({@link assertLostWorkMayStart}).
 *
 * **When the chat's agent moved** (spec `space-computer-contract` §9; step
 * W20) the chat takes no more turns, so none starts: the person's card is saved
 * in the write that ends the effect, and only then is the record let go. While
 * the move is under way the effect waits, for it may bring the agent back.
 *
 * @module services/runs/recovery/lost-work
 */
import { z } from 'zod';
import { RUNS } from '../../../config/constants.js';
import type { WakeOutcome } from '../../session/turn-port/index.js';
import type { EffectStore, NewEffect, TurnEffect } from '../effects/effect-store.js';
import { retryDelayMs, type EffectAnswer, type EffectHandler } from '../effects/worker.js';
import { lostWorkGivenUpNotice } from '../effects/wake-not-delivered.js';
import { leftBehindCard, type StaysWhere } from '../remote-runs/left-behind.js';
import { remoteTargetOf, type RemoteTargetSources } from '../remote-runs/remote-target.js';
import type { RunStore, TurnRun } from '../run-store.js';
import { LEFT_BEHIND } from '../run-types.js';

/**
 * One chat a restart cut short while its ended turn held background work, as
 * the runtime that held the work recorded it (Claude Code's background-work
 * ledger writes these).
 */
export interface LostWorkRecord {
  /** The key the chat's process was filed under in the server that stopped. */
  key: string;
  /** The chat. */
  sessionId: string;
  /** The folder the chat runs in. */
  cwd: string;
  /** When the process started holding the work, epoch ms. */
  since: number;
  /** The runtime that held it, when the record says; else the chat's own. */
  runtime?: string;
}

/** The effect's payload: the record, by reference. */
const LostWorkPayloadSchema = z.strictObject({
  sessionId: z.string().min(1),
  cwd: z.string().min(1),
  since: z.number(),
});

/** What every lost-work wake's key begins with. */
const LOST_WORK_KEY = 'lost-work:';

/** The key, and the wake's `start_key`, of one record's wake. */
export function lostWorkKey(record: Pick<LostWorkRecord, 'sessionId' | 'since'>): string {
  return `${LOST_WORK_KEY}${record.sessionId}:${record.since}`;
}

/**
 * The effect that wakes one record's chat.
 *
 * @param record - The record.
 * @param now - The clock, epoch ms.
 */
export function lostWorkWakeEffect(record: LostWorkRecord, now: number): NewEffect {
  return {
    kind: 'lost_work_wake',
    key: lostWorkKey(record),
    sessionId: record.sessionId,
    payload: {
      sessionId: record.sessionId,
      cwd: record.cwd,
      since: record.since,
    } satisfies z.infer<typeof LostWorkPayloadSchema>,
    delivery: 'repeatable',
    notAfter: now + RUNS.RESTART_FOLLOW_UP_MS,
  };
}

/** How soon a wake that was taken is asked whether its turn began. */
const BEGAN_CHECK_MS = 1_000;

/** What an effect waits for once its wake was taken: its turn to begin. */
const STARTING = 'start';

/** What an effect waited for when it was last handed back. */
function waitsFor(effect: Pick<TurnEffect, 'outcome'>): unknown {
  const { outcome } = effect;
  return typeof outcome === 'object' && outcome !== null && 'waiting' in outcome
    ? outcome.waiting
    : undefined;
}

/** How soon a wake waiting for its agent's move is asked again. */
const MOVE_CHECK_MS = 30_000;

/** Cancelled for good: someone took it back, the person has the card, or its words may have been read. */
const NEVER_AGAIN: ReadonlySet<string> = new Set([
  'stopped',
  'removed',
  'outcome_unknown',
  LEFT_BEHIND,
]);

/** Whether a wake's run settles its record: its turn began, or it must not be tried again. */
function settles(run: TurnRun): boolean {
  if (run.startedAt !== null || run.status === 'ended' || run.status === 'settled') return true;
  if (run.status !== 'cancelled') return false;
  return NEVER_AGAIN.has(run.endingDetail.cancelledBecause ?? '');
}

/** A record's latest wake run, how many it made, and the key its next one is made under. */
function latestWake(
  runs: Pick<RunStore, 'findByStartKey'>,
  key: string
): { run: TurnRun | undefined; made: number; nextKey: string } {
  let run: TurnRun | undefined;
  let nextKey = key;
  for (let made = 0; ; made += 1) {
    const next = runs.findByStartKey(nextKey);
    if (!next) return { run, made, nextKey };
    run = next;
    nextKey = `${key}:${made + 2}`;
  }
}

/**
 * Whether a record's wake is settled by a run it made.
 *
 * @param runs - The run store.
 * @param key - The record's wake key.
 */
export function lostWorkSettled(runs: Pick<RunStore, 'findByStartKey'>, key: string): boolean {
  const { run } = latestWake(runs, key);
  return run !== undefined && settles(run);
}

/** What the handler needs. */
export interface LostWorkWakeDeps {
  runs: RunStore;
  effects: Pick<EffectStore, 'transaction' | 'insert' | 'byKey'>;
  /** Wake one chat: the computer face's seam (`wakeChatForLostWork`). */
  wakeLostWork: (chat: {
    sessionId: string;
    cwd: string;
    startKey: string;
  }) => Promise<WakeOutcome>;
  /** The key a chat's records are kept under, by any id it answers to. */
  keyOf: (chatId: string) => string;
  /** Let a record go once its chat is settled, by the effect's key; a no-op for one this boot never read. */
  release: (key: string) => void;
  /** Where chats and agents are; none, every chat runs here. */
  remote?: RemoteTargetSources;
}

/** Where a chat that held work on this computer may take a turn now: here, nowhere more, or not yet known. */
function placeOf(
  remote: RemoteTargetSources | undefined,
  chatKey: string
): 'here' | 'moving' | StaysWhere {
  const target = remote ? remoteTargetOf(remote, chatKey, undefined) : { kind: 'here' as const };
  if (target.kind === 'here') return 'here';
  if (target.kind === 'wait') return target.stays ?? 'moving';
  // Its work ran here, so an unbound chat is this home's, whatever its row still says.
  return target.binding ? 'computer' : 'home';
}

/** Whether an effect ended with its work not done, so its person has the card. */
function gaveUp(effect: Pick<TurnEffect, 'state'> | undefined): boolean {
  return effect?.state === 'expired' || effect?.state === 'dropped';
}

/**
 * Ask again, in the write that starts a lost-work wake's turn, that it may
 * still start: its effect may have ended while the wake was on its way, and
 * its agent may have left since the handler asked. A throw undoes that write,
 * so nothing runs, and the handler's next look finds where the chat stays. Any
 * other run passes.
 *
 * @param effects - The outbox, which holds the wake's effect.
 * @param remote - Where chats and agents are; none, every chat runs here.
 * @param run - The run, as just moved.
 * @throws When the wake is over, the chat takes no turn here, or where it is can't be read.
 */
export function assertLostWorkMayStart(
  effects: Pick<EffectStore, 'byKey'>,
  remote: RemoteTargetSources | undefined,
  run: Pick<TurnRun, 'status' | 'startKey' | 'sessionId'>
): void {
  if (run.status !== 'started' || !run.startKey?.startsWith(LOST_WORK_KEY)) return;
  // A later try's key is its effect's with a number after it (`latestWake`).
  const effect = effects.byKey(run.startKey) ?? effects.byKey(run.startKey.replace(/:\d+$/, ''));
  if (effect?.state !== 'pending' && effect?.state !== 'leased')
    throw new Error('This wake is over: its work was settled or given up.');
  if (placeOf(remote, run.sessionId) !== 'here')
    throw new Error('The chat takes no turn on this computer: its agent has moved.');
}

/**
 * The handler: wake the chat once, and let its record go once settled.
 *
 * @param deps - The run record, the wake, the record's release and where chats run.
 */
export function lostWorkWakeHandler(deps: LostWorkWakeDeps): EffectHandler {
  /** Where a chat stays for good, or `undefined` while it doesn't or that can't be read. */
  const staysAt = (chatKey: string): StaysWhere | undefined => {
    try {
      const place = placeOf(deps.remote, chatKey);
      return place === 'here' || place === 'moving' ? undefined : place;
    } catch {
      return undefined;
    }
  };
  /** Save the card for work given up, in the caller's transaction; none when a turn began after all. */
  const tellGivenUp = (effect: TurnEffect, now: number): void => {
    if (effect.sessionId === null || lostWorkSettled(deps.runs, effect.key)) return;
    const sessionId = deps.keyOf(effect.sessionId);
    const where = staysAt(sessionId);
    deps.effects.insert(
      where
        ? leftBehindCard(deps, { sessionId, what: 'background', where }, now)
        : lostWorkGivenUpNotice({ sessionId, work: effect.key }, now)
    );
  };
  /** The effect ended, inside that write: given up, it owes the card, and its record goes after it. */
  const ended = ({ key }: TurnEffect): void => {
    const effect = deps.effects.byKey(key);
    if (!effect || !gaveUp(effect)) return;
    tellGivenUp(effect, Date.parse(effect.settledAt!));
    queueMicrotask(() => {
      try {
        // Read again: a write that was undone owes the wake as before.
        if (gaveUp(deps.effects.byKey(key))) deps.release(key);
      } catch {
        // The next boot finds the effect ended, and lets the record go.
      }
    });
  };

  return {
    onExpired: ended,
    onEnded: ended,
    async handle(effect, ctx) {
      const parsed = LostWorkPayloadSchema.safeParse(effect.payload);
      if (!parsed.success) return { kind: 'drop', reason: 'unreadable_payload' };
      const { sessionId, cwd, since } = parsed.data;
      const settle = (outcome: unknown): EffectAnswer => {
        deps.release(effect.key);
        return { kind: 'done', outcome };
      };
      const later = (ms: number, waiting: string): EffectAnswer => ({
        kind: 'wait',
        retryAt: ctx.now() + ms,
        outcome: { waiting },
      });

      const { run: last, made, nextKey } = latestWake(deps.runs, effect.key);
      if (last && settles(last)) return settle({ alreadyWoken: true });
      // Too old to carry on by itself: said once, never dropped without a word.
      if (ctx.now() - since > RUNS.RESTART_AGE_BOUND_MS) {
        deps.effects.transaction(() => {
          tellGivenUp(effect, ctx.now());
          ctx.markDone({ givenUp: 'too_old' });
        });
        return settle({ givenUp: 'too_old' });
      }
      if (last && last.status !== 'cancelled') return later(BEGAN_CHECK_MS, STARTING);
      // Taken, and then its turn never began: tried again, waiting longer each time.
      if (last && waitsFor(effect) === STARTING) return later(retryDelayMs(made), 'retry');

      const chatKey = deps.keyOf(sessionId);
      const place = placeOf(deps.remote, chatKey);
      if (place === 'moving') return later(MOVE_CHECK_MS, 'moving');
      if (place !== 'here') {
        // Asked again in the write that saves the card, so a card never tells of a chat that can go on.
        const told = deps.effects.transaction(() => {
          const where = placeOf(deps.remote, chatKey);
          if (where === 'here' || where === 'moving') return false;
          const chat = { sessionId: chatKey, what: 'background', where };
          deps.effects.insert(leftBehindCard(deps, chat, ctx.now()));
          ctx.markDone({ leftBehind: where });
          return true;
        });
        return told ? settle({ leftBehind: true }) : later(BEGAN_CHECK_MS, 'moving');
      }

      const outcome = await deps.wakeLostWork({ sessionId, cwd, startKey: nextKey });
      if (outcome === 'failed') throw new Error('The chat could not be woken yet');
      const run = deps.runs.findByStartKey(nextKey);
      if (outcome === 'woken' && run && !settles(run)) return later(BEGAN_CHECK_MS, STARTING);
      return settle({ wake: outcome });
    },
  };
}
