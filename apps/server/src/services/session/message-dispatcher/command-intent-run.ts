/**
 * A command intent's run (W9, DOR-5296): a `/compact` the turn port started
 * joins the run feed as a message's turn does (`run-turn.ts`), so the run is
 * `started` at the turn's `turn_start` and `ended` when the run settles. The
 * dispatcher writes both; the computer face never reports them itself.
 * Like every start of a turn that has a run, it watches the turn's waits on
 * a person from `turn_start` until it settles (`person-wait.ts`).
 *
 * With no run id (a summary the agent asked for, scheduled by the dispatcher
 * itself) every call here does nothing.
 *
 * @module services/session/message-dispatcher/command-intent-run
 */
import { queueKeyOf } from '../resolution/session-key-registry.js';
import type { SessionStateProjector } from '../session-state-projector.js';
import { folderAgentField, holdRun, releaseRun } from '../turn-port/facts.js';
import { failureLine } from '../turn-port/failure-line.js';
import { watchPersonWaits } from './person-wait.js';
import { reportRun } from './run-feed.js';

/** What a command intent's run hears from its dispatch. */
export interface CommandIntentRun {
  /** The turn opened: the run is `started`. Absent when there is no run. */
  onTurnStart?: (seq: number) => void;
  /** The run settled, however it settled: an opened turn is `ended`. */
  settled(): void;
}

/**
 * The run a command intent dispatch writes, held by this process until it settles.
 *
 * @param runId - The port's run, when the port started the intent.
 * @param sessionId - The chat.
 * @param runtimeType - The runtime the intent runs on.
 * @param projector - The chat's projector, which says how the turn ended.
 */
export function commandIntentRun(
  runId: string | undefined,
  sessionId: string,
  runtimeType: string,
  projector: SessionStateProjector
): CommandIntentRun {
  if (runId === undefined) return { settled: () => {} };
  holdRun(runId);
  let opened = false;
  // Tells the run while its turn waits on a person (DOR-5602); stopped before the run ends.
  let stopWaits: (() => void) | undefined;
  return {
    onTurnStart: (seq) => {
      opened = true;
      reportRun({
        kind: 'started',
        runId,
        sessionId: queueKeyOf(sessionId),
        openedBy: 'caller',
        runtime: runtimeType,
        runtimeTurnRef: seq,
        ...folderAgentField(projector.cwd),
      });
      stopWaits = watchPersonWaits(runId, projector.sessionId);
    },
    settled: () => {
      stopWaits?.();
      stopWaits = undefined;
      releaseRun(runId);
      if (!opened) return;
      // The ending its `turn_end` recorded wins (`recordTurnEnd`); this is the settle's own.
      const status = projector.getStatus();
      const failed = status.lifecycle === 'error';
      const failure = failed ? failureLine(status.lastError) : undefined;
      reportRun({
        kind: 'ended',
        runId,
        ending: failed ? 'failed' : 'completed',
        ...(failure !== undefined ? { failure } : {}),
      });
    },
  };
}
