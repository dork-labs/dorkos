/**
 * An agent's pause and resume, sent to the computer it is placed on (spec
 * `space-computer-contract` §5.8, §5.6; step W19): `agent.pause` and
 * `agent.resume` on the control lane, each with an `orderId` minted in order.
 *
 * - **Owed until answered.** Each (computer, agent) keeps one owed request,
 *   the newest: a resume replaces a pause still owed, and the other way round.
 *   It is sent again, byte for byte, when the computer is back, so the
 *   computer applies it once (D11).
 * - **A pause is a stricter change** (§5.6). With no answer in
 *   {@link STRICTER_ACK_MS} while the channel is up, the agent's live runs on
 *   that computer are stopped (G7). With none by the end of the home's view of
 *   the agent's copy there, the computer is marked unhealthy, and its runs
 *   wait `computer_not_ready` until it answers a pause or resume again. A pause
 *   the channel never carried stops nothing: it is sent again on return.
 * - **What the home holds is in memory.** After a restart of the home, each
 *   computer's first status reconciles: every agent placed there whose state
 *   this process has not heard acknowledged is sent its state now, a pause as
 *   a fresh stricter change (Security, W19 condition 7). So a restart fails
 *   closed.
 *
 * @module services/core/hub-relay/remote-face/remote-pauses
 */
import { monotonicFactory } from 'ulidx';
import type { RelayError } from '@dorkos/shared/session-relay';
import {
  encodePauseConfigFrame,
  parseAgentPauseAnswer,
  type AgentPauseRequest,
} from '@dorkos/shared/wire/pause-config';
import { RULES_COPY_MAX_LIFE_MS } from '@dorkos/shared/wire/rules';
import { logger } from '../../../../lib/logger.js';
import { HUB_RELAY_SILENCE_TIMEOUT_MS } from '../computer-connection.js';
import { STRICTER_ACK_MS, type RulesChannel } from '../rules-copy/home-rules.js';

/** The longest the home's view of any copy lasts from now (§5.6). */
const COPY_VIEW_MAX_MS = RULES_COPY_MAX_LIFE_MS + HUB_RELAY_SILENCE_TIMEOUT_MS;

/**
 * Whether an error says the channel was down, so nothing reached the computer.
 * A refusal the computer sends back, whatever its code, is an answer that is
 * not an acknowledgement: the clocks keep running on it.
 */
const notCarried = (error: RelayError) => error.status === 503;

/** What the pauses read and act through. */
export interface RemotePausesDeps {
  /** This home process's id, the one its config notice carries too. */
  readonly homeBootId: string;
  /** The computer's live connection, or `null` while it is away. */
  channel(computerId: string): RulesChannel | null;
  /** The computer the agent is placed on, by channel id; `null` for this Mac or none. */
  computerOf(agentId: string): string | null;
  /** The agents placed on a computer. */
  placedOn(computerId: string): readonly string[];
  /** Whether the space holds the agent paused now; `undefined` when it cannot say. */
  isPaused(agentId: string): boolean | undefined;
  /** When the home's view of the agent's last copy on that computer ends, on the steady clock. */
  copyEnds(computerId: string, agentId: string): number | null;
  /** A pause went unanswered for {@link STRICTER_ACK_MS}: stop the agent's live runs there, recorded. */
  unacknowledged(computerId: string, agentId: string): void;
  /** A pause went unanswered past the copy's end: the computer is unhealthy, recorded. */
  unhealthy(computerId: string, agentId: string): void;
  /** No pause on the computer is overdue: it is healthy again, recorded when it was not. */
  answered(computerId: string): void;
  /** The steady clock; `performance.now` by default. */
  steady?: () => number;
}

const keyOf = (computerId: string, agentId: string) => `${computerId}\u0000${agentId}`;

/** Every pause and resume this home owes its computers. */
export class RemotePauses {
  private readonly nextOrder = monotonicFactory();
  private readonly owed = new Map<string, AgentPauseRequest>();
  private readonly acked = new Map<string, AgentPauseRequest['op']>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>[]>();
  /** When each owed pause marks its computer unhealthy, fixed at its first send: no resend moves it. */
  private readonly markAt = new Map<string, number>();
  /** The agents whose pause passed its deadline unanswered, until one of theirs is answered. */
  private readonly overdue = new Map<string, { computerId: string; agentId: string }>();
  /** The latest send of each owed request, so an older one's failure stops no newer clock. */
  private readonly sends = new Map<string, symbol>();
  /** The boot each computer's acknowledgements came from: its pause set lives in memory. */
  private readonly boots = new Map<string, string>();

  /**
   * Build over the home's connections, placements and pauses.
   *
   * @param deps - What the pauses read and act through.
   */
  constructor(private readonly deps: RemotePausesDeps) {}

  /**
   * The space paused or resumed an agent: tell the computer it is placed on.
   *
   * @param agentId - The agent.
   * @param paused - Whether it is paused now.
   */
  async changed(agentId: string, paused: boolean): Promise<void> {
    const computerId = this.deps.computerOf(agentId);
    if (computerId === null) return;
    // The same change again while it is still owed is a resend: its deadline stands.
    const owed = this.owed.get(keyOf(computerId, agentId));
    const same = owed?.op === (paused ? 'agent.pause' : 'agent.resume');
    await this.send(computerId, same ? owed : this.fresh(agentId, paused));
  }

  /**
   * A status from the computer was applied: send each request still owed
   * there, then each placed agent whose state this process has not heard
   * acknowledged. A new boot of the computer holds no pause, so nothing its
   * earlier boot acknowledged counts.
   *
   * @param computerId - The computer's channel id.
   * @param bootId - The boot the status came from.
   */
  async statusApplied(computerId: string, bootId: string): Promise<void> {
    if (this.boots.get(computerId) !== bootId) {
      this.boots.set(computerId, bootId);
      const prefix = keyOf(computerId, '');
      for (const key of [...this.acked.keys()]) if (key.startsWith(prefix)) this.acked.delete(key);
    }
    if (this.deps.channel(computerId) === null) return;
    this.forgetMoved(computerId);
    const sends: Promise<void>[] = [];
    for (const agentId of this.deps.placedOn(computerId)) {
      const key = keyOf(computerId, agentId);
      const owed = this.owed.get(key);
      if (owed) {
        sends.push(this.send(computerId, owed));
        continue;
      }
      const paused = this.deps.isPaused(agentId);
      // A state the space cannot read is sent neither way: never a resume on a guess.
      if (paused === undefined) continue;
      if (this.acked.get(key) !== (paused ? 'agent.pause' : 'agent.resume')) {
        sends.push(this.send(computerId, this.fresh(agentId, paused)));
      }
    }
    await Promise.all(sends);
  }

  /**
   * Whether every agent placed on the computer has its state now acknowledged
   * there, and nothing is owed: what a home that just started waits for before
   * it counts the computer ready (W19). A state the space cannot read is never
   * settled.
   *
   * @param computerId - The computer's channel id.
   */
  settled(computerId: string): boolean {
    return this.deps.placedOn(computerId).every((agentId) => {
      const key = keyOf(computerId, agentId);
      const paused = this.deps.isPaused(agentId);
      if (paused === undefined || this.owed.has(key)) return false;
      return this.acked.get(key) === (paused ? 'agent.pause' : 'agent.resume');
    });
  }

  /** Whether a pause on the computer passed its deadline and has no answer yet. */
  private owesOverdue(computerId: string): boolean {
    return [...this.overdue.values()].some((one) => one.computerId === computerId);
  }

  /**
   * Forget everything kept for an agent no longer placed on the computer: it
   * owes nothing there, and starts afresh if it comes back. Its overdue pause
   * no longer marks the computer.
   */
  private forgetMoved(computerId: string): void {
    const marked = this.owesOverdue(computerId);
    const prefix = keyOf(computerId, '');
    for (const key of new Set([
      ...this.owed.keys(),
      ...this.acked.keys(),
      ...this.overdue.keys(),
    ])) {
      if (!key.startsWith(prefix)) continue;
      if (this.deps.computerOf(key.slice(prefix.length)) === computerId) continue;
      this.disarm(key);
      for (const kept of [this.owed, this.acked, this.overdue, this.markAt, this.sends]) {
        kept.delete(key);
      }
    }
    if (marked && !this.owesOverdue(computerId)) this.deps.answered(computerId);
  }

  /** A new request, with the next order. */
  private fresh(agentId: string, paused: boolean): AgentPauseRequest {
    return {
      op: paused ? 'agent.pause' : 'agent.resume',
      agentId,
      orderId: this.nextOrder(),
      homeBootId: this.deps.homeBootId,
    };
  }

  /** Send one request and wait for its answer, keeping it owed until then. */
  private async send(computerId: string, request: AgentPauseRequest): Promise<void> {
    const key = keyOf(computerId, request.agentId);
    if (this.owed.get(key) !== request) {
      this.owed.set(key, request);
      this.disarm(key);
      this.markAt.delete(key);
    }
    const channel = this.deps.channel(computerId);
    if (channel === null) return;
    const attempt = Symbol(request.orderId);
    this.sends.set(key, attempt);
    // A resend on a live channel keeps the clocks already running.
    if (request.op === 'agent.pause' && !this.timers.has(key)) this.arm(computerId, request);
    const answer = await channel.sendControl(
      ['agent.pause'],
      (id) => encodePauseConfigFrame(id, request),
      parseAgentPauseAnswer(request)
    );
    if (this.owed.get(key) !== request) return;
    if (answer.ok) {
      this.owed.delete(key);
      this.disarm(key);
      this.markAt.delete(key);
      this.sends.delete(key);
      this.acked.set(key, request.op);
      this.overdue.delete(key);
      // Another agent's unanswered pause keeps the mark.
      if (!this.owesOverdue(computerId)) this.deps.answered(computerId);
      return;
    }
    // Nothing reached the computer: it stops nothing, and is sent again on return.
    if (notCarried(answer.error) && this.sends.get(key) === attempt) this.disarm(key);
    logger.warn('[HubRelay] a computer has not answered a pause or resume', {
      op: request.op,
      code: answer.error.code,
    });
  }

  /** Start a pause's two clocks: the stop after 5 seconds, the unhealthy mark at the copy's end. */
  private arm(computerId: string, request: AgentPauseRequest): void {
    const key = keyOf(computerId, request.agentId);
    const steady = this.deps.steady ?? (() => performance.now());
    const now = steady();
    const end =
      this.markAt.get(key) ??
      this.deps.copyEnds(computerId, request.agentId) ??
      now + COPY_VIEW_MAX_MS;
    this.markAt.set(key, end);
    // An agent moved off the computer since owes it no acknowledgement.
    const still = () =>
      this.owed.get(key) === request && this.deps.computerOf(request.agentId) === computerId;
    const stop = setTimeout(() => {
      if (still()) this.deps.unacknowledged(computerId, request.agentId);
    }, STRICTER_ACK_MS);
    const mark = setTimeout(
      () => {
        if (!still()) return;
        this.overdue.set(key, { computerId, agentId: request.agentId });
        this.deps.unhealthy(computerId, request.agentId);
      },
      Math.max(STRICTER_ACK_MS, end - now)
    );
    stop.unref?.();
    mark.unref?.();
    this.timers.set(key, [stop, mark]);
  }

  /** Stop a request's clocks. */
  private disarm(key: string): void {
    for (const timer of this.timers.get(key) ?? []) clearTimeout(timer);
    this.timers.delete(key);
  }
}
