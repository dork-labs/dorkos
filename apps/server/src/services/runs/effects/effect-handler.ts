/**
 * What the outbox's worker asks of each kind's handler, and what it gives one
 * (spec `turns-survive-restarts` §6.1, §6.2). Its own module so the worker
 * stays one loop; `worker.ts` re-exports every name here.
 *
 * @module services/runs/effects/effect-handler
 */
import type { EffectKind, TurnEffect } from './effect-store.js';

/** What a handler answers once its work is done or deferred. */
export type EffectAnswer =
  | { kind: 'done'; outcome?: unknown }
  | { kind: 'wait'; retryAt: number; outcome?: unknown }
  | { kind: 'drop'; reason: string }
  /**
   * Keep the lease until a fact ends the effect in its own transaction: a
   * `start_turn`'s `started`, or a room outbox row's end (DOR-5217).
   */
  | { kind: 'await' };

/** Thrown by {@link EffectContext.markDone} when the lease is no longer this worker's. */
export class EffectLeaseLostError extends Error {
  /**
   * Name the effect whose lease was lost.
   *
   * @param effectId - The effect.
   */
  constructor(readonly effectId: string) {
    super(`The lease on effect ${effectId} is no longer held`);
    this.name = 'EffectLeaseLostError';
  }
}

/** What a handler is given beside its effect. */
export interface EffectContext {
  /** The clock, epoch ms. */
  now: () => number;
  /**
   * Mark the effect `done`, and settle its run if this was the run's last open
   * effect. Call it inside the transaction that writes the handler's own row,
   * so the two commit or roll back together (§6.4). Throws
   * {@link EffectLeaseLostError} when another worker has taken the effect, which
   * rolls that transaction back.
   */
  markDone: (outcome?: unknown) => void;
  /**
   * Hand the effect back to `pending`, due at `retryAt`, from a handler that
   * finishes after the worker stopped waiting on it. A no-op once the lease
   * is gone.
   */
  release: (retryAt: number, outcome?: unknown) => void;
}

/** One kind's handler (§6.2). */
export interface EffectHandler {
  /**
   * Do the effect's work.
   *
   * @param effect - The effect, leased to this worker.
   * @param ctx - The clock and the in-transaction finish.
   */
  handle(effect: TurnEffect, ctx: EffectContext): Promise<EffectAnswer> | EffectAnswer;
  /** What a handler still working past {@link EFFECT_HANDLER_TIMEOUT_MS} is taken to answer. */
  onTimeout?: 'await';
  /**
   * The effect passed its `not_after` while pending and is now `expired`.
   * Runs inside that transaction.
   *
   * @param effect - The effect, as expired.
   */
  onExpired?(effect: TurnEffect): void;
  /**
   * The effect reached a terminal state through the worker (done, dropped or
   * unknown). Runs inside that transaction.
   *
   * @param effect - The effect, as it was held.
   */
  onEnded?(effect: TurnEffect): void;
  /**
   * The effect was `once`, and the boot that held it died: it is now `unknown`
   * and never runs again (§6.2, rule 2). Runs inside that transaction, so
   * what it records (a room outbox row's `interrupted`) commits with it.
   *
   * @param effect - The effect, as ended.
   */
  onUnknown?(effect: TurnEffect): void;
  /**
   * This boot holds the effect past its `not_after` (it answered `await`).
   *
   * @param effect - The effect, still leased.
   */
  expireHeld?(effect: TurnEffect): void;
  /**
   * This boot holds the effect between passes (it answered `await`): a chance
   * to hand it back when what it waited on is gone.
   *
   * @param effect - The effect, still leased.
   */
  checkHeld?(effect: TurnEffect): void;
}

/** The handler registry: one per kind that has one. */
export type EffectHandlers = Partial<Record<EffectKind, EffectHandler>>;
