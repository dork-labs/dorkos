/**
 * A pause's stop, in space code (spec `computer-side-starts-alone` §5.6, §4.4;
 * Security M1a): the space writes a `pause` stop request on every live run of
 * the agent it knows of, THEN asks the computer to pause, THEN writes each
 * receipt the computer answers. The order is the space's, so a computer that
 * drops its records or ignores the pause still leaves a stop request the space
 * wrote, which the tools run rule refuses on.
 *
 * The computer's answer is information only (condition 5): a receipt is
 * written only on a run the space itself wrote a request on, and nothing in
 * it touches the pause.
 *
 * @module services/runs/pause/pause-runs
 */
import { logger } from '../../../lib/logger.js';
import { getComputerTurnPort } from '../../session/turn-port/index.js';
import { getRunRecord } from '../index.js';
import type { RunStore } from '../run-store.js';
import { writeStopReceipt, writeStopRequest, type StopRequestRef } from '../run-stops.js';

/**
 * The part of the computer face a pause uses (`ComputerTurnPort.pause`), as
 * plain data, so this space file names no turn code.
 */
export interface PauseFace {
  /** Hold the agent paused there; answer a receipt per named run it holds. */
  pause?(
    agentId: string,
    runIds: readonly string[]
  ): Promise<{ runs: { runId: string; outcome: string }[] }>;
}

/** What a pause's stop needs: the run record and this computer's face. */
export interface PauseRunsDeps {
  /** The run record. */
  store: RunStore;
  /** The computer face, or `undefined` before startup wired one. */
  computer: PauseFace | undefined;
}

/** What a pause's stop did. */
export interface PauseRunsResult {
  /** The chats whose live run a stop request was written on. */
  askedChats: ReadonlySet<string>;
  /** The chats whose stop the computer acknowledged. */
  stoppedChats: ReadonlySet<string>;
}

/**
 * Write the pause's stop request on each live run of the agent, ask the
 * computer to pause it, and write the receipts it answers.
 *
 * @param deps - The run record and the computer face.
 * @param agentId - The paused agent.
 * @returns The chats a stop request was written on, and the chats whose stop
 *   the computer acknowledged.
 */
export async function stopRunsForPause(
  deps: PauseRunsDeps,
  agentId: string
): Promise<PauseRunsResult> {
  const asked = new Map<string, { ref: StopRequestRef; sessionId: string }>();
  for (const run of deps.store.liveRuns()) {
    if (run.agentId !== agentId) continue;
    const ref = writeStopRequest(deps.store, { runId: run.id }, { via: 'pause' });
    if (ref) asked.set(run.id, { ref, sessionId: run.sessionId });
  }
  const answer = await deps.computer?.pause?.(agentId, [...asked.keys()]);
  const stoppedChats = new Set<string>();
  for (const run of answer?.runs ?? []) {
    const mine = asked.get(run.runId);
    if (!mine) continue;
    writeStopReceipt(deps.store, mine.ref, { outcome: run.outcome });
    if (run.outcome === 'acked' || run.outcome === 'closed') stoppedChats.add(mine.sessionId);
  }
  const askedChats = new Set([...asked.values()].map((run) => run.sessionId));
  return { askedChats, stoppedChats };
}

/**
 * A pause, told to this computer through its face, in the §4.4 order: over
 * the installed run record, or only the computer told when none is installed.
 * Never throws: a failure is logged and the space's own pause holds whatever
 * happened here.
 *
 * @param agentId - The paused agent.
 */
export async function pauseOnComputer(agentId: string): Promise<PauseRunsResult> {
  const store = getRunRecord()?.store;
  const computer = getComputerTurnPort();
  try {
    if (store) return await stopRunsForPause({ store, computer }, agentId);
    await computer?.pause?.(agentId, []);
  } catch (err) {
    logger.warn('[runs] could not tell this computer about a pause', {
      agentId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return { askedChats: new Set(), stoppedChats: new Set() };
}

/**
 * A lifted pause, told to this computer. `resume` answers nothing, so nothing
 * the computer says can clear a pause (Security condition 4).
 *
 * @param agentId - The agent whose pause was lifted.
 */
export function resumeOnComputer(agentId: string): void {
  getComputerTurnPort()?.resume?.(agentId);
}
