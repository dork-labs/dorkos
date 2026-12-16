/**
 * What each computer last said would run an agent there (spec
 * `space-computer-contract` §5.5, step W11 PR2, DOR-5290; turns-survive-restarts
 * T17c (b)): the answer to a put under `agents.sync.launch`, kept in memory on
 * the home with when it came, on the home's steady clock.
 *
 * **A label, never a decision.** The runtime is the computer's report. Nothing
 * on the home runs, picks a runtime, grants a power or chooses a path because
 * of it. No production code reads it yet: T17c's `launchFacts` (and W15 after
 * it) will, through {@link launchFactsOf} alone, as the answer of a computer
 * that may be out of date. A census holds every other production file to not
 * naming it (`__tests__/launch-facts-census.test.ts`). If something ever acts on
 * it, the PR that makes it so says so.
 *
 * **Not known yet is an answer of its own** ({@link LaunchFacts}): `away` while
 * the computer is not present, `unsupported` when its connection did not agree
 * `agents.sync.launch`, and `unreported` when no answer came since this home
 * started, since the computer's current boot, since the runtimes its status
 * names last changed, or for the facts version the placement holds now (a
 * move or new facts raise it). Boot and runtimes changes also make the sync send the put
 * again at the same version ({@link LaunchReports.stale}); the computer answers
 * without writing its copy again, and the facts are new.
 *
 * @module services/core/hub-relay/agent-sync/launch-facts
 */
import {
  AGENTS_SYNC_LAUNCH_FEATURE,
  type AgentsSyncLaunch,
  type AgentsSyncLaunchRuntime,
} from '@dorkos/shared/wire/agents';

/** What the home knows of the runtime that would run an agent on a computer. */
type LaunchFacts =
  | {
      known: false;
      /** Not present; its connection did not agree the feature; or no current answer. */
      why: 'away' | 'unsupported' | 'unreported';
    }
  | {
      known: true;
      /** The computer's report: the runtime, or `null` when none there can run it. */
      runtime: AgentsSyncLaunchRuntime | null;
      /** How long ago it answered, on the home's steady clock. */
      ageMs: number;
    };

/** What the launch facts read from the rest of the home. */
interface LaunchReportPorts {
  /** The agent's placement and the facts version last sent for it, or `null` when it runs on the home. */
  placements: { placement(agentId: string): { hostId: string; factsVersion: number } | null };
  /** The channel id of a computer's record, or `null` when it is not linked. */
  channelOf(hostId: string): string | null;
  /** The computer's live connection while it is present, or `null`. */
  channel(computerId: string): { readonly agreedFeatures: readonly string[] } | null;
  /** Its latest applied status, or `null` before one. */
  reported(computerId: string): { bootId?: string; runtimes?: readonly { type: string }[] } | null;
  /** The home's steady clock, in milliseconds. */
  steady(): number;
}

/**
 * One answer: the facts version of the put it answered, and the boot and
 * runtimes the computer's status named when it came.
 */
interface Heard {
  readonly version: number;
  readonly runtime: AgentsSyncLaunchRuntime | null;
  readonly at: number;
  readonly bootId: string | null;
  readonly runtimes: string;
}

/** The launch facts each computer answered, in memory only. */
export class LaunchReports {
  private readonly heard = new Map<string, Heard>();

  /**
   * Read the rest of the home through `ports`.
   *
   * @param ports - See {@link LaunchReportPorts}.
   */
  constructor(private readonly ports: LaunchReportPorts) {}

  /**
   * Whether the agent's put should go again for its launch facts: its
   * computer agreed the feature and no answer came for its current boot and
   * runtimes.
   *
   * @param hostId - The computer's record id.
   * @param agentId - The agent.
   */
  stale(hostId: string, agentId: string): boolean {
    const computerId = this.ports.channelOf(hostId);
    if (computerId === null || !this.agreed(computerId)) return false;
    return !this.current(hostId, agentId, computerId);
  }

  /**
   * Keep a put's answer. Called only once the home recorded the folders it
   * came with, so an answer for an agent placed elsewhere since is never kept.
   *
   * @param hostId - The computer's record id.
   * @param agentId - The agent.
   * @param version - The facts version of the put it answered.
   * @param launch - The answer's launch facts; none, nothing is kept.
   */
  note(
    hostId: string,
    agentId: string,
    version: number,
    launch: AgentsSyncLaunch | undefined
  ): void {
    const computerId = this.ports.channelOf(hostId);
    if (!launch || computerId === null) return;
    this.heard.set(keyOf(hostId, agentId), {
      version,
      runtime: launch.runtime,
      at: this.ports.steady(),
      ...this.statusOf(computerId),
    });
  }

  /**
   * Forget what a computer said of an agent: it was removed from there.
   *
   * @param hostId - The computer's record id.
   * @param agentId - The agent.
   */
  forget(hostId: string, agentId: string): void {
    this.heard.delete(keyOf(hostId, agentId));
  }

  /**
   * What the home knows of the runtime that would run an agent on a computer.
   *
   * @param hostId - The computer's record id.
   * @param agentId - The agent.
   */
  of(hostId: string, agentId: string): LaunchFacts {
    const computerId = this.ports.channelOf(hostId);
    if (computerId === null || this.ports.channel(computerId) === null) {
      return { known: false, why: 'away' };
    }
    if (!this.agreed(computerId)) return { known: false, why: 'unsupported' };
    const heard = this.current(hostId, agentId, computerId);
    if (!heard) return { known: false, why: 'unreported' };
    return {
      known: true,
      runtime: heard.runtime,
      ageMs: Math.max(0, this.ports.steady() - heard.at),
    };
  }

  /** Whether the computer's live connection agreed the launch facts. */
  private agreed(computerId: string): boolean {
    const channel = this.ports.channel(computerId);
    return channel !== null && channel.agreedFeatures.includes(AGENTS_SYNC_LAUNCH_FEATURE);
  }

  /**
   * The answer kept for the agent's placement there, when it answered the
   * facts version placed now (a move or new facts raise it) and its boot and
   * runtimes still hold.
   */
  private current(hostId: string, agentId: string, computerId: string): Heard | null {
    const placed = this.ports.placements.placement(agentId);
    if (placed?.hostId !== hostId) return null;
    const heard = this.heard.get(keyOf(hostId, agentId));
    if (!heard || heard.version !== placed.factsVersion) return null;
    const now = this.statusOf(computerId);
    return heard.bootId === now.bootId && heard.runtimes === now.runtimes ? heard : null;
  }

  /** The boot and the runtimes, in one order, the computer's latest status names. */
  private statusOf(computerId: string): Pick<Heard, 'bootId' | 'runtimes'> {
    const report = this.ports.reported(computerId);
    const types = (report?.runtimes ?? []).map((runtime) => runtime.type).sort();
    return { bootId: report?.bootId ?? null, runtimes: JSON.stringify(types) };
  }
}

function keyOf(hostId: string, agentId: string): string {
  return `${hostId}\u0000${agentId}`;
}

let installed: LaunchReports | null = null;

/**
 * Install this home's launch facts. Startup calls it once; `null` withdraws it.
 *
 * @param reports - The launch facts the home's sync keeps.
 */
export function installLaunchFacts(reports: LaunchReports | null): void {
  installed = reports;
}

/**
 * What the home knows of the runtime that would run an agent on a computer:
 * the computer's report and its age, or why it is not known. A label only;
 * see the module's note. Before startup installs it, and on an agent
 * computer, nothing is known: `unreported`.
 *
 * @internal No production reader until T17c; the census test reads it. Drop
 *   this tag when T17c reads it.
 * @param hostId - The computer's record id.
 * @param agentId - The agent.
 */
export function launchFactsOf(hostId: string, agentId: string): LaunchFacts {
  return installed?.of(hostId, agentId) ?? { known: false, why: 'unreported' };
}
