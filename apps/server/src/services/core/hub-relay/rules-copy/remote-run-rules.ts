/**
 * What each remote run's rules copy is built from, kept on the home while the
 * run lives (spec `space-computer-contract` §5.2, §5.6; step W15), and the
 * push of a change to every live run of an agent (G9).
 *
 * - **The copy's rules** are the turn's rules object from step 6's builder
 *   (C16), less what the envelope says once. Its level is every bound that
 *   holds the run: the start's own bound and the agent's level as the home
 *   read it. Its marks are the run's own, merged as a Mac's turn merges them:
 *   its bound's, those it carries, and its origin's. Every input is the home's own: nothing a computer reports, its
 *   synced copy of the agent included, is read here (O7).
 * - **A change** ({@link RemoteRunRules.agentChanged}) reads the agent's level
 *   again for each of its live runs and, where the run's rules came out
 *   different, sends a new copy at once (`rules.put`, a higher version). The
 *   level only ever holds tighter: a raised level reaches the agent's next
 *   turn, never a running one. A renewal is not a change and sends nothing
 *   here: it rides the next status answer (`HomeRules.renewalsFor`).
 * - **Marks only rise.** The home's own notes of what a chat read can end while a
 *   run goes on, so each copy also carries every mark the one signed before it
 *   carried ({@link RemoteRunRules.signRules}). One that lands meanwhile is sent at
 *   once, and an answer that may hold the words waits for it
 *   ({@link RemoteRunRules.marksArrived}).
 * - **Fail closed.** A level the home cannot read, and a copy signed before
 *   any read, hold the run to the strictest level (`READ_ONLY_LEVEL`: read
 *   only, always asking), never the runtime's default: missing never means
 *   looser.
 * - **A pause** rides the copy as `paused: true` while the space holds the
 *   agent paused (W19): a pause pushes it to every live run as a stricter
 *   change, and a resume pushes a copy without it, not as a stricter one.
 * - **The end.** A run the home no longer counts as live is forgotten, and its
 *   copy dropped, before the next renewals are signed ({@link RemoteRunRules.prune}).
 *
 * @module services/core/hub-relay/rules-copy/remote-run-rules
 */
import type {
  TurnPermissionBound,
  TurnPermissionCeiling,
  TurnPermissionLevel,
} from '@dorkos/shared/agent-runtime';
import {
  READ_ONLY_LEVEL,
  ceilingBounds,
  mergeTeammateOrigins,
  stricterLevel,
} from '@dorkos/shared/permission-semantics';
import { raisedRules, type TurnRules, type TurnRulesTools } from '@dorkos/shared/turn-rules';
import type { RulesCopy } from '@dorkos/shared/wire/rules';
import { logger } from '../../../../lib/logger.js';
import type { HomeRules, RulesChannel } from './home-rules.js';
import type { RulesCopyRun } from './rules-signer.js';

/** What one run's rules are built from. */
export interface RemoteRunInputs {
  readonly computerId: string;
  readonly sessionId: string;
  readonly agentId: string;
  /** The start's own bound, after marks; absent when it named none. */
  readonly permissionCeiling?: TurnPermissionCeiling;
  /**
   * The level the start itself named (a schedule's, or a chat connection's);
   * absent when it named none. Read with the run's level, never signed as is.
   */
  readonly sendMode?: string;
  /**
   * The marks the run carries beside its bound, merged as a Mac's turn merges
   * them (its carried marks and its origin's); absent when it carries none.
   */
  readonly marks?: Pick<TurnPermissionLevel, 'outsider' | 'teammate'>;
  /** Whether nobody can answer a card in this turn. */
  readonly unattended?: boolean;
}

/** The fields step 6's builder takes for one run: its bound is every bound that holds it. */
interface RemoteRulesBuild extends Omit<RemoteRunInputs, 'sendMode'> {
  readonly runId: string;
  /** Which DorkOS tools the run is shown; absent hides every gated tool. */
  readonly tools?: ToolList;
}

/** The tool list the home computed for a run. */
type ToolList = Omit<TurnRulesTools, 'held'>;

/**
 * The level that holds one run as the home reads it: never empty, since the
 * other computer's own stored mode may be looser. A level it cannot read is
 * `READ_ONLY_LEVEL` itself, that very object, which a level it did read never is.
 */
type RemoteLevelOf = (runId: string, inputs: RemoteRunInputs) => Promise<TurnPermissionLevel>;

/** What the kept rules read and send through. */
export interface RemoteRunRulesDeps {
  /** Step 6's builder: the turn's rules object, as a Mac's turn gets it. */
  build(input: RemoteRulesBuild): TurnRules;
  /** The home's rules copies; read at call time, since they are built over these rules. */
  rules(): Pick<
    HomeRules,
    'putRules' | 'dropRules' | 'dropAgent' | 'views' | 'letsGoOn' | 'unanswered'
  >;
  /** The computer's live connection, or `null` while it is away. */
  channel(computerId: string): RulesChannel | null;
  /** The agent's level for a run, as the home reads it now. A throw counts as the strictest level. */
  levelOf: RemoteLevelOf;
  /** The tools the run is shown, as the home reads them now; none, or a throw, shows it none. */
  toolsOf?(inputs: RemoteRunInputs): Promise<ToolList | undefined>;
  /** Whether the space holds the agent paused now (W19); none, never. */
  paused?(agentId: string): boolean;
  /** Told each time a run's rules are built for a copy to sign. */
  signing?(run: RulesCopyRun): void;
  /** Told as a run's rules are forgotten: it is over, or back in line. */
  forgotten?(runId: string): void;
}

/** One kept run: its inputs and the agent levels that hold it. */
interface Kept {
  readonly inputs: RemoteRunInputs;
  /** The agent's level at its strictest so far; unread holds the run to the strictest level. */
  readonly level: TurnPermissionLevel | undefined;
  /** Set once a read of the level failed: the run ends with no level to save. */
  readonly unreadable?: true;
  /** The tool list as last read with the level. */
  readonly tools?: ToolList;
  /** Whether a read the "Outside text" switch let through landed on it. */
  readonly letThrough?: true;
  /** The rules of the last copy signed for it: no later one carries fewer marks. */
  readonly signed?: RulesCopy['rules'];
  /** The rules of the last copy sent to its computer to confirm, its first one's included. */
  readonly sent?: RulesCopy['rules'];
}

/** The rules of every remote run this home sent, by run. */
export class RemoteRunRules {
  private readonly kept = new Map<string, Kept>();

  /**
   * Build the kept rules over their sources.
   *
   * @param deps - The builder, the home's rules copies, the channels and the level reader.
   */
  constructor(private readonly deps: RemoteRunRulesDeps) {}

  /**
   * Keep a run's inputs when its start is built. A run sent again keeps the
   * level it already holds.
   *
   * @param runId - The run.
   * @param inputs - What its rules are built from.
   */
  keep(runId: string, inputs: RemoteRunInputs): void {
    this.kept.set(runId, { level: undefined, ...this.kept.get(runId), inputs });
  }

  /**
   * Add marks a run picked up since its start: only ever more, never fewer
   * (W17, a background copy at its turn's end).
   *
   * @param runId - The run.
   * @param marks - The marks it carries now.
   * @param letThrough - Whether the "Outside text" switch let a read through in it.
   */
  addMarks(
    runId: string,
    marks: Pick<TurnPermissionLevel, 'outsider' | 'teammate'>,
    letThrough = false
  ): void {
    const kept = this.kept.get(runId);
    if (!kept) return;
    const had = kept.inputs.marks ?? {};
    const teammate = mergeTeammateOrigins(had.teammate, marks.teammate);
    const merged: Pick<TurnPermissionLevel, 'outsider' | 'teammate'> = {
      ...(had.outsider || marks.outsider ? { outsider: true as const } : {}),
      ...(teammate !== undefined ? { teammate } : {}),
    };
    this.kept.set(runId, {
      ...kept,
      inputs: { ...kept.inputs, marks: merged },
      ...(letThrough ? { letThrough: true as const } : {}),
    });
  }

  /**
   * A run was marked, or its chat was, while its copy is held: add the mark and
   * push the stricter copy at once, a turn's or a background one (W17). A run with
   * no copy here is left to its row, which its next copy is built from.
   *
   * @param runId - The run.
   * @param marks - The marks it was given itself, if any.
   * @returns Whether a new copy was sent.
   */
  async marksRaised(
    runId: string,
    marks: Pick<TurnPermissionLevel, 'outsider' | 'teammate'> = {}
  ): Promise<boolean> {
    this.addMarks(runId, marks);
    const view = this.deps.rules().views.live(runId);
    const sent = this.kept.get(runId)?.sent;
    return view !== null && sent !== undefined && (await this.pushStricter(view.run, sent));
  }

  /**
   * Wait until the computer holds every mark a run carries now, so words that
   * brought one may be handed over. Only its own answer to a copy with those
   * marks says so; one never sent, or replaced before it was answered, does not.
   *
   * @param runId - The run.
   * @returns Whether it does; `false` when it did not take them, or is away.
   */
  async marksArrived(runId: string): Promise<boolean> {
    const now = this.rulesOf({ runId });
    if (now === null) return false;
    const rules = this.deps.rules();
    const held = () => sameMarks(rules.views.live(runId)?.confirmed?.rules, now);
    if (held()) return true;
    const last = rules.unanswered(runId);
    if (sameMarks(last?.rules, now)) await last?.answer;
    else {
      const view = rules.views.live(runId);
      const channel = view && this.deps.channel(view.run.computerId);
      if (!view || !channel) return false;
      await this.put(channel, view.run, true);
    }
    return held();
  }

  /**
   * Whether this process keeps a run's inputs: after a home restart it keeps
   * none until the run's copy is built again from its row (W17).
   *
   * @param runId - The run.
   */
  keeps(runId: string): boolean {
    return this.kept.has(runId);
  }

  /**
   * Read a kept run's agent level, before its first copy is signed. A copy
   * signed before any read is held to the strictest level, never looser.
   *
   * @param runId - The run.
   */
  async readLevel(runId: string): Promise<void> {
    await this.hold(runId);
  }

  /**
   * The level a run is held to now, with every mark this process knows it
   * carries: what the home saves as its turn ends, for the calls its background
   * work makes afterwards. `undefined` when the home cannot say: a run it does
   * not keep (it restarted since), a level not read or that could not be, or a
   * bound that names only the runtime's own default.
   *
   * @param runId - The run.
   */
  levelNow(runId: string): TurnPermissionLevel | undefined {
    const kept = this.kept.get(runId);
    if (!kept?.level || kept.unreadable) return undefined;
    const levels: TurnPermissionLevel[] = [];
    for (const bound of ceilingBounds(ceilingOf(kept))) {
      if (bound === 'runtime-default') return undefined;
      levels.push(bound);
    }
    const level = levels.reduce(stricterLevel);
    // The run's own marks, by the one rule that joins two levels' marks.
    return stricterLevel(level, { ...level, ...kept.inputs.marks });
  }

  /**
   * Whether the home lets one item of an ended run's background work go on now
   * (`HomeRules.letsGoOn`).
   *
   * @param runId - The run.
   * @param backgroundWorkId - The item.
   */
  letsGoOn(runId: string, backgroundWorkId: string): boolean {
    return this.deps.rules().letsGoOn(runId, backgroundWorkId);
  }

  /**
   * The rules a copy of a run is signed with (the signer's builder port):
   * {@link RemoteRunRules.rulesOf}, kept as what its computer is held to from now on.
   *
   * @param run - What the copy is for.
   */
  signRules(run: RulesCopyRun): RulesCopy['rules'] | null {
    const rules = this.rulesOf(run);
    const kept = this.kept.get(run.runId);
    if (rules === null || !kept) return null;
    this.kept.set(run.runId, { ...kept, signed: rules, sent: kept.sent ?? rules });
    this.deps.signing?.(run);
    return rules;
  }

  /**
   * The rules a run's copy carries now, or `null`
   * for a run this home never kept or whose marks it cannot read now: no copy
   * is signed without them (Security's ruling A on C23b part 3).
   *
   * @param run - What the copy is for.
   */
  rulesOf(run: Pick<RulesCopyRun, 'runId'>): RulesCopy['rules'] | null {
    const kept = this.kept.get(run.runId);
    if (!kept) return null;
    const ceiling = ceilingOf(kept);
    const { permissionCeiling: _own, sendMode: _send, ...inputs } = kept.inputs;
    try {
      const built = this.deps.build({
        ...inputs,
        runId: run.runId,
        permissionCeiling: ceiling,
        ...(kept.tools ? { tools: kept.tools } : {}),
      });
      const { signed, letThrough } = kept;
      const raised = letThrough
        ? raisedRules(built, {
            marks: built.marks,
            outsideText: { ...built.outsideText, letThrough },
            heldTools: [],
          })
        : built;
      const rules = toCopyRules(
        signed ? raisedRules(raised, { ...signed, heldTools: signed.tools.held }) : raised
      );
      return this.deps.paused?.(kept.inputs.agentId) ? { ...rules, paused: true } : rules;
    } catch (error) {
      logger.warn('[HubRelay] A run’s rules could not be built, so no copy is signed', {
        error: (error as Error).name,
      });
      return null;
    }
  }

  /**
   * The agent changed: read its level again for each of its live runs, and
   * push a new copy to each whose rules came out different (G9).
   *
   * @param agentId - The agent.
   * @returns The runs a new copy was sent for.
   */
  async agentChanged(agentId: string): Promise<string[]> {
    const pushed: string[] = [];
    for (const [runId, kept] of [...this.kept]) {
      if (kept.inputs.agentId !== agentId) continue;
      const before = await this.hold(runId);
      // Looked up only after that wait: the turn may have ended, or its copy been dropped, meanwhile.
      const view = this.deps.rules().views.live(runId);
      if (view && before !== null && (await this.pushStricter(view.run, before)))
        pushed.push(runId);
    }
    return pushed;
  }

  /** Send a run's copy again when its rules are no longer `before`; whether one was sent. */
  private async pushStricter(run: RulesCopyRun, before: RulesCopy['rules']): Promise<boolean> {
    if (sameRules(this.rulesOf(run), before)) return false;
    const channel = this.deps.channel(run.computerId);
    if (channel === null) return false;
    // A background copy is re-signed as a renewal is: never past its deadline, none once it passed.
    // Stricter by construction (levels and marks only tighten): unacknowledged in 5 s, the run stops.
    return this.put(channel, run, true);
  }

  /** Sign and send a run's copy, kept as what its computer was last asked to confirm once it went. */
  private async put(channel: RulesChannel, run: RulesCopyRun, stricter: boolean): Promise<boolean> {
    const rules = this.deps.rules();
    const before = rules.views.live(run.runId)?.version;
    const putting = rules.putRules(channel, run, undefined, { stricter });
    // Signed and sent by now, or refused: the put waits only for the computer's answer.
    const went = rules.views.live(run.runId)?.version !== before;
    const kept = this.kept.get(run.runId);
    if (kept && went) this.kept.set(run.runId, { ...kept, sent: kept.signed });
    return (await putting).ok;
  }

  /**
   * The agent was paused or resumed (W19): push every live run of it a new
   * copy, which carries `paused` from the space's pause now. A pause is a
   * stricter change; a resume, the one change that loosens a copy, is not.
   *
   * @param agentId - The agent.
   * @param paused - Whether it is paused now.
   * @returns The runs a new copy was sent for.
   */
  async pauseChanged(agentId: string, paused: boolean): Promise<string[]> {
    const pushed: string[] = [];
    for (const [runId, kept] of [...this.kept]) {
      if (kept.inputs.agentId !== agentId) continue;
      const view = this.deps.rules().views.live(runId);
      const channel = view ? this.deps.channel(view.run.computerId) : null;
      if (!view || channel === null) continue;
      if (await this.put(channel, view.run, paused)) pushed.push(runId);
    }
    return pushed;
  }

  /**
   * An agent is leaving a computer (W18): drop every copy of its runs there,
   * its background work's included (`HomeRules.dropAgent`).
   *
   * @param computerId - The computer's channel id.
   * @param agentId - The agent.
   */
  async agentLeaves(computerId: string, agentId: string): Promise<void> {
    await this.deps.rules().dropAgent(computerId, agentId, this.deps.channel(computerId));
  }

  /**
   * Forget every run the home no longer counts as live, and drop its copy:
   * on the computer when it is connected, else the home's view only.
   *
   * @param isLive - Whether a run is still live on the home.
   */
  prune(isLive: (runId: string) => boolean): void {
    for (const [runId, kept] of [...this.kept]) {
      if (isLive(runId)) continue;
      this.kept.delete(runId);
      this.deps.forgotten?.(runId);
      const rules = this.deps.rules();
      const channel = this.deps.channel(kept.inputs.computerId);
      if (channel === null) {
        rules.views.drop(runId);
        continue;
      }
      void rules.dropRules(channel, runId).catch((error: unknown) => {
        logger.warn('[HubRelay] A rules copy could not be dropped', {
          error: (error as Error).name,
        });
      });
    }
  }

  /**
   * Read the agent's level and tool list for a kept run, holding the level at the strictest so
   * far; the run's rules just before that, or `null` once it is forgotten.
   */
  private async hold(runId: string): Promise<RulesCopy['rules'] | null> {
    const kept = this.kept.get(runId);
    if (!kept) return null;
    // Fail closed: a read that throws holds the run to the strictest level.
    const read = await this.deps.levelOf(runId, kept.inputs).catch(() => READ_ONLY_LEVEL);
    const tools = await this.deps.toolsOf?.(kept.inputs).catch(() => undefined);
    const now = this.kept.get(runId);
    if (!now) return null;
    const before = this.rulesOf({ runId });
    const level = now.level ? stricterLevel(now.level, read) : read;
    const { tools: _before, ...rest } = now;
    this.kept.set(runId, {
      ...rest,
      level,
      ...(read === READ_ONLY_LEVEL ? { unreadable: true as const } : {}),
      ...(tools ? { tools } : {}),
    });
    return before;
  }
}

/** Whether two builds of a run's rules say the same. */
function sameRules(a: RulesCopy['rules'] | null, b: RulesCopy['rules']): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Whether two builds of a run's rules carry the same marks; none carries nothing. */
function sameMarks(a: RulesCopy['rules'] | undefined, b: RulesCopy['rules']): boolean {
  const marks = (of: RulesCopy['rules']) =>
    JSON.stringify([of.marks, of.outsideText, of.tools.held]);
  return a !== undefined && marks(a) === marks(b);
}

/** The start's own bound, then the agent's level, or the strictest level while none was read. */
function ceilingOf(kept: Kept): TurnPermissionCeiling {
  const own = kept.inputs.permissionCeiling;
  const bounds: TurnPermissionBound[] =
    own === undefined
      ? []
      : Array.isArray(own)
        ? [...(own as readonly TurnPermissionBound[])]
        : [own as TurnPermissionBound];
  bounds.push(kept.level ?? READ_ONLY_LEVEL);
  return bounds.length === 1 ? bounds[0]! : bounds;
}

/** A rules object as a copy carries it: the envelope's own fields left out, its level never empty. */
function toCopyRules(rules: TurnRules): RulesCopy['rules'] {
  const {
    label: _label,
    version: _version,
    computerId: _computerId,
    runId: _runId,
    sessionId: _sessionId,
    notAfter: _notAfter,
    level,
    ...rest
  } = rules;
  if (level === null) throw new Error('A copy needs a level');
  return structuredClone({ ...rest, level });
}

let installed: RemoteRunRules | null = null;

/**
 * Install this home's kept rules, so an agent change reaches its live remote
 * runs. Startup calls it once; `null` withdraws it.
 *
 * @param rules - The kept rules startup composed.
 */
export function installRemoteRunRules(rules: RemoteRunRules | null): void {
  installed = rules;
}

/** This home's kept rules, or `null` where none were composed (an agent computer, a test). */
export function remoteRunRules(): RemoteRunRules | null {
  return installed;
}
