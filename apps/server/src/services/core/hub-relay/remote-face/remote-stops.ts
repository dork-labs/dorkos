/**
 * The per-run stop on a remote computer face (spec `space-computer-contract`
 * §5.2 "The per-run stop", §6.1; step W16): `turn.stop { runId,
 * backgroundWorkId? }`, which stops one run, or one registered item of it,
 * and never touches a queue.
 *
 * - **Sent:** the computer's receipt is the answer.
 * - **The computer is away** (D13): the receipt is `unconfirmed` at once.
 *   The home forgets its view of the run's copy, so no status answer renews
 *   it, and sends `rules.drop` for it the moment the computer is back, then
 *   `turn.stop`: a dropped copy only refuses the turn's next call, so the
 *   agent could go on writing (W18). The stop request already written on the
 *   run means recovery continues nothing.
 * - **The computer could not confirm it** (O9): its receipt says so, and the
 *   run is treated as D13's: no copy of it is renewed, and `rules.drop`, then
 *   `turn.stop` once more, go with the computer's next status.
 * - **Sent, but no answer** (a drop, D7): the receipt is `unconfirmed`, and
 *   `turn.stop` is sent again when the computer is back. The receipt that
 *   answers the resend is not recorded: one receipt per stop.
 *
 * - **Already on its way:** a second stop of the same run joins the first and
 *   shares its receipt, so the computer is asked once (W17).
 *
 * - **After the home restarts** none of this is known: {@link RemoteStops.tried}
 *   says so, and the next status that holds the run asks again (`late-stops.ts`, W18).
 *
 * A stop of one background item while away is `unconfirmed` and is not sent
 * again: the run's own copy and turn are left alone, but no copy signed from
 * then on names that item (`HomeRules.itemStopped`, W17).
 *
 * @module services/core/hub-relay/remote-face/remote-stops
 */
import type { InterruptReceipt } from '@dorkos/shared/schemas';
import {
  encodeTurnControlFrame,
  parseTurnControlAnswer,
  type TurnStopRequest,
} from '@dorkos/shared/wire/turns';
import type { ComputerStatusRuns } from '@dorkos/shared/wire/status';
import { logger } from '../../../../lib/logger.js';
import type { HomeRules, RulesChannel } from '../rules-copy/home-rules.js';

/** What a stop still owes the computer once it is back; a `drop` is followed by the stop. */
type Owed = 'drop' | 'stop';

/** The receipt for a stop the computer did not confirm. */
const UNCONFIRMED: InterruptReceipt = { outcome: 'unconfirmed', runtime: 'unknown' };

/** The home's rules copies, as a stop reaches them. */
export type StopRules = Pick<HomeRules, 'dropRules' | 'views' | 'itemStopped'>;

/** The stops one remote face sends, and what it owes its computer for those it could not. */
export class RemoteStops {
  private readonly owed = new Map<string, Owed>();
  /** Each whole-run stop on its way, so a second one joins it. */
  private readonly sending = new Map<string, Promise<InterruptReceipt>>();
  /** Each run this process was asked to stop whole: what its stop owes is known here. */
  private readonly asked = new Set<string>();

  /**
   * Hold no owed stops yet.
   *
   * @param rules - The home's rules copies.
   */
  constructor(private readonly rules: StopRules) {}

  /**
   * Stop one run, or one item of it.
   *
   * @param channel - The computer's live connection, or `null` while it is away.
   * @param runId - The run.
   * @param backgroundWorkId - One item the run registered, for a task stop.
   * @returns The computer's receipt, or `unconfirmed`.
   */
  async stop(
    channel: RulesChannel | null,
    runId: string,
    backgroundWorkId?: string
  ): Promise<InterruptReceipt> {
    if (backgroundWorkId === undefined) this.asked.add(runId);
    if (channel === null) {
      if (backgroundWorkId === undefined) this.takeRulesAway(runId);
      else await this.rules.itemStopped(null, runId, backgroundWorkId);
      return UNCONFIRMED;
    }
    if (backgroundWorkId !== undefined) return this.send(channel, runId, backgroundWorkId);
    const underWay = this.sending.get(runId);
    if (underWay) return underWay;
    const sent = this.send(channel, runId).finally(() => this.sending.delete(runId));
    this.sending.set(runId, sent);
    return sent;
  }

  /** Send one stop, and keep what an unanswered whole-run stop still owes. */
  private async send(
    channel: RulesChannel,
    runId: string,
    backgroundWorkId?: string
  ): Promise<InterruptReceipt> {
    const whole = backgroundWorkId === undefined;
    // One item stopped: no copy of its run names it from now, before the stop goes (W17).
    if (!whole) await this.rules.itemStopped(channel, runId, backgroundWorkId);
    const request: TurnStopRequest = {
      op: 'turn.stop',
      runId,
      ...(whole ? {} : { backgroundWorkId }),
    };
    const answer = await channel.sendControl(
      ['turn.stop'],
      (id) => encodeTurnControlFrame(id, request),
      parseTurnControlAnswer(request)
    );
    if (answer.ok) {
      const receipt = answer.body as InterruptReceipt;
      if (whole && receipt.outcome === 'unconfirmed') this.takeRulesAway(runId);
      return receipt;
    }
    // Sent, or about to be, with no answer: send it again once the computer is back.
    if (whole && answer.error.code !== 'needs_update') this.owe(runId, 'stop');
    return UNCONFIRMED;
  }

  /**
   * Whether a stop of this run still owes its computer something.
   *
   * @param runId - The run.
   */
  owes(runId: string): boolean {
    return this.owed.has(runId);
  }

  /**
   * Whether this process was asked to stop the whole run, so its stop was
   * sent, is on its way or is owed. False after the home restarted.
   *
   * @param runId - The run.
   */
  tried(runId: string): boolean {
    return this.asked.has(runId);
  }

  /**
   * The computer is back (a status was applied): send what each stop owes,
   * for a run it still holds. A run it neither holds nor owes a fact about
   * needs nothing more; one it only owes about keeps its stop until it is held
   * again or over.
   *
   * @param channel - The computer's live connection.
   * @param status - The runs its status says it holds, and owes facts about.
   */
  async back(
    channel: RulesChannel,
    status: Pick<ComputerStatusRuns, 'held' | 'owed' | 'owedMore'>
  ): Promise<void> {
    const held = new Set(status.held.map((run) => run.runId));
    for (const [runId, owed] of [...this.owed]) {
      if (!held.has(runId)) {
        if (!status.owedMore && !status.owed.includes(runId)) this.owed.delete(runId);
        continue;
      }
      this.owed.delete(runId);
      let left = owed;
      const dropped = owed === 'drop';
      try {
        if (left === 'drop' && (await this.rules.dropRules(channel, runId)).ok) left = 'stop';
        if (left === 'drop' || !(await this.resend(channel, runId, dropped))) this.owe(runId, left);
      } catch (error) {
        this.owe(runId, left);
        logger.warn('[HubRelay] A stop owed to a computer could not be sent', {
          error: (error as Error).name,
        });
      }
    }
  }

  /**
   * The run ended, went back in line or was decided: it is owed nothing.
   *
   * @param runId - The run.
   */
  forget(runId: string): void {
    this.owed.delete(runId);
    this.asked.delete(runId);
  }

  /** Keep what a send still owes, unless the run was let go while it was on its way. */
  private owe(runId: string, owed: Owed): void {
    if (this.asked.has(runId)) this.owed.set(runId, owed);
  }

  /** No renewal for the run from now: its copy ends with its life, or with the drop owed. */
  private takeRulesAway(runId: string): void {
    this.rules.views.drop(runId);
    this.owed.set(runId, 'drop');
  }

  /**
   * Send a stop again; its receipt is not recorded (one receipt per stop). With
   * its copy already `dropped`, one the computer still can't confirm owes nothing more.
   */
  private async resend(channel: RulesChannel, runId: string, dropped: boolean): Promise<boolean> {
    const request: TurnStopRequest = { op: 'turn.stop', runId };
    const answer = await channel.sendControl(
      ['turn.stop'],
      (id) => encodeTurnControlFrame(id, request),
      parseTurnControlAnswer(request)
    );
    if (!dropped && answer.ok && (answer.body as InterruptReceipt).outcome === 'unconfirmed')
      this.takeRulesAway(runId);
    // A computer that does not serve the stop is never owed one.
    return answer.ok || answer.error.code === 'needs_update';
  }
}
