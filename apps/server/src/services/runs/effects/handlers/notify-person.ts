/**
 * `notify_person` (spec `turns-survive-restarts` §6.2, DOR-5160): the effect
 * that tells the person a turn finished, so the "finished" row survives the
 * process dying between the turn's end and the row being written.
 *
 * **Which turns.** A run whose turn finished, claimed by the record itself at
 * its `turn_end` (`TurnNotices.claim`), minus the turns no person is told
 * about: a schedule's, a beat's and another chat's. A turn with no run tells
 * nobody (step C13).
 *
 * **When it is written** (§4.7). In the transaction that records the run's
 * ending at `turn_end`, when the agent acted, since no pause can put the turn
 * back after that: the row can be in the inbox while background work still
 * drains. When the agent had not acted, at settle, after the hold decision,
 * so a turn a pause put back is never told "finished". A run a later boot
 * retires is never told: nobody saw it finish, and it was not a completion
 * the person waited for.
 *
 * **Exactly once.** The effect's key and the row's dedupe key are both
 * `notify:<runId>:<ending>`, unique (§6.4), and the row and the effect's
 * `done` commit in one transaction, through the notification store's
 * `onStored` witness. A crash before both leaves the effect to run again; a
 * crash after both leaves nothing to run.
 *
 * Only the inbox row is the outbox's business. Outside delivery (push, chat
 * apps) stays in the escalation service's own ledger (§6.2); `turn.completed`
 * never leaves the app.
 *
 * @module services/runs/effects/handlers/notify-person
 */
import { z } from 'zod';
import type { SessionStaysOn } from '@dorkos/shared/schemas';
import { notify } from '../../../notifications/notification-service.js';
import type { NotificationStoredWitness } from '../../../notifications/notification-store.js';
import { sessionLabelFor } from '../../../notifications/notification-copy.js';
import type { TurnRun } from '../../run-store.js';
import type { NewEffect } from '../effect-store.js';
import type { EffectAnswer, EffectContext, EffectHandler } from '../worker.js';
import { WorkNotStartedPayloadSchema } from '../work-not-started.js';
import { RestartNoticePayloadSchema } from '../restart-notices.js';
import {
  ApprovalLeftBehindPayloadSchema,
  ChatLeftBehindPayloadSchema,
  LostWorkGivenUpPayloadSchema,
  WakeNotDeliveredPayloadSchema,
  WatchLeftBehindPayloadSchema,
} from '../wake-not-delivered.js';
import { RefusedScheduleNoticeSchema, type RefusedSchedules } from '../refused-schedule.js';

/** How long a "finished" notice may still be told (§6.2). */
export const NOTIFY_PERSON_NOT_AFTER_MS = 24 * 60 * 60 * 1000;

/** The notice's payload: references and times only (§6.1). */
const TurnFinishedPayloadSchema = z.strictObject({
  notice: z.literal('turn_finished'),
  runId: z.string().min(1),
  sessionId: z.string().min(1),
  /** The run's ending when the notice was written. */
  ending: z.string().min(1),
  /** When the turn finished: its `turn_end`, or its settle. */
  at: z.string().min(1),
  /** What to call the chat, DorkOS copy, not a path: on a notice an older build saved. */
  sessionLabel: z.string().min(1).optional(),
  agentId: z.string().min(1).optional(),
});

/**
 * The "finished" notice for a run's turn: the run's own agent, and the chat's
 * name read when it is told (`placeOf`).
 *
 * @param run - The run.
 * @param ending - Its ending as recorded now.
 * @param now - The clock, epoch ms: when the turn finished.
 */
export function turnFinishedNotice(run: TurnRun, ending: string, now: number): NewEffect {
  const agentId = run.agentId ?? undefined;
  return {
    kind: 'notify_person',
    key: `notify:${run.id}:${ending}`,
    runId: run.id,
    sessionId: run.sessionId,
    payload: {
      notice: 'turn_finished',
      runId: run.id,
      sessionId: run.sessionId,
      ending,
      at: new Date(now).toISOString(),
      ...(agentId ? { agentId } : {}),
    } satisfies z.infer<typeof TurnFinishedPayloadSchema>,
    delivery: 'repeatable',
    notAfter: now + NOTIFY_PERSON_NOT_AFTER_MS,
  };
}

/** Where a chat runs, as far as this boot can tell, for the row's label and agent. */
interface ChatPlace {
  /** The folder its runtime runs it in. */
  cwd?: string;
  /** The agent whose home that folder is. */
  agentId?: string;
}

/** What the handler needs from the rest of the server. */
export interface NotifyPersonDeps {
  /**
   * Where a chat runs. Handed in at startup rather than imported: the lookups
   * behind it reach the dispatcher, which reaches this domain (§3.4). Absent,
   * the row says "A chat finished".
   */
  placeOf?: (sessionId: string) => ChatPlace;
  /** A mini app's manifest name, by its id. Absent, the row names the app by its id. */
  appNameOf?: (extensionId: string) => string | undefined;
  /** Where a chat stays after its agent left (W18); `undefined` when it can take a turn. */
  staysOn?: (sessionId: string) => SessionStaysOn | undefined;
  /** Writes the notice about a schedule that keeps being refused a tool (DOR-4545). */
  refusedSchedules?: Pick<RefusedSchedules, 'tellPerson'>;
}

/**
 * Write one declared notice and mark the effect done in the transaction that
 * stores its row (§6.4). A row already stored under its key is told already.
 */
async function tell(
  ctx: EffectContext,
  write: (onStored: NotificationStoredWitness) => Promise<{ deduped?: boolean }>
): Promise<EffectAnswer> {
  let told = false;
  const result = await write((_tx, notificationId) => {
    ctx.markDone({ notificationId });
    told = true;
  });
  if (told) return { kind: 'done' };
  if (result.deduped) return { kind: 'done', outcome: { alreadyTold: true } };
  throw new Error('The notification was not stored');
}

/**
 * The handler: write the person's "finished" row and mark the effect done in
 * the same transaction.
 *
 * @param deps - Where a chat runs.
 */
export function notifyPersonHandler(deps: NotifyPersonDeps = {}): EffectHandler {
  return {
    async handle(effect, ctx) {
      const notStarted = WorkNotStartedPayloadSchema.safeParse(effect.payload);
      if (notStarted.success) {
        const { notice: _notice, ...payload } = notStarted.data;
        return tell(ctx, (onStored) => notify('extension.work_not_started', payload, { onStored }));
      }
      const restarted = RestartNoticePayloadSchema.safeParse(effect.payload);
      if (restarted.success) {
        const { notice: _notice, ...payload } = restarted.data;
        return tell(ctx, (onStored) => notify('turn.restarted', payload, { onStored }));
      }
      const wakeExpired = WakeNotDeliveredPayloadSchema.safeParse(effect.payload);
      if (wakeExpired.success) {
        const { fireId, sessionId, extensionId } = wakeExpired.data;
        const payload = {
          fireId,
          sessionId,
          sessionLabel: sessionLabelFor(deps.placeOf?.(sessionId).cwd),
          extensionId,
          name: deps.appNameOf?.(extensionId) ?? extensionId,
        };
        return tell(ctx, (onStored) => notify('wake.expired', payload, { onStored }));
      }
      const leftBehind = WatchLeftBehindPayloadSchema.safeParse(effect.payload);
      if (leftBehind.success) {
        const { notice: _notice, ...watch } = leftBehind.data;
        const payload = {
          ...watch,
          sessionLabel: sessionLabelFor(deps.placeOf?.(watch.sessionId).cwd),
          name: deps.appNameOf?.(watch.extensionId) ?? watch.extensionId,
          staysOn: deps.staysOn?.(watch.sessionId) ?? {},
        };
        return tell(ctx, (onStored) => notify('wake.expired', payload, { onStored }));
      }
      const chatStays = ChatLeftBehindPayloadSchema.safeParse(effect.payload);
      if (chatStays.success) {
        const { notice: _notice, ...chat } = chatStays.data;
        const payload = {
          ...chat,
          sessionLabel: sessionLabelFor(deps.placeOf?.(chat.sessionId).cwd),
          staysOn: deps.staysOn?.(chat.sessionId) ?? {},
        };
        return tell(ctx, (onStored) => notify('wake.expired', payload, { onStored }));
      }
      const givenUp = LostWorkGivenUpPayloadSchema.safeParse(effect.payload);
      if (givenUp.success) {
        const { notice: _notice, ...lost } = givenUp.data;
        const sessionLabel = sessionLabelFor(deps.placeOf?.(lost.sessionId).cwd);
        const payload = { ...lost, sessionLabel };
        return tell(ctx, (onStored) => notify('wake.expired', payload, { onStored }));
      }
      const untold = ApprovalLeftBehindPayloadSchema.safeParse(effect.payload);
      if (untold.success) {
        const { notice: _notice, ...answer } = untold.data;
        const sessionLabel = sessionLabelFor(deps.placeOf?.(answer.sessionId).cwd);
        const payload = { ...answer, sessionLabel };
        return tell(ctx, (onStored) => notify('wake.expired', payload, { onStored }));
      }
      const refused = RefusedScheduleNoticeSchema.safeParse(effect.payload);
      if (refused.success) {
        const { refusedSchedules } = deps;
        if (!refusedSchedules) throw new Error('Schedules are not wired yet.');
        const { notice: _notice, ...ref } = refused.data;
        let gone = false;
        const answer = await tell(ctx, async (onStored) => {
          const told = await refusedSchedules.tellPerson(ref, onStored);
          gone = told === 'gone';
          return told === 'gone' ? { deduped: true } : told;
        });
        return gone ? { kind: 'drop', reason: 'schedule_gone' } : answer;
      }
      const parsed = TurnFinishedPayloadSchema.safeParse(effect.payload);
      if (!parsed.success) return { kind: 'drop', reason: 'unreadable_payload' };
      const notice = parsed.data;
      // What an older notice named, else what this boot can still find.
      const place =
        notice.sessionLabel !== undefined && notice.agentId !== undefined
          ? {}
          : (deps.placeOf?.(notice.sessionId) ?? {});
      const agentId = notice.agentId ?? place.agentId;
      let stored: string | undefined;
      const result = await notify(
        'turn.completed',
        {
          sessionId: notice.sessionId,
          sessionLabel: notice.sessionLabel ?? sessionLabelFor(place.cwd),
          completedAt: notice.at,
          runId: notice.runId,
          runEnding: notice.ending,
          ...(agentId ? { agentId } : {}),
        },
        {
          onStored: (_tx, notificationId) => {
            ctx.markDone({ notificationId });
            stored = notificationId;
          },
        }
      );
      if (stored !== undefined) return { kind: 'done' };
      // A row under this key without this effect done: impossible while both
      // share `dork.db`, and the "safe to repeat by key" case once they do not (§6.4).
      if (result.deduped) return { kind: 'done', outcome: { alreadyTold: true } };
      throw new Error('The notification was not stored');
    },
  };
}
