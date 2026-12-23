/**
 * The computer's pause set (spec `computer-side-starts-alone` §5.6, C17): which
 * agents this computer holds paused. The space side decides a pause and tells
 * the computer through the face's `pause` and `resume`; turn code reads only
 * this set, never `mesh/pause`.
 *
 * Plain data only, so the wire can carry it later (W19): agent ids in, agent
 * ids and receipts keyed by run out. Nothing here clears a pause on the space
 * side: the set only holds what the space told it, and its answers are
 * information the space may read, never a decision (Security, conditions 4
 * and 5).
 *
 * Filled from the space's pauses before any runtime or dispatcher starts
 * (condition 2), so a pause that outlived a restart holds from the first turn.
 *
 * @module services/session/turn-port/pause/pause-set
 */
import type { InterruptReceipt } from '@dorkos/shared/schemas';

/** What the computer answers a pause: what it did to the runs it holds of that agent. */
export interface ComputerPauseAnswer {
  /** The agent the space paused. */
  agentId: string;
  /** One entry per named run this computer holds, with the runtime's answer to its stop. */
  runs: { runId: string; outcome: InterruptReceipt['outcome'] }[];
}

/** What pausing on this computer needs from the face it rides. */
export interface ComputerPauseDeps {
  /** Whether this computer holds the run. */
  holds(runId: string): boolean;
  /** Stop one run's turn; `undefined` when it has none running here. */
  stop(runId: string): Promise<InterruptReceipt | undefined> | undefined;
}

const paused = new Set<string>();

/**
 * Replace the set with the space's pauses in force. Called at boot, before any
 * runtime or dispatcher starts.
 *
 * @param agentIds - Every paused agent's id, as the space holds them.
 */
export function fillPauseSet(agentIds: readonly string[]): void {
  paused.clear();
  for (const id of agentIds) paused.add(id);
}

/**
 * Whether this computer holds the agent paused. Free when nothing is paused.
 *
 * @param agentId - The agent's id.
 */
export function isAgentPausedHere(agentId: string | null | undefined): boolean {
  return paused.size > 0 && typeof agentId === 'string' && paused.has(agentId);
}

/**
 * Hold an agent paused here, and stop the runs the space named that this
 * computer holds. The space wrote each run's stop request before it asked
 * (§4.4); the answer carries each run's receipt for the space to write.
 *
 * @param agentId - The agent the space paused.
 * @param runIds - The agent's live runs, as the space knows them.
 * @param deps - The face's own `holds` and `stop`.
 */
export async function pauseHere(
  agentId: string,
  runIds: readonly string[],
  deps: ComputerPauseDeps
): Promise<ComputerPauseAnswer> {
  paused.add(agentId);
  const runs = await Promise.all(
    runIds
      .filter((runId) => deps.holds(runId))
      .map(async (runId) => {
        try {
          const receipt = await deps.stop(runId);
          return receipt ? { runId, outcome: receipt.outcome } : undefined;
        } catch {
          return { runId, outcome: 'failed' as const };
        }
      })
  );
  return { agentId, runs: runs.filter((run) => run !== undefined) };
}

/**
 * Stop holding an agent paused here, because the space lifted its pause.
 *
 * @param agentId - The agent.
 */
export function resumeHere(agentId: string): void {
  paused.delete(agentId);
}
