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
 * - **The turn's end** ({@link HomeRules.endTurn}): with registered background
 *   work still running, the copy is signed again in the `background` phase,
 *   naming those items and the time left until the deadline; with none, it is
 *   dropped. A background copy is renewed only while the deadline after the
 *   turn's end has not passed (`backgroundDeadlinePassed`, the one predicate
 *   the tools port's helper calls use too), and never for longer than the time
 *   left. The comparison is the home's alone, on its steady clock: the
 *   computer never reads `deadlineMs` for a decision, and its copy simply ends
 *   with its life once the home stops renewing it.
 * - **Only the turn's end signs a background copy.** A `background` put that
 *   no {@link HomeRules.endTurn} made is refused (`no_turn_end`) and nothing
 *   is sent; a background view the home holds no turn end for is never
 *   renewed, and is forgotten. W16 owns calling `endTurn` for a remote run.
 *   Every background put, a change's re-put included, is signed as a renewal
 *   is: the time left now, for no longer than that, and refused
 *   (`deadline_passed`) once the deadline has passed.
 * - **Unacknowledged** ({@link HomeRules.onUnacknowledged}): a put refused,
 *   timed out or answered wrongly is told to each listener. W16 wires the
 *   5-second `turn.stop` to it.
 *
 * @module services/core/hub-relay/rules-copy/home-rules
 */
import type { RelayError } from '@dorkos/shared/session-relay';
import type { AgentComputerFeature } from '@dorkos/shared/wire/features';
import {
  RULES_COPY_MAX_LIFE_MS,
  encodeRulesFrame,
  parseRulesAnswer,
  type RulesDrop,
  type RulesPut,
  type SignedRulesCopy,
} from '@dorkos/shared/wire/rules';
import { COMPUTER_STATUS_MAX_RENEWALS } from '@dorkos/shared/wire/status';
import { logger } from '../../../../lib/logger.js';
import {
  backgroundDeadlinePassed,
  backgroundTimeLeftMs,
} from '../../../../config/background-deadline.js';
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

/** The background work a run's turn ended with. */
export interface TurnEndWork {
  /** The registered items still running; none means the copy is dropped. */
  readonly backgroundWorkIds: readonly string[];
  /** When the turn ended, on the home's steady clock; now by default. */
  readonly endedAt?: number;
}

/**
 * Why a put was refused before it was sent: the signer's reasons, a background
 * copy no turn end made, or a background copy whose deadline has passed.
 */
export type RulesPutRefusal = RulesSignRefusal | 'no_turn_end' | 'deadline_passed';

/** What a put or a drop came to. */
export type RulesSendResult =
  | { ok: true; version?: number }
  | { ok: false; reason: RulesPutRefusal }
  | { ok: false; error: RelayError };

/** The home's rules copies. */
export class HomeRules {
  /** The home's view of every copy it has out. */
  readonly views: CopyViews;
  private readonly listeners = new Set<(put: UnacknowledgedPut) => void>();
  /** When each background copy's turn ended, on the steady clock, by run. */
  private readonly turnEnds = new Map<string, number>();

  /**
   * Build the home's rules over its ports.
   *
   * @param ports - The builder, the version source and the signer.
   * @param steady - The home's steady clock; `performance.now` by default.
   */
  constructor(
    private readonly ports: RulesSignerPorts,
    private readonly steady: () => number = () => performance.now()
  ) {
    this.views = new CopyViews(steady);
  }

  /**
   * Sign and send a run's copy, and wait for the computer's acknowledgement.
   *
   * @param channel - The computer's live connection.
   * @param run - What the copy is for.
   * @param lifeMs - The copy's life; 5 minutes by default, and a background copy's never past its deadline.
   */
  async putRules(
    channel: RulesChannel,
    run: RulesCopyRun,
    lifeMs: number = RULES_COPY_MAX_LIFE_MS
  ): Promise<RulesSendResult> {
    // Only the turn's end signs a background copy: it records the end first.
    if (run.phase === 'background' && !this.turnEnds.has(run.runId)) {
      return { ok: false, reason: 'no_turn_end' };
    }
    // Any background put (a G9 re-put too) carries the time left now and lives no longer than it.
    const sent = run.phase === 'background' ? this.renewalOf(run) : { run, lifeMs };
    if (sent === null) return { ok: false, reason: 'deadline_passed' };
    const signed = signRulesCopy(sent.run, this.ports, Math.min(lifeMs, sent.lifeMs));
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
    this.turnEnds.delete(runId);
    const request: RulesDrop = { op: 'rules.drop', runId };
    const answer = await channel.sendControl(
      RULES_FEATURES,
      (id) => encodeRulesFrame(id, request),
      (body) => parseRulesAnswer(request, body)
    );
    return answer.ok ? { ok: true } : answer;
  }

  /**
   * The run's turn ended. With background work still registered, its copy is
   * signed again in the `background` phase (spec §5.6, item 1); with none, or
   * with the deadline already past, it is dropped.
   *
   * @param channel - The computer's live connection.
   * @param run - What the turn's copy was for.
   * @param work - The registered items, and when the turn ended.
   */
  async endTurn(
    channel: RulesChannel,
    run: RulesCopyRun,
    work: TurnEndWork
  ): Promise<RulesSendResult> {
    const endedAt = work.endedAt ?? this.steady();
    const now = this.steady();
    if (work.backgroundWorkIds.length === 0 || backgroundDeadlinePassed(endedAt, now)) {
      return this.dropRules(channel, run.runId);
    }
    this.turnEnds.set(run.runId, endedAt);
    const { phase: _phase, backgroundWorkIds: _ids, deadlineMs: _left, ...base } = run;
    const background: RulesCopyRun = {
      ...base,
      phase: 'background',
      backgroundWorkIds: [...work.backgroundWorkIds],
      deadlineMs: wholeMsLeft(endedAt, now),
    };
    return this.putRules(channel, background, backgroundLife(endedAt, now));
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
      const renewal = this.renewalOf(view.run);
      if (renewal === null) continue;
      const signed = signRulesCopy(renewal.run, this.ports, renewal.lifeMs);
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

  /**
   * What a renewal or a put signs: a turn copy as it was; a background copy with the
   * time left now, for no longer than that, or nothing once the deadline has
   * passed or when no turn end signed it (its view is forgotten, so its copy
   * ends with its life).
   */
  private renewalOf(run: RulesCopyRun): { run: RulesCopyRun; lifeMs: number } | null {
    if (run.phase !== 'background') return { run, lifeMs: RULES_COPY_MAX_LIFE_MS };
    const endedAt = this.turnEnds.get(run.runId);
    const now = this.steady();
    if (endedAt === undefined || backgroundDeadlinePassed(endedAt, now)) {
      this.views.drop(run.runId);
      this.turnEnds.delete(run.runId);
      return null;
    }
    return {
      run: { ...run, deadlineMs: wholeMsLeft(endedAt, now) },
      lifeMs: backgroundLife(endedAt, now),
    };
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

/**
 * The time left until the deadline in whole milliseconds, rounded down: the
 * steady clock (`performance.now`) has fractions, and a copy carries integers.
 */
function wholeMsLeft(endedAt: number, now: number): number {
  return Math.floor(backgroundTimeLeftMs(endedAt, now));
}

/** A background copy's life: 5 minutes, or the time left until the deadline when less. */
function backgroundLife(endedAt: number, now: number): number {
  return Math.max(1, Math.min(RULES_COPY_MAX_LIFE_MS, wholeMsLeft(endedAt, now)));
}
