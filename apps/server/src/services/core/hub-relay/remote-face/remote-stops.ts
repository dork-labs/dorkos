/**
 * The per-run stop on a remote computer face (spec `space-computer-contract`
 * §5.2 "The per-run stop", §6.1; step W16): `turn.stop { runId,
 * backgroundWorkId? }`, which stops one run, or one registered item of it,
 * and never touches a queue.
 *
 * - **Sent:** the computer's receipt is the answer.
 * - **The computer is away** (D13): the receipt is `unconfirmed` at once.
 *   The home forgets its view of the run's copy, so no status answer renews
 *   it, and sends `rules.drop` for it the moment the computer is back. The
 *   run ends when its copy's life ends at the latest, and the stop request
 *   already written on the run means recovery continues nothing.
 * - **Sent, but no answer** (a drop, D7): the receipt is `unconfirmed`, and
 *   `turn.stop` is sent again when the computer is back. The receipt that
 *   answers the resend is not recorded: one receipt per stop.
 *
 * A stop of one background item while away is `unconfirmed` and is not
 * kept: the run's own copy and turn are left alone.
 *
 * @module services/core/hub-relay/remote-face/remote-stops
 */
import type { InterruptReceipt } from '@dorkos/shared/schemas';
import {
  encodeTurnControlFrame,
  parseTurnControlAnswer,
  type TurnStopRequest,
} from '@dorkos/shared/wire/turns';
import { logger } from '../../../../lib/logger.js';
import type { HomeRules, RulesChannel } from '../rules-copy/home-rules.js';

/** What a stop still owes the computer once it is back. */
type Owed = 'drop' | 'stop';

/** The receipt for a stop the computer did not confirm. */
const UNCONFIRMED: InterruptReceipt = { outcome: 'unconfirmed', runtime: 'unknown' };

/** The home's rules copies, as a stop reaches them. */
export type StopRules = Pick<HomeRules, 'dropRules' | 'views' | 'itemStopped'>;

/** The stops one remote face sends, and what it owes its computer for those it could not. */
export class RemoteStops {
  private readonly owed = new Map<string, Owed>();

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
    const whole = backgroundWorkId === undefined;
    if (channel === null) {
      if (whole) {
        // No renewal for it from now: its copy ends with its life, or with the drop on return.
        this.rules.views.drop(runId);
        this.owed.set(runId, 'drop');
      }
      return UNCONFIRMED;
    }
    // One item stopped: its run's background copy no longer names it, before the stop goes (W17).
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
    if (answer.ok) return answer.body as InterruptReceipt;
    // Sent, or about to be, with no answer: send it again once the computer is back.
    if (whole && answer.error.code !== 'needs_update') this.owed.set(runId, 'stop');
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
   * The computer is back (a status was applied): send what each stop owes,
   * for a run it still holds. A run it no longer holds needs nothing more.
   *
   * @param channel - The computer's live connection.
   * @param held - The runs its status says it holds.
   */
  async back(channel: RulesChannel, held: ReadonlySet<string>): Promise<void> {
    for (const [runId, owed] of [...this.owed]) {
      if (!held.has(runId)) {
        this.owed.delete(runId);
        continue;
      }
      this.owed.delete(runId);
      try {
        const sent =
          owed === 'drop'
            ? (await this.rules.dropRules(channel, runId)).ok
            : await this.resend(channel, runId);
        if (!sent) this.owed.set(runId, owed);
      } catch (error) {
        this.owed.set(runId, owed);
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
  }

  /** Send a stop again; its receipt is not recorded (one receipt per stop). */
  private async resend(channel: RulesChannel, runId: string): Promise<boolean> {
    const request: TurnStopRequest = { op: 'turn.stop', runId };
    const answer = await channel.sendControl(
      ['turn.stop'],
      (id) => encodeTurnControlFrame(id, request),
      parseTurnControlAnswer(request)
    );
    return answer.ok;
  }
}
