/**
 * `continue_after_restart` (spec `turns-survive-restarts` §6.2, §7.3 step 8):
 * the effect recovery saves for a turn a restart cut in the middle, when its
 * runtime declares `continuesInterruptedTurn`. Its handler makes the
 * continuation: a new run in the same chat (`attempt` + 1, `attempt_reason:
 * 'restart'`, the same chain, `opened_by: 'recovery'`, the dead run's origin
 * and asker) with its `start_turn`, in one transaction. Safe to repeat by key: the run's
 * `start_key` is `continue:<deadRunId>` and `continues_run_id` is unique.
 *
 * **The words** are fixed DorkOS copy, never the dead turn's content (§7.4),
 * read through the `restart` word source: they name the background work that
 * died with the turn, kept on the dead run (`lost_background_json`). They
 * stay at their source, never in a composer, so no person sees them as a
 * queued message.
 *
 * The continuation goes before every waiting run of its chat: the launch gate
 * holds every other launch until it has started (§7.5).
 *
 * @module services/runs/recovery/continue-after-restart
 */
import { z } from 'zod';
import { bothHold, type CarryOnBound } from '@dorkos/shared/merged-holds';
import { personTyped } from '@dorkos/shared/turn-port';
import { RUNS } from '../../../config/constants.js';
import type { EffectStore, NewEffect } from '../effects/effect-store.js';
import type { EffectHandler } from '../effects/worker.js';
import { StartPayloadSchema, type StartPayload } from '../effects/start-payload.js';
import type { RunStore, TurnRun, LostBackgroundWork } from '../run-store.js';
import type { WordSource } from '../turn-port.js';

/** The source kind a continuation's words are read under: `restart:<deadRunId>`. */
export const RESTART_SOURCE = 'restart';

/**
 * What the continuing agent is told (§7.4). Agent-facing, and shown in the
 * chat as the message that started the turn.
 *
 * @param lost - The background work that died with the turn.
 */
export function continuationWords(lost: readonly LostBackgroundWork[]): string {
  const list = lost.length === 0 ? 'none' : lost.map((work) => work.label).join(', ');
  return (
    'DorkOS restarted while you were working, so that turn was stopped. Check what you ' +
    `were doing and carry on. Background work that stopped: ${list}.`
  );
}

/**
 * The `restart` word source: a continuation's words, built from the run it
 * continues, so a restart before its turn starts loses nothing.
 *
 * @param runs - The run store.
 */
export function restartWordSource(runs: RunStore): WordSource {
  return {
    read: (deadRunId) => {
      const dead = runs.get(deadRunId);
      return dead ? continuationWords(dead.lostBackground) : undefined;
    },
  };
}

/** The effect's payload: which run it continues. */
const ContinuePayloadSchema = z.strictObject({ deadRunId: z.string().min(1) });

/**
 * The effect that continues a dead run, saved in the transaction that decides it.
 *
 * @param dead - The run a restart cut.
 * @param now - The clock, epoch ms.
 */
export function continueAfterRestartEffect(dead: TurnRun, now: number): NewEffect {
  return {
    kind: 'continue_after_restart',
    key: `continue:${dead.id}`,
    runId: dead.id,
    sessionId: dead.sessionId,
    payload: { deadRunId: dead.id } satisfies z.infer<typeof ContinuePayloadSchema>,
    delivery: 'repeatable',
    notAfter: now + RUNS.RESTART_FOLLOW_UP_MS,
  };
}

/** The start fields a continuation's bound may set. */
export type ContinuationBound = Pick<
  StartPayload,
  'permissionCeiling' | 'continuationHold' | 'carriedMarks' | 'continues'
>;

/**
 * A chat's bound as a turn continued after a restart starts with it: a continuation's hold always
 * carries the mark here, even when a turn of this process has already written the chat's hold.
 *
 * @param bound - The chat's bound (`ceilingForCarryOn`).
 * @internal Exported for testing.
 */
export function boundAfterRestart(bound: ContinuationBound): ContinuationBound {
  return bound.continuationHold === true ? { ...bound, carriedMarks: { outsider: true } } : bound;
}

/**
 * The start a source built again for a turn a restart cut (a room's, from its posts), under the
 * bound its continuation was saved with too: never looser than either. Any other build is left as
 * it is.
 *
 * @param saved - The run's saved start.
 * @param built - What its source built now.
 */
export function continuedBuild(saved: StartPayload, built: StartPayload): StartPayload {
  if (saved.continues !== true) return built;
  return { ...built, ...bothHold(boundOf(saved), boundOf(built)), continues: true };
}

/** A start's bound alone. */
function boundOf(start: StartPayload): CarryOnBound {
  return {
    ...(start.permissionCeiling !== undefined
      ? { permissionCeiling: start.permissionCeiling }
      : {}),
    ...(start.continuationHold ? { continuationHold: true } : {}),
    ...(start.carriedMarks?.outsider ? { carriedMarks: { outsider: true } } : {}),
  };
}

/** What the handler needs. */
export interface ContinueAfterRestartDeps {
  runs: RunStore;
  effects: EffectStore;
  /**
   * The bound a turn that picks a chat up on its own carries (`ceilingForCarryOn`):
   * what the chat's latest turn ran under when it was held (DOR-3037), and a
   * teammate's limit when one's room turn started its chain; else none.
   */
  ceilingOf?: (sessionId: string) => ContinuationBound;
  /** The folder a chat runs in, as this computer knows it: where the continuation runs. */
  cwdOf?: (sessionId: string) => string | undefined;
  /**
   * The dead run's source's own `source_ref` for its continuation (a room
   * trigger's, so the room builds it, T10b-2); absent, `restart:<deadRunId>`.
   */
  continuationRef?: (dead: TurnRun) => string | undefined;
  /**
   * After the continuation is made: move the dead run's place (a room's slot)
   * to it in one step, so nothing is freed between them (T10b-2).
   */
  handOn?: (deadRunId: string, continuationRunId: string) => void;
}

/**
 * The turn options a continuation carries: the dead run's own start, as its
 * caller saved them, so a continuation never has more trust than the turn it
 * continues (its tier, ceiling, outsider mark and unattended flag). A start
 * that was never saved (a caller not yet on the port) gives the outsider mark
 * to any turn the person did not type. Where its words wait and what prepares
 * them are the continuation's own, and a new direct chat's birth record is the
 * first attempt's alone (the chat exists by then): none of these is carried,
 * nor the words a composer kept there (`StartPayloadSchema` strips them, §3.7).
 *
 * @param dead - The run it continues.
 * @param effects - The outbox, where the dead run's start was saved.
 * @internal Exported for testing.
 */
export function carriedStartOf(dead: TurnRun, effects: EffectStore): StartPayload {
  const saved = effects.byKey(`start:${dead.id}:${dead.attempt}`);
  const parsed = saved ? StartPayloadSchema.safeParse(saved.payload) : undefined;
  if (parsed?.success) {
    // A new direct chat's birth record and the chat box's launch details are
    // the first attempt's alone: the computer face refuses each on any later
    // attempt, and a continuation's words are DorkOS's own (§3.8).
    const {
      prepare: _prepare,
      seedContext: _seedContext,
      newDirectChat: _newDirectChat,
      chatBox: _chatBox,
      ...carried
    } = parsed.data;
    return carried;
  }
  if (dead.origin !== null && personTyped(dead.origin)) return { tier: 'owner' };
  return { tier: 'owner', carriedMarks: { outsider: true } };
}

/**
 * The handler: make the continuation and its `start_turn`, and mark the
 * effect done, in one transaction.
 *
 * @param deps - The stores, and the bound a continuation carries.
 */
export function continueAfterRestartHandler(deps: ContinueAfterRestartDeps): EffectHandler {
  const { runs, effects } = deps;
  return {
    handle(effect, ctx) {
      const parsed = ContinuePayloadSchema.safeParse(effect.payload);
      const dead = parsed.success ? runs.get(parsed.data.deadRunId) : undefined;
      if (!dead) return { kind: 'drop', reason: 'run_gone' };
      const startKey = `continue:${dead.id}`;
      const bound = boundAfterRestart(deps.ceilingOf?.(dead.sessionId) ?? {});
      const cwd = deps.cwdOf?.(dead.sessionId);
      const sourceRef = deps.continuationRef?.(dead) ?? `${RESTART_SOURCE}:${dead.id}`;
      const continuationId = runs.transaction(() => {
        const made = runs.findByStartKey(startKey);
        if (made) {
          ctx.markDone({ continuationRunId: made.id, alreadyMade: true });
          return made.id;
        }
        const run = runs.create({
          chatKey: dead.sessionId,
          status: 'queued',
          openedBy: 'recovery',
          origin: dead.origin,
          startKey,
          continues: dead,
          sourceRef,
          notAfter: ctx.now() + RUNS.RESTART_FOLLOW_UP_MS,
          ...(dead.agentId !== null ? { agentId: dead.agentId } : {}),
          // Who asked stays who asked: a chat message runs as the chat that sent it.
          ...(dead.askedByRef !== null ? { askedByRef: dead.askedByRef } : {}),
        });
        const carried = carriedStartOf(dead, effects);
        const payload: StartPayload = {
          ...carried,
          ...(carried.cwd === undefined && cwd !== undefined ? { cwd } : {}),
          // The dead run's own ceiling stands, with the chat's mark; the chat's bound is joined to
          // it as the turn starts (`continues`).
          ...(carried.permissionCeiling === undefined ? bound : {}),
          ...(bound.carriedMarks ? { carriedMarks: bound.carriedMarks } : {}),
          continues: true,
          ...(dead.runtime !== null ? { runtime: dead.runtime } : {}),
        };
        effects.insert({
          kind: 'start_turn',
          key: `start:${run.id}:${run.attempt}`,
          runId: run.id,
          // No chat to order behind: a continuation goes before every waiting
          // start of its chat (§5, item 5), which the gate holds for it.
          payload,
          delivery: 'repeatable',
          notAfter: run.notAfter,
        });
        ctx.markDone({ continuationRunId: run.id });
        return run.id;
      });
      // After the commit: a rollback hands nothing on.
      deps.handOn?.(dead.id, continuationId);
      return { kind: 'done' };
    },
  };
}
