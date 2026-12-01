/**
 * `post_room_outcome` (spec `turns-survive-restarts` §6.2, §3.10; T10b-2): a
 * room trigger's chain owes the room one after-turn line, and this effect
 * keeps that owed across a restart.
 *
 * - **Owed in the write that ends the chain.** A trigger's run that ends with
 *   any ending but a cut (`process_died`, `shutdown`) owes it in its `ended`
 *   move; a cut one owes it in recovery's decision when it is not carried on,
 *   with what the record says cut it. One per chain, keyed
 *   `room-outcome:<chainId>`.
 * - **The frame writes it while it lives.** The rooms domain's frame decides
 *   the line as soon as the turn is over, writes it under the chain's key, and
 *   ends this effect, with the chain's saved answers, in one write
 *   ({@link RoomOutcomes.settle}). The handler never writes while a frame here
 *   holds the run: its owner answers `later`.
 * - **The handler writes it otherwise**, from saved facts only: after a
 *   restart (K7), or once the frame is gone. A line already written under the
 *   key is the last guard: a second write under it writes nothing.
 *
 * The rooms domain registers as the owner through the space face
 * (`RoomLine.registerOutcome`), so this domain imports nothing of rooms.
 *
 * @module services/runs/effects/handlers/room-outcome
 */
import { z } from 'zod';
import { RUNS } from '../../../../config/constants.js';
import { ROOM_TRIGGER_SOURCE } from '../../room-hold.js';
import type { RestartDecision, RunStore, TurnRun } from '../../run-store.js';
import { isUndecided } from '../../run-types.js';
import type { EffectStore } from '../effect-store.js';
import type { EffectHandler } from '../worker.js';
import { EFFECT_TICK_MS } from '../worker.js';

/** What cut a chain that was not carried on, as its record says. */
export type RoomOutcomeCut = 'restart' | 'stopped';

/** The effect's payload: which chain, its last run, and a cut when there was one. */
const RoomOutcomePayloadSchema = z.strictObject({
  chainId: z.string().min(1),
  runId: z.string().min(1),
  cut: z.enum(['restart', 'stopped']).optional(),
});

/** The effect's payload. */
export type RoomOutcomePayload = z.infer<typeof RoomOutcomePayloadSchema>;

/** The rooms domain, as the owner of a chain's line. */
export interface RoomOutcomeOwner {
  /**
   * Write a chain's line from saved facts, or answer `later` while this
   * process still has the turn's frame open (it writes the line itself).
   *
   * @param payload - The chain.
   */
  post(payload: RoomOutcomePayload): 'posted' | 'later';
  /**
   * Forget a chain's saved answers, inside the write that ends its effect.
   *
   * @param chainId - The chain.
   */
  forget(chainId: string): void;
  /** Every chain with saved answers, for the sweep at registration. */
  chains(): string[];
}

/** The statuses of a run that has not ended. */
const LIVE = new Set<TurnRun['status']>(['queued', 'starting', 'started', 'running']);

/** The key a chain's line, and its effect, are kept under. */
function keyOf(chainId: string): string {
  return `room-outcome:${chainId}`;
}

/** A chain's after-turn line, owed and settled. */
export class RoomOutcomes {
  private owner: RoomOutcomeOwner | undefined;

  constructor(private readonly deps: { runs: RunStore; effects: EffectStore; now: () => number }) {}

  /**
   * Register the rooms domain as the owner of these lines.
   *
   * @param owner - What writes a line and forgets a chain's answers.
   * @returns Unregister.
   */
  register(owner: RoomOutcomeOwner): () => void {
    this.owner = owner;
    this.sweep(owner);
    return () => {
      if (this.owner === owner) this.owner = undefined;
    };
  }

  /**
   * A room trigger's chain ended: its line is owed. Inside the write that ends
   * it; a second call for the chain saves nothing.
   *
   * @param run - The chain's last run.
   * @param cut - What cut it, for a chain that was cut and not carried on.
   */
  owe(run: TurnRun, cut?: RoomOutcomeCut): void {
    if (!run.sourceRef?.startsWith(`${ROOM_TRIGGER_SOURCE}:`)) return;
    const payload: RoomOutcomePayload = {
      chainId: run.chainId,
      runId: run.id,
      ...(cut !== undefined ? { cut } : {}),
    };
    this.deps.effects.insert({
      kind: 'post_room_outcome',
      key: keyOf(run.chainId),
      runId: run.id,
      sessionId: run.sessionId,
      payload,
      delivery: 'repeatable',
      notAfter: this.deps.now() + RUNS.ROOM_OUTCOME_TTL_MS,
    });
  }

  /**
   * Recovery decided a cut run: a chain not carried on owes its line now, saying
   * what cut it from the record. A run this very boot owned was retired because
   * a write failed, not by a restart (§4.7), so its line must not say restarted.
   *
   * @param run - The run, as decided.
   * @param decision - What follows it.
   * @param epoch - This boot's epoch.
   */
  decided(run: TurnRun, decision: RestartDecision, epoch: string): void {
    if (decision === 'continued') return;
    this.owe(run, run.ownerEpoch === epoch ? 'stopped' : 'restart');
  }

  /**
   * The frame wrote a chain's line, or decided it has none: end its effect and
   * forget its answers, in one write. Nothing when no effect is open for it.
   *
   * @param chainId - The chain.
   * @param forget - Forget the chain's saved answers (the rooms store's write).
   */
  settle(chainId: string, forget: () => void): void {
    const { runs, effects } = this.deps;
    runs.transaction(() => {
      const effect = effects.byKey(keyOf(chainId));
      if (effect?.state !== 'pending' && effect?.state !== 'leased') return;
      // Done first, forgotten after: the order that holds when the stores part.
      effects.settleKey(keyOf(chainId), 'done');
      forget();
    });
  }

  /**
   * Forget the saved answers of every chain whose line nothing will write any
   * more: its effect has ended (done, expired, dropped), or it has none and no
   * run of the chain is live or undecided (a room since removed, a chain whose
   * line was never owed). A chain is judged by every run in it, so a first run
   * that a continuation carries on keeps its answers. Run once when the rooms
   * domain registers, at boot.
   *
   * @param owner - The rooms domain.
   */
  private sweep(owner: RoomOutcomeOwner): void {
    const { runs, effects } = this.deps;
    for (const chainId of owner.chains()) {
      const effect = effects.byKey(keyOf(chainId));
      const open = effect?.state === 'pending' || effect?.state === 'leased';
      const live = runs
        .runsInChain(chainId)
        .some((run) => LIVE.has(run.status) || isUndecided(run));
      if (open || (!effect && live)) continue;
      owner.forget(chainId);
    }
  }

  /** The `post_room_outcome` handler. */
  handler(): EffectHandler {
    return {
      handle: (effect, ctx) => {
        const parsed = RoomOutcomePayloadSchema.safeParse(effect.payload);
        if (!parsed.success) return { kind: 'drop', reason: 'no_chain' };
        // Read first: a frame that settled it since the lease left nothing to write.
        if (this.deps.effects.get(effect.id)?.state !== 'leased') return { kind: 'done' };
        const owner = this.owner;
        if (!owner || owner.post(parsed.data) === 'later') {
          return { kind: 'wait', retryAt: ctx.now() + EFFECT_TICK_MS };
        }
        this.deps.runs.transaction(() => {
          ctx.markDone();
          owner.forget(parsed.data.chainId);
        });
        return { kind: 'done' };
      },
      // Past its day the line is still written once, from saved facts, and wakes nothing
      // (a computer off for longer than a day must not leave the room silent); then its
      // answers go. A frame still open here writes its own and keeps them.
      onExpired: (effect) => {
        const parsed = RoomOutcomePayloadSchema.safeParse(effect.payload);
        const owner = this.owner;
        if (!parsed.success || !owner || owner.post(parsed.data) === 'later') return;
        owner.forget(parsed.data.chainId);
      },
    };
  }
}
