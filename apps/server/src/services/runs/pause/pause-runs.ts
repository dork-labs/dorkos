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
 * it touches the pause. Who asked (`by`) is the space's own pause record's,
 * never the computer's (Security Must 2). A live run another computer owns is
 * stopped through that computer's face (`turn.stop`, W16); this Mac's face is
 * asked only about its own runs.
 *
 * @module services/runs/pause/pause-runs
 */
import { logger } from '../../../lib/logger.js';
import type { RunStore } from '../run-store.js';
import {
  stopRunElsewhere,
  writeStopReceipt,
  writeStopRequest,
  type StopRequestRef,
} from '../run-stops.js';
import type { RemoteQueueSources } from '../remote-runs/remote-queue-rows.js';
import { isRemoteRunOwner } from '../wire-receipts/remote-owner.js';

/**
 * The part of the computer face a pause uses (`ComputerTurnPort.pause`), as
 * plain data, so this space file names no turn code.
 */
export interface PauseFace {
  /** Hold the agent paused there; answer a receipt per named run it holds. */
  pause?(
    pause: PauseTold,
    runIds: readonly string[]
  ): Promise<{ runs: { runId: string; outcome: string }[]; chats?: string[] }>;
}

/** The pause, as plain data the computer is told: its name and time are for words only. */
interface PauseTold {
  /** The paused agent's mesh id. */
  agentId: string;
  /** Its name. */
  name: string;
  /** When the pause began. */
  pausedAt: string;
  /** Its home folder. */
  home: string;
}

/** The run record a pause's stop writes on, and its way to other computers. */
interface PausedRecord {
  /** The run record. */
  store: RunStore;
  /** How a run on another computer is stopped there; none, its stop is `unconfirmed` (W16). */
  remote?: Pick<RemoteQueueSources, 'stopRun'>;
}

/** What a pause's stop needs: the run record and this computer's face. */
interface PauseRunsDeps extends PausedRecord {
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

/** Who paused, as the stop request's `dork:` reference, from the space's own pause record. */
type PausedBy = `dork:${string}`;

/** A pause as the space hands it to the run record: the pause, and who paused. */
export type PauseOrder = PauseTold & { by: PausedBy };

/**
 * Write the pause's stop request on each live run of the agent, ask the
 * computer to pause it, and write the receipts it answers.
 *
 * @param deps - The run record and the computer face.
 * @param pause - The pause the space decided.
 * @param by - Who paused, from the space's own pause record.
 * @returns The chats a stop request was written on, and the chats whose stop
 *   the computer acknowledged.
 */
async function stopRunsForPause(
  deps: PauseRunsDeps,
  pause: PauseTold,
  by: PausedBy
): Promise<PauseRunsResult> {
  const asked = new Map<string, { ref: StopRequestRef; sessionId: string }>();
  // A stop request that cannot be written must never keep the computer from
  // holding the agent: each failure is logged, and the computer is told anyway.
  const failed = (err: unknown, runId?: string): void =>
    logger.warn('[runs] could not write a pause’s stop request; the computer is told anyway', {
      agentId: pause.agentId,
      ...(runId ? { runId } : {}),
      error: err instanceof Error ? err.message : String(err),
    });
  let live: ReturnType<RunStore['liveRuns']> = [];
  try {
    live = deps.store.liveRuns();
  } catch (err) {
    failed(err);
  }
  for (const run of live) {
    if (run.agentId !== pause.agentId) continue;
    try {
      const ref = writeStopRequest(deps.store, { runId: run.id }, { via: 'pause', by });
      if (ref) asked.set(run.id, { ref, sessionId: run.sessionId });
    } catch (err) {
      failed(err, run.id);
    }
  }
  // A run another computer owns is stopped through that computer's face, never this Mac's (W16).
  const remote = [...asked.keys()].filter((runId) =>
    isRemoteRunOwner(deps.store.get(runId)?.ownerEpoch ?? null)
  );
  const local = [...asked.keys()].filter((runId) => !remote.includes(runId));
  const answer = await deps.computer?.pause?.({ ...pause }, local);
  const remoteRuns = await Promise.all(
    remote.map(async (runId) => ({
      runId,
      outcome: (await stopRunElsewhere(deps.store, deps.remote, runId))?.outcome ?? 'unconfirmed',
    }))
  );
  const stoppedChats = new Set<string>();
  for (const run of [...(answer?.runs ?? []), ...remoteRuns]) {
    const mine = asked.get(run.runId);
    if (!mine) continue;
    writeStopReceipt(deps.store, mine.ref, { outcome: run.outcome });
    if (run.outcome === 'acked' || run.outcome === 'closed') stoppedChats.add(mine.sessionId);
  }
  // A chat the computer says it stopped counts toward what the pause reports, nothing more.
  for (const chat of answer?.chats ?? []) if (typeof chat === 'string') stoppedChats.add(chat);
  const askedChats = new Set([...asked.values()].map((run) => run.sessionId));
  return { askedChats, stoppedChats };
}

/**
 * {@link stopRunsForPause} over the installed record, or only the computer
 * told when no record is installed. Never throws: a failure is logged and
 * the space's own pause holds whatever happened here.
 *
 * @param record - The installed run record and its way to other computers, if any.
 * @param computer - This computer's face, if wired.
 * @param pause - The pause the space decided, and who paused.
 */
export async function pauseRunsOf(
  record: PausedRecord | undefined,
  computer: PauseFace | undefined,
  pause: PauseOrder
): Promise<PauseRunsResult> {
  const { by, ...told } = pause;
  try {
    if (record) return await stopRunsForPause({ ...record, computer }, told, by);
    const answer = await computer?.pause?.(told, []);
    const chats = (answer?.chats ?? []).filter((chat) => typeof chat === 'string');
    return { askedChats: new Set(), stoppedChats: new Set(chats) };
  } catch (err) {
    logger.warn('[runs] could not tell this computer about a pause', {
      agentId: told.agentId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return { askedChats: new Set(), stoppedChats: new Set() };
}
