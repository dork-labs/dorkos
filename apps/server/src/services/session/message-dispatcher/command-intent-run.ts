/**
 * A command intent's run (W9, DOR-5296): a `/compact` the turn port started
 * joins the run feed as a message's turn does (`run-turn.ts`), so the run is
 * `started` at the turn's `turn_start` and `ended` when the run settles. The
 * dispatcher writes both; the computer face never reports them itself.
 * Like every start of a turn that has a run, it watches the turn's waits on
 * a person from `turn_start` until it settles (`person-wait.ts`).
 *
 * A summary the agent asked for, scheduled by the dispatcher itself, comes with
 * no run id: it gets its own run here, accepted as a message's is, because no
 * turn runs without a run record and its rules object (Security's condition
 * C3). When the record refuses one, every call here does nothing, and the
 * registration seam refuses the turn.
 *
 * @module services/session/message-dispatcher/command-intent-run
 */
import { queueKeyOf } from '../resolution/session-key-registry.js';
import type { SessionStateProjector } from '../session-state-projector.js';
import { folderAgentField, holdRun, releaseRun } from '../turn-port/facts.js';
import { failureLine } from '../turn-port/failure-line.js';
import { watchPersonWaits } from './person-wait.js';
import { acceptRun, reportRun, reportStart, startNotSaved } from './run-feed.js';

/** What a command intent's run hears from its dispatch. */
export interface CommandIntentRun {
  /** The run the intent's turn belongs to, which its send carries. Absent when there is none. */
  runId?: string;
  /** The turn opened: the run is `started`. Absent when there is no run. */
  onTurnStart?: (seq: number) => void;
  /** The run settled, however it settled: an opened turn is `ended`. */
  settled(): void;
}

/**
 * The run a command intent dispatch writes, held by this process until it settles.
 *
 * @param portRunId - The port's run, when the port started the intent; otherwise one is accepted.
 * @param sessionId - The chat.
 * @param runtimeType - The runtime the intent runs on.
 * @param projector - The chat's projector, which says how the turn ended.
 */
export function commandIntentRun(
  portRunId: string | undefined,
  sessionId: string,
  runtimeType: string,
  projector: SessionStateProjector
): CommandIntentRun {
  const runId = portRunId ?? acceptRun({ sessionId, turn: {} }, undefined);
  if (runId === undefined) return { settled: () => {} };
  holdRun(runId);
  let opened = false;
  // Tells the run while its turn waits on a person (DOR-5602); stopped before the run ends.
  let stopWaits: (() => void) | undefined;
  return {
    runId,
    onTurnStart: (seq) => {
      try {
        reportStart({
          kind: 'started',
          runId,
          sessionId: queueKeyOf(sessionId),
          openedBy: 'caller',
          runtime: runtimeType,
          runtimeTurnRef: seq,
          ...folderAgentField(projector.cwd),
        });
      } catch (err) {
        startNotSaved(runId);
        throw err;
      }
      opened = true;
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
