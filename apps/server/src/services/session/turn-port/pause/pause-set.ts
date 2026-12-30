/**
 * The computer's pause set (spec `computer-side-starts-alone` §5.6, C17): which
 * agents this computer holds paused. The space side decides a pause and tells
 * the computer through the face's `pause` and `resume`; turn code reads only
 * this set, never `mesh/pause`.
 *
 * Plain data only, so the wire can carry it later (W19): each entry is an
 * agent's id, its name and when its pause began, which are for a refusal's
 * words only, and its home, which is what a turn's folder is matched against.
 * Nothing here clears a pause on the space side: the set only holds what the
 * space told it, and its answers are information the space may read, never a
 * decision (Security, conditions 4 and 5).
 *
 * Which agent a turn is for comes only from the agent facts port's
 * `home(folder)` (C18). A folder the port cannot answer for, or one it refuses
 * to name, is held while any pause is in force: it is never let through.
 *
 * Filled from the space's pauses before any runtime or dispatcher starts
 * (condition 2), so a pause that outlived a restart holds from the first turn.
 *
 * @module services/session/turn-port/pause/pause-set
 */
import type { InterruptReceipt } from '@dorkos/shared/schemas';
import type { PausedAgentRef, TurnAgentOpts } from '@dorkos/shared/verify-chat-agent';
import { turnAgentOf } from '@dorkos/shared/agent-facts';
import { sessionAgentFacts } from '../agent-facts.js';
import { rememberedHomeOf, stopLiveTurnsOf } from './live-turns.js';

/** One paused agent, as the space told this computer. */
export interface PauseEntry {
  /** The agent's mesh id. */
  agentId: string;
  /** Its name, for a refusal's words only. */
  name: string;
  /** When its pause began, for a refusal's words only. */
  pausedAt: string;
  /** Its home: what a turn's folder is matched against. */
  home: string;
}

/** What the computer answers a pause: what it did to what it holds of that agent. */
export interface ComputerPauseAnswer {
  /** One entry per named run this computer holds, with the runtime's answer to its stop. */
  runs: { runId: string; outcome: InterruptReceipt['outcome'] }[];
  /** The chats whose running turn here acknowledged its stop. */
  chats: string[];
}

/** What pausing on this computer needs from the face it rides. */
export interface ComputerPauseDeps {
  /** Whether this computer holds the run. */
  holds(runId: string): boolean;
  /** Stop one run's turn; `undefined` when it has none running here. */
  stop(runId: string): Promise<InterruptReceipt | undefined> | undefined;
}

/** The refusal for a turn whose agent cannot be shown while a pause is in force. */
const UNNAMED: PausedAgentRef = { id: '', name: 'This agent' };

const paused = new Map<string, PauseEntry>();

/**
 * Replace the set with the space's pauses in force. Called at boot, before any
 * runtime or dispatcher starts.
 *
 * @param entries - Every pause in force, as the space holds them.
 */
export function fillPauseSet(entries: readonly PauseEntry[]): void {
  paused.clear();
  for (const entry of entries) paused.set(entry.agentId, { ...entry });
}

/** A paused agent, named for a refusal. */
function refOf(entry: PauseEntry): PausedAgentRef {
  return { id: entry.agentId, name: entry.name, pausedAt: entry.pausedAt };
}

/** The pause of the agent whose home this is, if any. */
function entryAtHome(home: string): PauseEntry | undefined {
  for (const entry of paused.values()) if (entry.home === home) return entry;
  return undefined;
}

/**
 * Whether this computer holds the agent a rules object names paused: what the
 * object's `paused` is filled from (condition 7). Only the space's fill,
 * `pause` and `resume` change the answer.
 *
 * @param agent - The agent as a rules object names it: its home folder on a
 *   Mac, its id in a copy the home signed for a linked computer.
 */
export function isAgentPausedHere(agent: string | null | undefined): boolean {
  if (paused.size === 0 || typeof agent !== 'string') return false;
  return paused.has(agent) || entryAtHome(agent) !== undefined;
}

/**
 * The paused agent a turn is for, read from the folder and agent it carries,
 * or `undefined` when that agent is not paused. Free when nothing is paused.
 * A folder the facts port refuses to name, or cannot answer for, is held.
 *
 * @param opts - The turn's folder and the agent it is dispatched as.
 */
export function pausedAgentOfTurnHere(opts: TurnAgentOpts): PausedAgentRef | undefined {
  if (paused.size === 0) return undefined;
  let resolution;
  try {
    resolution = sessionAgentFacts().home(opts?.cwd, turnAgentOf(opts));
  } catch {
    return UNNAMED;
  }
  if (resolution.kind === 'none') return undefined;
  if (resolution.kind === 'refused') return UNNAMED;
  const entry = entryAtHome(resolution.home);
  return entry ? refOf(entry) : undefined;
}

/**
 * The paused agent a session's turn is for: its own folder or agent when the
 * turn names one, else the agent this computer last saw run there, else the
 * folder its runtime stored for it. `undefined` when that agent is not paused.
 *
 * @param sessionId - The session.
 * @param storedCwd - Reads the session's stored folder from its runtime.
 * @param opts - The turn's options, when it has any.
 */
export function pausedAgentOfSessionHere(
  sessionId: string,
  storedCwd: () => string | undefined,
  opts?: TurnAgentOpts
): PausedAgentRef | undefined {
  if (paused.size === 0) return undefined;
  if (opts?.cwd || opts?.forAgent || opts?.roomTurn) return pausedAgentOfTurnHere(opts);
  const home = rememberedHomeOf(sessionId);
  if (home !== undefined) {
    const entry = entryAtHome(home);
    return entry ? refOf(entry) : undefined;
  }
  let cwd: string | undefined;
  try {
    cwd = storedCwd();
  } catch {
    cwd = undefined;
  }
  return pausedAgentOfTurnHere({ cwd });
}

/**
 * Hold an agent paused here, and stop nothing: for a computer whose home names
 * the runs to stop and hears how each one ended (`computer-dialer.ts`).
 *
 * @param entry - The pause the space decided.
 */
export function holdAgentHere(entry: PauseEntry): void {
  paused.set(entry.agentId, { ...entry });
}

/**
 * Hold an agent paused here, and stop what this computer runs of it: the runs
 * the space named that it holds, and every turn of the agent's it is running.
 * The space wrote each run's stop request before it asked (§4.4); the answer
 * carries each run's receipt for the space to write, and nothing else.
 *
 * @param entry - The pause the space decided.
 * @param runIds - The agent's live runs, as the space knows them.
 * @param deps - The face's own `holds` and `stop`.
 */
export async function pauseHere(
  entry: PauseEntry,
  runIds: readonly string[],
  deps: ComputerPauseDeps
): Promise<ComputerPauseAnswer> {
  holdAgentHere(entry);
  const [runs, chats] = await Promise.all([
    Promise.all(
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
    ),
    stopLiveTurnsOf(entry.home),
  ]);
  return { runs: runs.filter((run) => run !== undefined), chats: [...chats] };
}

/**
 * Stop holding an agent paused here, because the space lifted its pause.
 *
 * @param agentId - The agent.
 */
export function resumeHere(agentId: string): void {
  paused.delete(agentId);
}
