/**
 * The home's half of the rules copy (spec `space-computer-contract` §5.6,
 * step W10): `rules.put` and `rules.drop` on the control lane, the renewals a
 * status answer carries, and the hook for a put the computer did not
 * acknowledge.
 *
 * - **A put** signs a new copy at the run's next version, notes the home's
 *   view of it from the moment it is sent, and waits for the computer's
 *   acknowledgement: the answer naming the run and that version.
 * - **A drop** forgets the home's view at once, then tells the computer.
 * - **Renewals** ({@link HomeRules.renewalsFor}) re-sign each copy the home
 *   still has out on that computer, soonest to end first, at most
 *   {@link COMPUTER_STATUS_MAX_RENEWALS} per answer; the rest are renewed at
 *   the next status. Each takes a higher version and a fresh life counted
 *   from the status's arrival. The status handler asks only while the
 *   computer is present (until W18's runner lease bounds it instead).
 * - **Unacknowledged** ({@link HomeRules.onUnacknowledged}): a put refused,
 *   timed out or answered wrongly is told to each listener. W16 wires the
 *   5-second `turn.stop` to it.
 *
 * @module services/core/hub-relay/rules-copy/home-rules
 */
import type { RelayError } from '@dorkos/shared/session-relay';
import type { AgentComputerFeature } from '@dorkos/shared/wire/features';
import {
  encodeRulesFrame,
  parseRulesAnswer,
  type RulesDrop,
  type RulesPut,
  type SignedRulesCopy,
} from '@dorkos/shared/wire/rules';
import { COMPUTER_STATUS_MAX_RENEWALS } from '@dorkos/shared/wire/status';
import { logger } from '../../../../lib/logger.js';
import type { HubComputerConnection } from '../computer-connection.js';
import { CopyViews } from './copy-views.js';
import {
  signRulesCopy,
  type RulesCopyRun,
  type RulesSignRefusal,
  type RulesSignerPorts,
} from './rules-signer.js';

/** The connection a copy goes out on. */
export type RulesChannel = Pick<HubComputerConnection, 'computerId' | 'sendControl'>;

/** The features a rules request needs. */
const RULES_FEATURES: readonly AgentComputerFeature[] = ['rules.copy'];

/** A put the computer did not acknowledge. */
export interface UnacknowledgedPut {
  readonly computerId: string;
  readonly runId: string;
  readonly version: number;
  readonly error: RelayError;
}

/** What a put or a drop came to. */
export type RulesSendResult =
  | { ok: true; version?: number }
  | { ok: false; reason: RulesSignRefusal }
  | { ok: false; error: RelayError };

/** The home's rules copies. */
export class HomeRules {
  /** The home's view of every copy it has out. */
  readonly views: CopyViews;
  private readonly listeners = new Set<(put: UnacknowledgedPut) => void>();

  /**
   * Build the home's rules over its ports.
   *
   * @param ports - The builder, the version source and the signer.
   * @param steady - The home's steady clock; `performance.now` by default.
   */
  constructor(
    private readonly ports: RulesSignerPorts,
    steady: () => number = () => performance.now()
  ) {
    this.views = new CopyViews(steady);
  }

  /**
   * Sign and send a run's copy, and wait for the computer's acknowledgement.
   *
   * @param channel - The computer's live connection.
   * @param run - What the copy is for.
   */
  async putRules(channel: RulesChannel, run: RulesCopyRun): Promise<RulesSendResult> {
    const signed = signRulesCopy(run, this.ports);
    if (!signed.ok) return signed;
    const { copy } = signed.value;
    const request: RulesPut = { op: 'rules.put', ...signed.value.signed };
    this.views.note(copy);
    const answer = await channel.sendControl(
      RULES_FEATURES,
      (id) => encodeRulesFrame(id, request),
      (body) => parseRulesAnswer(request, body)
    );
    if (answer.ok) return { ok: true, version: copy.version };
    this.unacknowledged({
      computerId: channel.computerId,
      runId: run.runId,
      version: copy.version,
      error: answer.error,
    });
    return answer;
  }

  /**
   * End a run's copy: the home's view at once, then the computer's.
   *
   * @param channel - The computer's live connection.
   * @param runId - The run.
   */
  async dropRules(channel: RulesChannel, runId: string): Promise<RulesSendResult> {
    this.views.drop(runId);
    const request: RulesDrop = { op: 'rules.drop', runId };
    const answer = await channel.sendControl(
      RULES_FEATURES,
      (id) => encodeRulesFrame(id, request),
      (body) => parseRulesAnswer(request, body)
    );
    return answer.ok ? { ok: true } : answer;
  }

  /**
   * The renewals for one computer's status answer: each copy still out on it,
   * soonest to end first, re-signed at a higher version, at most
   * {@link COMPUTER_STATUS_MAX_RENEWALS}.
   *
   * @param computerId - The computer's channel id.
   */
  renewalsFor(computerId: string): SignedRulesCopy[] {
    const renewals: SignedRulesCopy[] = [];
    for (const view of this.views.onComputer(computerId)) {
      if (renewals.length === COMPUTER_STATUS_MAX_RENEWALS) break;
      const signed = signRulesCopy(view.run, this.ports);
      if (!signed.ok) {
        logger.warn('[HubRelay] A rules copy could not be renewed', {
          runId: view.run.runId,
          why: signed.reason,
        });
        continue;
      }
      this.views.note(signed.value.copy);
      renewals.push(signed.value.signed);
    }
    return renewals;
  }

  /**
   * Be told of each put the computer did not acknowledge.
   *
   * @param listener - Called once per such put. A throw is logged.
   * @returns Stop listening.
   */
  onUnacknowledged(listener: (put: UnacknowledgedPut) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Tell each listener; a listener's throw is logged. */
  private unacknowledged(put: UnacknowledgedPut): void {
    for (const listener of this.listeners) {
      try {
        listener(put);
      } catch (error) {
        logger.warn('[HubRelay] An unacknowledged-rules listener threw', {
          error: (error as Error).name,
        });
      }
    }
  }
}
