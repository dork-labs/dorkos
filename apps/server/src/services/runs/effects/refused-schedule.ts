/**
 * Telling somebody that a schedule keeps being refused a tool (DOR-4545): the
 * two effects that carry it, and the delivery of the one that wakes the agent.
 *
 * The tasks domain decides, inside the write that ends the refused run, whether
 * anybody is told and who (`tasks/notices/refused-schedule-teller.ts`). It saves
 * one of these there, so the ending and what follows it commit together:
 *
 * - a `wake_chat` for the agent that owns the schedule, in a new chat;
 * - a `notify_person` when only a person can act.
 *
 * **Once per problem.** A problem is named by the first run that was refused, and
 * both keys carry it, so a repeat or a restart tells nobody twice.
 *
 * **References only.** What the turn says, its level and its marks are read when
 * it starts, through {@link RefusedSchedules}, which startup hands in: this
 * domain does not read schedules.
 *
 * **Never lost.** A wake that ends with no turn (its agent paused or not found, its
 * deadline passed, its start refused) tells the person instead. One the schedule
 * has outlived (switched off, deleted, running well again) tells nobody.
 *
 * @module services/runs/effects/refused-schedule
 */
import { z } from 'zod';
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import { wakeStartKey } from '@dorkos/shared/turn-port';
import type { NotificationStoredWitness } from '../../notifications/notification-store.js';
import type { RunStore } from '../run-store.js';
import { TurnStartRefusedError, type SpaceTurnPort, type WordSource } from '../turn-port.js';
import type { EffectAnswer, EffectContext } from './effect-handler.js';
import type { EffectStore, NewEffect, TurnEffect } from './effect-store.js';

/** How long a wake may wait to make its turn, and a notice to be told. */
const NOT_AFTER_MS = 24 * 60 * 60_000;

/** The source kind of the wake, its payload and its run's words; the words' id is the effect's. */
export const REFUSED_SCHEDULE_SOURCE = 'schedule-refused';

const problemFields = {
  scheduleId: z.string().min(1),
  /** The refused run that is being told about: the latest one when it was saved. */
  runId: z.string().min(1),
  /** The first refused run of the problem, which names it. */
  problemId: z.string().min(1),
};

/** What a refused schedule's wake saves: references only. */
const RefusedScheduleWakeSchema = z.strictObject({
  source: z.literal(REFUSED_SCHEDULE_SOURCE),
  ...problemFields,
  /** The agent that owned the schedule when the run was refused. */
  agentId: z.string().min(1),
  /** The new chat its turn opens, minted when the wake is saved. */
  sessionId: z.string().min(1),
});

/** What the person's notice saves: references only. */
export const RefusedScheduleNoticeSchema = z.strictObject({
  notice: z.literal('schedule_refused'),
  ...problemFields,
});

/** One problem of one schedule. */
export type RefusalRef = Pick<
  z.infer<typeof RefusedScheduleNoticeSchema>,
  'scheduleId' | 'runId' | 'problemId'
>;

/** A refused schedule's wake, minus the word that names its kind. */
export type RefusedScheduleWake = Omit<z.infer<typeof RefusedScheduleWakeSchema>, 'source'>;

/** The turn the wake starts, as the tasks domain reads it at launch. */
export interface RefusedScheduleTurn {
  content: string;
  /** The loosest level the turn may run at: always named. */
  permissionCeiling: TurnPermissionCeiling;
  /** The turn starts under words from outside the team. */
  outsider: boolean;
  runtime?: string;
}

/** What is left to do about a problem when its wake is due. */
type RefusedScheduleLook =
  /** The agent can still act: start its turn. */
  | { kind: 'turn'; turn: RefusedScheduleTurn }
  /** Nothing is wrong any more, or the schedule is somebody else's: tell nobody. */
  | { kind: 'over'; reason: string }
  /** The agent cannot be woken: tell the person. */
  | { kind: 'person'; reason: string };

/** What this domain asks of the tasks domain, handed in at startup. */
export interface RefusedSchedules {
  /** The owning agent's set level, and the runtime its chat starts on. Never throws. */
  power(
    wake: RefusedScheduleWake
  ): Promise<{ level: TurnPermissionCeiling; runtime?: string } | undefined>;
  /** Read the schedule, its marks and the agent as they are now, in the caller's transaction. */
  look(
    wake: RefusedScheduleWake,
    power: { level: TurnPermissionCeiling; runtime?: string } | undefined
  ): RefusedScheduleLook;
  /** The turn's words, or `undefined` when the schedule is gone. */
  words(wake: RefusedScheduleWake): string | undefined;
  /** Record that the wake made its turn, once its transaction commits. */
  started(wake: RefusedScheduleWake, turn: RefusedScheduleTurn): void;
  /** Write the person's notice; `gone` when the run or its schedule no longer exists. */
  tellPerson(
    ref: RefusalRef,
    onStored: NotificationStoredWitness
  ): Promise<{ deduped?: boolean } | 'gone'>;
}

/** The part every key of one problem shares. */
const problemKey = ({ scheduleId, problemId }: RefusalRef): string => `${scheduleId}:${problemId}`;

/**
 * The wake for the agent that owns a refused schedule.
 *
 * @param wake - The problem, the agent and the chat its turn opens.
 * @param now - The clock, epoch ms.
 */
export function refusedScheduleWake(wake: RefusedScheduleWake, now: number): NewEffect {
  return {
    kind: 'wake_chat',
    key: wakeStartKey(REFUSED_SCHEDULE_SOURCE, problemKey(wake)),
    payload: { source: REFUSED_SCHEDULE_SOURCE, ...wake } satisfies z.infer<
      typeof RefusedScheduleWakeSchema
    >,
    delivery: 'repeatable',
    notAfter: now + NOT_AFTER_MS,
  };
}

/**
 * The person's notice about a refused schedule.
 *
 * @param ref - The problem.
 * @param now - The clock, epoch ms.
 */
export function refusedScheduleNotice(ref: RefusalRef, now: number): NewEffect {
  const { scheduleId, runId, problemId } = ref;
  return {
    kind: 'notify_person',
    key: `notify:${REFUSED_SCHEDULE_SOURCE}:${problemKey(ref)}`,
    payload: { notice: 'schedule_refused', scheduleId, runId, problemId } satisfies z.infer<
      typeof RefusedScheduleNoticeSchema
    >,
    delivery: 'repeatable',
    notAfter: now + NOT_AFTER_MS,
  };
}

/** What the delivery needs. */
export interface RefusedScheduleDeps {
  runs: Pick<RunStore, 'findByStartKey' | 'transaction'>;
  effects: Pick<EffectStore, 'get' | 'insert'>;
  port: Pick<SpaceTurnPort, 'start'>;
  /** Absent before startup wired it: the person is told instead. */
  refusedSchedules?: RefusedSchedules;
}

/**
 * Deliver one refused schedule's wake: start the agent's turn, or settle why not.
 *
 * @param deps - The run record, the outbox, the space face and the tasks domain's reads.
 * @param effect - The `wake_chat` effect, leased to this worker.
 * @param ctx - The clock and the in-transaction finish.
 */
export async function deliverRefusedSchedule(
  deps: RefusedScheduleDeps,
  effect: TurnEffect,
  ctx: EffectContext
): Promise<EffectAnswer> {
  const wake = wakeOf(effect);
  if (!wake) return { kind: 'drop', reason: 'unreadable_payload' };
  const made = deps.runs.findByStartKey(effect.key);
  if (made) return { kind: 'done', outcome: { runId: made.id, again: true } };
  const { refusedSchedules } = deps;
  if (!refusedSchedules) return { kind: 'drop', reason: 'no_refused_schedules' };
  const power = await refusedSchedules.power(wake);
  let started: RefusedScheduleTurn | undefined;
  try {
    deps.runs.transaction(() => {
      const look = refusedSchedules.look(wake, power);
      if (look.kind === 'over') {
        ctx.markDone({ dropped: look.reason });
        return;
      }
      if (look.kind === 'person') {
        deps.effects.insert(refusedScheduleNotice(wake, ctx.now()));
        ctx.markDone({ toldPerson: look.reason });
        return;
      }
      const start = look.turn;
      const answer = deps.port.start({
        origin: { kind: 'refused-schedule' },
        sessionId: wake.sessionId,
        content: start.content,
        sourceRef: `${REFUSED_SCHEDULE_SOURCE}:${effect.id}`,
        startKey: effect.key,
        tier: 'owner',
        unattended: true,
        agentId: wake.agentId,
        permissionCeiling: start.permissionCeiling,
        ...(start.outsider ? { carriedMarks: { outsider: true } } : {}),
        ...(start.runtime !== undefined ? { runtime: start.runtime } : {}),
        ...(effect.notAfter !== null ? { notAfter: effect.notAfter } : {}),
      });
      ctx.markDone({ runId: answer.runId });
      started = start;
    });
  } catch (err) {
    // Asking again cannot change a refusal at the door: `drop` tells the person.
    if (err instanceof TurnStartRefusedError) return { kind: 'drop', reason: err.reason };
    throw err;
  }
  if (started) refusedSchedules.started(wake, started);
  return { kind: 'done' };
}

/**
 * A refused schedule's wake that ended with no turn, for good, tells the person.
 * Called inside the transaction that ends it. One settled on purpose is `done`,
 * so it is left alone.
 *
 * @param deps - The run record and the outbox.
 * @param effect - The effect.
 * @param now - The clock, epoch ms.
 */
export function refusedScheduleNotDelivered(
  deps: Pick<RefusedScheduleDeps, 'runs' | 'effects'>,
  effect: TurnEffect,
  now: number
): void {
  if (deps.effects.get(effect.id)?.state === 'done') return;
  if (deps.runs.findByStartKey(effect.key)) return;
  const wake = wakeOf(effect);
  if (wake) deps.effects.insert(refusedScheduleNotice(wake, now));
}

/**
 * The reader of a refused schedule's turn's words, built again from its
 * references; and what tells the person when its run is cancelled before it had
 * a turn (its agent paused or removed while it waited, its deadline passed).
 *
 * @param effects - The outbox.
 * @param refusedSchedules - The tasks domain's reads.
 * @param now - The clock, epoch ms.
 */
export function refusedScheduleWords(
  effects: Pick<EffectStore, 'get' | 'insert'>,
  refusedSchedules: RefusedSchedules | undefined,
  now: () => number
): WordSource {
  const read = (id: string): RefusedScheduleWake | undefined => {
    const effect = effects.get(id);
    return effect ? wakeOf(effect) : undefined;
  };
  return {
    read: (id) => {
      const wake = read(id);
      return wake && refusedSchedules?.words(wake);
    },
    endedWithoutTurn: (id) => {
      const wake = read(id);
      if (wake) effects.insert(refusedScheduleNotice(wake, now()));
    },
  };
}

/** The wake an effect carries, or `undefined` when it is not a refused schedule's. */
function wakeOf(effect: Pick<TurnEffect, 'payload'>): RefusedScheduleWake | undefined {
  const parsed = RefusedScheduleWakeSchema.safeParse(effect.payload);
  if (!parsed.success) return undefined;
  const { source: _source, ...wake } = parsed.data;
  return wake;
}
