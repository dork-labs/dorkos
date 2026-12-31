/**
 * The agent computer's rules copies (spec `space-computer-contract` §5.6,
 * step W10): what `rules.put`, `rules.drop` and the renewals in a status
 * answer leave it holding, and whether a run has a valid copy now.
 *
 * - **Memory decides.** The version held per run and the runs it was told to
 *   start live only in memory. A copy's end is worked out here, from the copy's
 *   arrival plus its `lifeMs`; no wall-clock time from the home is compared
 *   with this one's.
 * - **Two bounds, both read at every use**: the
 *   steady clock, which a changed wall clock cannot stretch, and `notAfter` on
 *   this computer's own wall clock, since the steady one stops while a Mac
 *   sleeps. Whichever passes first ends the copy.
 * - **Before `turn.start`.** A copy for a run not started yet waits in a
 *   pending set of at most {@link RULES_PENDING_MAX} runs, ending with the
 *   copy's life. {@link ComputerRules.bind} (the start) takes it from there.
 * - **An ended run** ({@link ComputerRules.end}) takes no copy again.
 * - **Background work** ({@link ComputerRules.decides}): a copy in the
 *   `background` phase decides only calls attributed to one of the items it
 *   names; any other call gets the strictest answer, a refusal. Its
 *   `deadlineMs` is never read here: the home stops renewing it at the
 *   deadline, and the copy ends with its life.
 * - **The disk** gets each accepted copy and loses it on a drop, an end or
 *   its expiry seen here. It is never read (`rules-disk.ts`).
 * - **A turn already running** is held to each copy as it lands
 *   ({@link ComputerRulesDeps.landed}): a put is acknowledged only once the turn
 *   runs under it, or is stopped.
 * - **No copy outlives the runner lease** (W18): {@link ComputerRules.decides}
 *   needs the agent's lease held now, and the lease's end drops every copy of
 *   the agent at once ({@link ComputerRules.dropAgent}).
 *
 * @module services/core/session-relay/rules-copy/computer-rules
 */
import type { RelayComputerFrame, RelayError } from '@dorkos/shared/session-relay';
import type { RulesCopy, RulesRequestFrame, SignedRulesCopy } from '@dorkos/shared/wire/rules';
import { logger } from '../../../../lib/logger.js';
import type { RulesDisk } from './rules-disk.js';
import {
  RULES_COPY_REFUSALS,
  verifyRulesCopy,
  type HeldVersion,
  type RulesCopyRefusal,
  type RunStanding,
} from './rules-verifier.js';

/** The most runs whose copies may wait for their `turn.start`. */
const RULES_PENDING_MAX = 64;

/** The most ended runs remembered, so a late put for one is refused. */
const ENDED_REMEMBERED = 1_024;

/** The feature this computer names in its `hello` for the rules copy. */
const RULES_FEATURES = ['rules.copy'] as const;

/** The answer to a copy that arrives before this computer has a pin: no home key to check it by. */
const NOT_LINKED: RelayError = {
  status: 409,
  code: 'not_linked',
  message: 'This computer is not linked to a home yet.',
};

/** The answer to a copy that changed a turn whose end this computer can't confirm. */
const NOT_STOPPED: RelayError = {
  status: 500,
  code: 'internal',
  message: 'This computer could not confirm that the turn stopped.',
};

/** One copy held: its agent, version, exact text, when it ends here, and its background items. */
interface Held extends HeldVersion {
  readonly agentId: string;
  /** The copy's body; `null` once dropped. */
  readonly copy: RulesCopy | null;
  /** Its end on the steady clock. */
  readonly endsAt: number;
  /** Its end on this computer's wall clock, as epoch milliseconds. */
  readonly notAfter: number;
  /** The items a `background` copy decides calls for; `null` for a turn copy. */
  readonly backgroundWorkIds: readonly string[] | null;
}

/** What the copies read. */
export interface ComputerRulesDeps {
  /** The pinned home key and this computer's channel id, or `null` with no pin. */
  pin: () => { hubKey: string; computerId: string } | null;
  /** The agents the home synced here (W11). */
  agents: { holds(agentId: string): boolean };
  /** The agents whose runner lease this computer holds now (W18). */
  leases: { holds(agentId: string): boolean };
  /** Where accepted copies are written; never read. */
  disk: Pick<RulesDisk, 'write' | 'remove'>;
  /**
   * A run's copy changed or went: hold its running turn to what is held now
   * (`LiveRules.check`). `false`, now or later, when that can't be confirmed.
   */
  landed?(runId: string): boolean | Promise<boolean>;
  /** The steady clock; `performance.now` by default. */
  steady?: () => number;
  /** This computer's wall clock; `Date.now` by default. */
  wall?: () => number;
}

/** A copy that is good now, and its end on this computer's wall clock. */
export interface ValidCopy {
  readonly copy: RulesCopy;
  readonly notAfter: number;
}

/** What one put came to. */
export type RulesPutOutcome =
  { ok: true; version: number } | { ok: false; refusal: RulesCopyRefusal | 'no_pin' };

/** This computer's rules copies. */
export class ComputerRules {
  /** Runs `turn.start` bound, with the copy each holds (`null` before one). */
  private readonly bound = new Map<string, Held | null>();
  /** Copies for runs not started yet, by run. */
  private readonly pending = new Map<string, Held>();
  /** Runs ended here, oldest first. */
  private readonly ended = new Set<string>();

  /**
   * Hold what the copies read.
   *
   * @param deps - See {@link ComputerRulesDeps}.
   */
  constructor(private readonly deps: ComputerRulesDeps) {}

  /** The features it serves: `rules.copy`. */
  features(): readonly string[] {
    return RULES_FEATURES;
  }

  /**
   * Answer one `rules.put` or `rules.drop` from the home.
   *
   * @param frame - The request.
   * @param emit - Send the answer back.
   */
  handle(frame: RulesRequestFrame, emit: (frame: RelayComputerFrame) => void): void {
    const { request } = frame;
    if (request.op === 'rules.drop') {
      this.take(request.runId);
      emit({ type: 'result', id: frame.id, ok: true, body: { runId: request.runId } });
      return;
    }
    const put = this.keep(request);
    if (!put.ok) {
      this.refused(request.runId, put.refusal);
      const error = put.refusal === 'no_pin' ? NOT_LINKED : RULES_COPY_REFUSALS[put.refusal];
      emit({ type: 'error', id: frame.id, ok: false, error });
      return;
    }
    const { version } = put;
    const answer = (applied: boolean) =>
      emit(
        applied
          ? { type: 'result', id: frame.id, ok: true, body: { runId: request.runId, version } }
          : { type: 'error', id: frame.id, ok: false, error: NOT_STOPPED }
      );
    const applied = this.deps.landed?.(request.runId) ?? true;
    if (typeof applied === 'boolean') answer(applied);
    else void applied.then(answer);
  }

  /**
   * Check and keep one copy, and hold its running turn to it.
   *
   * @param signed - The copy as it came.
   * @param arrivedAt - When it arrived, on the steady clock; now by default.
   */
  put(signed: SignedRulesCopy, arrivedAt: number = this.now()): RulesPutOutcome {
    const outcome = this.keep(signed, arrivedAt);
    if (outcome.ok) void this.deps.landed?.(signed.runId);
    else this.refused(signed.runId, outcome.refusal);
    return outcome;
  }

  /**
   * A copy the home signed that this computer can't read, a field it doesn't
   * know included, may say anything: the run's rules go, and its turn stops.
   */
  private refused(runId: string, refusal: RulesCopyRefusal | 'no_pin'): void {
    if (refusal === 'copy') this.take(runId);
  }

  /** Drop a run's copy, and stop a turn still running under it. */
  private take(runId: string): void {
    this.drop(runId);
    void this.deps.landed?.(runId);
  }

  private keep(signed: SignedRulesCopy, arrivedAt: number = this.now()): RulesPutOutcome {
    const pin = this.deps.pin();
    if (!pin) return { ok: false, refusal: 'no_pin' };
    const now = this.now();
    this.sweep(now);
    const checked = verifyRulesCopy(signed, {
      hubKey: pin.hubKey,
      computerId: pin.computerId,
      agentSynced: (agentId) => this.deps.agents.holds(agentId),
      standing: (runId) => this.standing(runId),
      held: (runId) => this.versionOf(runId),
      arrivedAt,
      now,
    });
    if (!checked.ok) return checked;
    const { copy } = checked;
    const held: Held = {
      agentId: copy.agentId,
      version: copy.version,
      text: signed.copy,
      copy,
      endsAt: arrivedAt + copy.lifeMs,
      notAfter: Math.floor(this.wall() - (now - arrivedAt)) + copy.lifeMs,
      backgroundWorkIds: copy.phase === 'background' ? (copy.backgroundWorkIds ?? []) : null,
    };
    if (this.bound.has(copy.runId)) this.bound.set(copy.runId, held);
    else this.pending.set(copy.runId, held);
    void this.deps.disk.write(signed);
    return { ok: true, version: copy.version };
  }

  /**
   * Take the renewals a status answer carried. Each is checked as a put; a
   * refused one is logged and the rest are still taken.
   *
   * @param renewals - The signed copies.
   * @param arrivedAt - When the answer arrived, on the steady clock; now by default.
   */
  renew(renewals: readonly SignedRulesCopy[], arrivedAt: number = this.now()): void {
    for (const renewal of renewals) {
      const outcome = this.put(renewal, arrivedAt);
      if (!outcome.ok) {
        logger.warn('[SessionRelay] A rules renewal was refused', {
          runId: renewal.runId,
          why: outcome.refusal,
        });
      }
    }
  }

  /**
   * End a run's copy (`rules.drop`). A bound run's version stays as its floor,
   * so neither a lower one nor the same one is taken after it.
   *
   * @param runId - The run.
   */
  drop(runId: string): void {
    const held = this.bound.get(runId);
    // A bound run keeps its version as the floor, with no copy to use and no
    // text, so even the dropped copy's own bytes sent again are refused: only
    // a higher version brings a copy back.
    if (held)
      this.bound.set(runId, {
        ...held,
        text: '',
        copy: null,
        endsAt: Number.NEGATIVE_INFINITY,
      });
    this.pending.delete(runId);
    void this.deps.disk.remove(runId);
  }

  /**
   * End every copy of one agent at once: its runner lease ended here (W18).
   * Each run keeps its version as a floor, as a drop does.
   *
   * @param agentId - The agent.
   */
  dropAgent(agentId: string): void {
    for (const [runId, held] of [...this.bound, ...this.pending]) {
      if (held?.agentId === agentId) this.take(runId);
    }
  }

  /**
   * Whether any copy of the agent is held here with life left, bound or
   * pending, turn or background: a remove gives the lease up only without one.
   *
   * @param agentId - The agent.
   */
  holdsCopyOf(agentId: string): boolean {
    const now = this.now();
    for (const held of [...this.bound.values(), ...this.pending.values()]) {
      if (held?.agentId === agentId && now < held.endsAt) return true;
    }
    return false;
  }

  /**
   * The run was told to start (`turn.start`): its pending copy, if any, is now
   * its own. An ended run is not bound again.
   *
   * @param runId - The run.
   */
  bind(runId: string): void {
    if (this.ended.has(runId) || this.bound.has(runId)) return;
    this.sweep(this.now());
    this.bound.set(runId, this.pending.get(runId) ?? null);
    this.pending.delete(runId);
  }

  /**
   * The run ended here: its copy goes, and no copy is taken for it again.
   *
   * @param runId - The run.
   */
  end(runId: string): void {
    this.bound.delete(runId);
    this.pending.delete(runId);
    this.ended.delete(runId);
    this.ended.add(runId);
    if (this.ended.size > ENDED_REMEMBERED) this.ended.delete(this.ended.values().next().value!);
    void this.deps.disk.remove(runId);
  }

  /**
   * Whether a valid copy for the run is held now, bound or pending, with life
   * left on both clocks. W15's `rules_missing` reads it.
   *
   * @param runId - The run.
   */
  hasValidCopy(runId: string): boolean {
    return this.validCopy(runId) !== null;
  }

  /**
   * The run's copy, while it is good on both clocks; `null` otherwise.
   *
   * @param runId - The run.
   */
  validCopy(runId: string): ValidCopy | null {
    const held = this.bound.get(runId) ?? this.pending.get(runId);
    if (!held?.copy || !this.alive(held, this.now())) return null;
    return { copy: held.copy, notAfter: held.notAfter };
  }

  /**
   * The version held for a run, dropped or expired ones included, as the
   * status reports it; 0 with none.
   *
   * @param runId - The run.
   */
  versionHeld(runId: string): number {
    return this.versionOf(runId)?.version ?? 0;
  }

  /**
   * Whether the run's copy decides a native call now: a valid copy, and in the
   * `background` phase only a call attributed to one of the items it names.
   * Anything else gets the strictest answer, which with nobody to ask is a
   * refusal (spec §5.6, background item 2).
   *
   * @param runId - The run.
   * @param backgroundWorkId - The item the runtime attributes the call to, if any.
   */
  decides(runId: string, backgroundWorkId?: string): boolean {
    if (!this.hasValidCopy(runId)) return false;
    const held = (this.bound.get(runId) ?? this.pending.get(runId))!;
    // No copy decides anything once the agent's runner lease has ended here (§5.6).
    if (!this.deps.leases.holds(held.agentId)) return false;
    if (held.backgroundWorkIds === null) return true;
    return backgroundWorkId !== undefined && held.backgroundWorkIds.includes(backgroundWorkId);
  }

  private now(): number {
    return (this.deps.steady ?? (() => performance.now()))();
  }

  private wall(): number {
    return (this.deps.wall ?? Date.now)();
  }

  /** Whether a held copy has life left on both clocks. */
  private alive(held: Held, now: number): boolean {
    return now < held.endsAt && this.wall() < held.notAfter;
  }

  private standing(runId: string): RunStanding {
    if (this.ended.has(runId)) return 'ended';
    if (this.bound.has(runId)) return 'bound';
    return this.pending.has(runId) || this.pending.size < RULES_PENDING_MAX ? 'pending' : 'full';
  }

  private versionOf(runId: string): HeldVersion | null {
    return this.bound.get(runId) ?? this.pending.get(runId) ?? null;
  }

  /** Forget pending copies whose life ran out, and delete their files. */
  private sweep(now: number): void {
    for (const [runId, held] of this.pending) {
      if (this.alive(held, now)) continue;
      this.pending.delete(runId);
      void this.deps.disk.remove(runId);
    }
  }
}
