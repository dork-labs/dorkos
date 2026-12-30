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
 *   from the status's arrival, never past its agent's runner lease there
 *   (W18, `rules-signer.ts`).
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
 *   renewed, and is forgotten. W17 owns calling `endTurn` for a remote run (G13).
 *   Every background put, a change's re-put included, is signed as a renewal
 *   is: the time left now, for no longer than that, and refused
 *   (`deadline_passed`) once the deadline has passed.
 * - **Unacknowledged** ({@link HomeRules.onUnacknowledged}): a put refused,
 *   timed out or answered wrongly is told to each listener. A stricter change
 *   (`stricter`, a pushed copy that tightens a live run) is told after
 *   {@link STRICTER_ACK_MS} with no acknowledgement while the channel is up,
 *   or at once when the computer refuses it; startup stops the run then
 *   (`turn.stop`, W16). A stricter change lost because the channel was down
 *   is not told: the computer keeps its old copy until that copy's life ends.
 * - **Sent again at the same version** ({@link HomeRules.resendUnacknowledged},
 *   W16, D6, D17): the last put of each run the computer never acknowledged
 *   is kept, byte for byte, while the home's view of that copy lives, and
 *   sent again when the computer is back; the computer takes identical bytes
 *   at the same version once.
 *
 * @module services/core/hub-relay/rules-copy/home-rules
 */
import type { RelayError } from '@dorkos/shared/session-relay';
import type { AgentComputerFeature } from '@dorkos/shared/wire/features';
import {
  RULES_COPY_MAX_LIFE_MS,
  encodeRulesFrame,
  parseRulesAnswer,
  type RulesCopy,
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

/** How long a stricter change waits for its acknowledgement while the channel is up (§5.6). */
export const STRICTER_ACK_MS = 5_000;

/** A put the computer did not acknowledge. */
export interface UnacknowledgedPut {
  readonly computerId: string;
  readonly runId: string;
  readonly version: number;
  readonly error: RelayError;
  /** Whether it tightened a live run: then the run is stopped (§5.6). */
  readonly stricter: boolean;
}

/** One put on its way to the computer, kept until it is acknowledged. */
interface SentPut {
  readonly computerId: string;
  readonly request: RulesPut;
  readonly copy: RulesCopy;
  readonly stricter: boolean;
  /** The computer's answer to the last time it was sent. */
  answer?: Promise<RulesSendResult>;
}

/** A stricter change with no acknowledgement in time. */
const STRICTER_NOT_ACKNOWLEDGED: RelayError = {
  status: 504,
  code: 'internal',
  message: 'The computer did not acknowledge a stricter rules copy in time.',
};

/** Whether an error says the channel was down, so nothing reached the computer to refuse. */
const channelDown = (error: RelayError) => error.status === 503;

/** The background work a run's turn ended with. */
export interface TurnEndWork {
  /** The registered items still running; none means the copy is dropped. */
  readonly backgroundWorkIds: readonly string[];
  /** When the turn ended, on the home's steady clock; now by default. */
  readonly endedAt?: number;
  /** A stop was asked of the turn: its copy is dropped, whatever it registered. */
  readonly stopped?: boolean;
}

/**
 * Why a put was refused before it was sent: the signer's reasons, a background
 * copy no turn end made, or a background copy whose deadline has passed.
 */
type RulesPutRefusal = RulesSignRefusal | 'no_turn_end' | 'deadline_passed';

/** A background copy signed or ended, for the home's record of it (W17). */
export type BackgroundCopyEvent =
  | {
      readonly kind: 'signed';
      readonly computerId: string;
      readonly runId: string;
      readonly backgroundWorkIds: readonly string[];
      readonly deadlineMs: number;
      readonly rules: RulesCopy['rules'] | null;
    }
  | {
      readonly kind: 'dropped';
      readonly computerId: string;
      readonly runId: string;
      readonly why: 'no_items' | 'moved' | BackgroundEnd;
    };

/** What ends a background copy whose items may still run (§5.6 item 5). */
export type BackgroundEnd = 'items_stopped' | 'deadline' | 'chat_ended' | 'paused' | 'stopped';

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
  /** Each run's last put the computer has not acknowledged yet. */
  private readonly unacked = new Map<string, SentPut>();
  /** Background copies that ended and whose drop is not sent yet, by run. */
  private readonly expired = new Map<string, { computerId: string; why: BackgroundEnd }>();
  /** The items of each run a person stopped: no background copy names one (W17). */
  private readonly stoppedItems = new Map<string, Set<string>>();
  private readonly backgroundListeners = new Set<(event: BackgroundCopyEvent) => void>();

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
   * @param options - `stricter` for a pushed copy that tightens a live run.
   */
  async putRules(
    channel: RulesChannel,
    run: RulesCopyRun,
    lifeMs: number = RULES_COPY_MAX_LIFE_MS,
    options: { readonly stricter?: boolean } = {}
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
    const put = { computerId: channel.computerId, request, copy, stricter: !!options.stricter };
    return this.send(channel, put);
  }

  /**
   * Send again, byte for byte, each run's last put on this computer that it
   * never acknowledged, while the home's view of that copy still lives: the
   * computer is back (W16, D6, D17). A stricter one waits
   * {@link STRICTER_ACK_MS} for its acknowledgement again.
   *
   * @param channel - The computer's live connection.
   */
  async resendUnacknowledged(channel: RulesChannel): Promise<void> {
    for (const put of [...this.unacked.values()]) {
      if (put.computerId !== channel.computerId) continue;
      if (this.views.live(put.copy.runId)?.version !== put.copy.version) {
        this.unacked.delete(put.copy.runId);
        continue;
      }
      await this.send(channel, put);
    }
  }

  /** Send one put and wait for its acknowledgement, keeping it until then. */
  private send(channel: RulesChannel, put: SentPut): Promise<RulesSendResult> {
    const { copy } = put;
    this.unacked.set(copy.runId, put);
    put.answer = this.sendNow(channel, put);
    return put.answer;
  }

  /**
   * The last put of a run its computer has not said it took, and its answer once there is one.
   * What it did take is on the view (`CopyView.confirmed`), never told from there being none here.
   *
   * @param runId - The run.
   */
  unanswered(runId: string): { rules: RulesCopy['rules']; answer?: Promise<unknown> } | undefined {
    const put = this.unacked.get(runId);
    return put && { rules: put.copy.rules, answer: put.answer };
  }

  private async sendNow(channel: RulesChannel, put: SentPut): Promise<RulesSendResult> {
    const { request, copy } = put;
    const tell = (error: RelayError) =>
      this.unacknowledged({
        computerId: put.computerId,
        runId: copy.runId,
        version: copy.version,
        error,
        stricter: put.stricter,
      });
    let told = false;
    const timer = put.stricter
      ? setTimeout(() => {
          told = true;
          tell(STRICTER_NOT_ACKNOWLEDGED);
        }, STRICTER_ACK_MS)
      : undefined;
    timer?.unref?.();
    const answer = await channel.sendControl(
      RULES_FEATURES,
      (id) => encodeRulesFrame(id, request),
      (body) => parseRulesAnswer(request, body)
    );
    clearTimeout(timer);
    if (answer.ok) {
      this.views.confirm(copy);
      if (this.unacked.get(copy.runId) === put) this.unacked.delete(copy.runId);
      return { ok: true, version: copy.version };
    }
    // A stricter change the channel never carried stops nothing: it is sent again on return.
    if (!told && !(put.stricter && channelDown(answer.error))) tell(answer.error);
    return answer;
  }

  /**
   * End a run's copy: the home's view at once, then the computer's.
   *
   * @param channel - The computer's live connection.
   * @param runId - The run.
   */
  async dropRules(channel: RulesChannel, runId: string): Promise<RulesSendResult> {
    this.forget(runId);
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
   * signed again in the `background` phase (spec §5.6, item 1); with none, with
   * the deadline already past, or after a stop of the turn, it is dropped.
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
    const items = this.unstopped(run.runId, work.backgroundWorkIds);
    const none = items.length === 0;
    if (none || work.stopped || backgroundDeadlinePassed(endedAt, now)) {
      const allStopped = none && work.backgroundWorkIds.length > 0;
      const why = allStopped
        ? 'items_stopped'
        : none
          ? 'no_items'
          : work.stopped
            ? 'stopped'
            : 'deadline';
      this.told({ kind: 'dropped', computerId: channel.computerId, runId: run.runId, why });
      return this.dropRules(channel, run.runId);
    }
    this.turnEnds.set(run.runId, endedAt);
    const { phase: _phase, backgroundWorkIds: _ids, deadlineMs: _left, ...base } = run;
    const background: RulesCopyRun = {
      ...base,
      phase: 'background',
      backgroundWorkIds: items,
      deadlineMs: wholeMsLeft(endedAt, now),
    };
    return this.putBackground(channel, background, backgroundLife(endedAt, now));
  }

  /**
   * One registered item of a run was stopped: its background copy is signed
   * again without it, at once, or dropped when it was the last (W17). While the
   * run's turn still goes on, the item is only noted, and the copy its end
   * signs leaves it out. While the computer is away nothing is sent: the next
   * renewal leaves it out, or its drop goes when the computer is back.
   *
   * @param channel - The computer's live connection, or `null` while it is away.
   * @param runId - The run.
   * @param backgroundWorkId - The item stopped.
   */
  async itemStopped(
    channel: RulesChannel | null,
    runId: string,
    backgroundWorkId: string
  ): Promise<RulesSendResult | null> {
    const view = this.views.live(runId);
    if (view === null) return null;
    this.noteStopped(runId, backgroundWorkId);
    if (view.run.phase !== 'background') return null;
    const left = this.unstopped(runId, view.run.backgroundWorkIds ?? []);
    if (left.length === (view.run.backgroundWorkIds ?? []).length) return null;
    if (channel === null) {
      // Never sent again as it was signed: it names the item.
      this.unacked.delete(runId);
      if (left.length === 0) this.endBackground(runId, 'items_stopped');
      return null;
    }
    if (left.length === 0) {
      this.told({ kind: 'dropped', computerId: channel.computerId, runId, why: 'items_stopped' });
      return this.dropRules(channel, runId);
    }
    return this.putBackground(channel, { ...view.run, backgroundWorkIds: left }, undefined, {
      stricter: true,
    });
  }

  /**
   * Whether a run's background copy, as this home holds it now, lets one item go
   * on: the copy lives, its deadline has not passed, and nobody stopped the item.
   *
   * @param runId - The run.
   * @param backgroundWorkId - The item.
   */
  letsGoOn(runId: string, backgroundWorkId: string): boolean {
    const view = this.views.live(runId);
    const endedAt = this.turnEnds.get(runId);
    if (view?.run.phase !== 'background' || endedAt === undefined) return false;
    if (backgroundDeadlinePassed(endedAt, this.steady())) return false;
    return this.unstopped(runId, view.run.backgroundWorkIds ?? []).includes(backgroundWorkId);
  }

  /**
   * End a run's background copy: it is never renewed again, and the computer
   * is told with its next status ({@link HomeRules.dropExpired}).
   *
   * @param runId - The run.
   * @param why - What ended it.
   */
  endBackground(runId: string, why: BackgroundEnd): void {
    const view = this.views.live(runId);
    if (view?.run.phase !== 'background') return;
    this.expired.set(runId, { computerId: view.run.computerId, why });
    this.views.drop(runId);
    this.turnEnds.delete(runId);
  }

  /**
   * Send `rules.drop` for each background copy on this computer that ended,
   * or whose deadline has passed on the home's steady clock: the home stops
   * renewing it and tells the computer, whatever the computer's own count says.
   *
   * @param channel - The computer's live connection.
   */
  async dropExpired(channel: RulesChannel): Promise<void> {
    const now = this.steady();
    for (const view of this.views.onComputer(channel.computerId)) {
      const endedAt = this.turnEnds.get(view.run.runId);
      if (
        view.run.phase === 'background' &&
        endedAt !== undefined &&
        backgroundDeadlinePassed(endedAt, now)
      ) {
        this.expired.set(view.run.runId, { computerId: channel.computerId, why: 'deadline' });
      }
    }
    for (const [runId, { computerId, why }] of [...this.expired]) {
      if (computerId !== channel.computerId) continue;
      this.expired.delete(runId);
      this.told({ kind: 'dropped', computerId, runId, why });
      await this.dropRules(channel, runId);
    }
  }

  /**
   * An agent is leaving a computer (W18): the home forgets every copy of its
   * runs there now, so none is renewed or sent again, and tells the computer
   * to drop each. While the computer is away nothing is sent, and each copy
   * ends there with its life, inside the agent's runner lease.
   *
   * @param computerId - The computer's channel id.
   * @param agentId - The agent.
   * @param channel - The computer's live connection, or `null` while it is away.
   */
  async dropAgent(
    computerId: string,
    agentId: string,
    channel: RulesChannel | null
  ): Promise<void> {
    const copies = this.views.onComputer(computerId).filter((view) => view.run.agentId === agentId);
    await Promise.all(
      copies.map(async ({ run }) => {
        if (run.phase === 'background') {
          this.told({ kind: 'dropped', computerId, runId: run.runId, why: 'moved' });
        }
        if (channel) await this.dropRules(channel, run.runId);
        else this.forget(run.runId);
      })
    );
  }

  /** Forget a run's copy on the home: its view, its turn's end, its stopped items and an unacknowledged put. */
  private forget(runId: string): void {
    this.views.drop(runId);
    this.turnEnds.delete(runId);
    this.unacked.delete(runId);
    this.stoppedItems.delete(runId);
  }

  /**
   * Be told of each background copy signed or ended.
   *
   * @param listener - Called with the copy's run, its items and why it ended.
   * @returns Stop listening.
   */
  onBackground(listener: (event: BackgroundCopyEvent) => void): () => void {
    this.backgroundListeners.add(listener);
    return () => this.backgroundListeners.delete(listener);
  }

  /** Remember an item stopped, and forget those of runs with no copy out any more. */
  private noteStopped(runId: string, backgroundWorkId: string): void {
    for (const id of this.stoppedItems.keys()) {
      if (this.views.live(id) === null) this.stoppedItems.delete(id);
    }
    const stopped = this.stoppedItems.get(runId) ?? new Set<string>();
    this.stoppedItems.set(runId, stopped.add(backgroundWorkId));
  }

  /** The items of a run nobody stopped. */
  private unstopped(runId: string, items: readonly string[]): string[] {
    const stopped = this.stoppedItems.get(runId);
    return items.filter((id) => !stopped?.has(id));
  }

  /** Sign and send a background copy, and say so. */
  private async putBackground(
    channel: RulesChannel,
    run: RulesCopyRun,
    lifeMs?: number,
    options: { readonly stricter?: boolean } = {}
  ): Promise<RulesSendResult> {
    const result = await this.putRules(channel, run, lifeMs, options);
    const view = this.views.live(run.runId);
    if (result.ok && view) {
      this.told({
        kind: 'signed',
        computerId: channel.computerId,
        runId: run.runId,
        backgroundWorkIds: view.run.backgroundWorkIds ?? [],
        deadlineMs: view.run.deadlineMs ?? 0,
        rules: this.ports.builder.rules(view.run),
      });
    }
    return result;
  }

  /** Tell each background listener; a listener's throw is logged. */
  private told(event: BackgroundCopyEvent): void {
    for (const listener of this.backgroundListeners) {
      try {
        listener(event);
      } catch (error) {
        logger.warn('[HubRelay] A background-copy listener threw', {
          error: (error as Error).name,
        });
      }
    }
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
      // An agent leaving that computer has no lease left: its copy ends by itself.
      if (!signed.ok && signed.reason === 'no_runner_lease') continue;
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
      // Past its deadline the computer is told too, with its next status (`dropExpired`).
      if (endedAt !== undefined) {
        this.expired.set(run.runId, { computerId: run.computerId, why: 'deadline' });
      }
      this.views.drop(run.runId);
      this.turnEnds.delete(run.runId);
      return null;
    }
    return {
      run: {
        ...run,
        backgroundWorkIds: this.unstopped(run.runId, run.backgroundWorkIds ?? []),
        deadlineMs: wholeMsLeft(endedAt, now),
      },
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
