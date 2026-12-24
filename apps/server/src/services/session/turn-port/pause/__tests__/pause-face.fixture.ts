/**
 * A computer for tests that pause an agent through the space's pause service
 * and expect this computer to hold it (spec `computer-side-starts-alone` §5.6):
 * the face's `pause` and `resume` over the real pause set, the facts port's
 * `home(folder)` over the agent-home registry the test set, and the space
 * stamping each `turn_held` record, as startup wires them.
 */
import { afterEach, beforeEach } from 'vitest';
import type { LiveSessionRef } from '@dorkos/shared/agent-runtime';
import { resolveAgentHome } from '../../../../core/agent-identity/agent-home.js';
import { agentPause } from '../../../../mesh/pause/agent-pause.js';
import { sessionAgentFacts, setSessionAgentFacts } from '../../agent-facts.js';
import { setComputerTurnPort, type ComputerTurnPort } from '../../computer-face.js';
import { fillPauseSet, pauseHere, resumeHere } from '../pause-set.js';
import { setTurnHeldSink } from '../turn-held.js';

/**
 * Wire this process's computer to hold pauses, and return the undo.
 *
 * @param face - Extra face members the test needs, if any.
 */
export function holdPausesOnThisComputer(face: Partial<ComputerTurnPort> = {}): () => void {
  const facts = sessionAgentFacts();
  setSessionAgentFacts({ ...facts, home: (dir, forAgent) => resolveAgentHome(dir, forAgent) });
  setComputerTurnPort({
    pause: (pause, runIds) =>
      pauseHere(pause, runIds, { holds: () => false, stop: () => undefined }),
    resume: resumeHere,
    ...face,
  } as ComputerTurnPort);
  setTurnHeldSink((held) => agentPause()?.recordHeldFromComputer(held));
  return () => {
    fillPauseSet([]);
    setComputerTurnPort(undefined);
    setSessionAgentFacts(facts);
    setTurnHeldSink(undefined);
  };
}

/** {@link holdPausesOnThisComputer} around every test of the file that calls this. */
export function useHoldPausesOnThisComputer(): void {
  let undo: (() => void) | undefined;
  beforeEach(() => {
    undo = holdPausesOnThisComputer();
  });
  afterEach(() => undo?.());
}

/**
 * Answer the facts port's `home` for real only on the calls `real` picks, and
 * "no agent" otherwise: a pause check that misses, as a race would.
 *
 * @param real - Picks the calls answered for real, by their count from one.
 */
export function answerHomes(real: (call: number) => boolean): void {
  const facts = sessionAgentFacts();
  let calls = 0;
  setSessionAgentFacts({
    ...facts,
    home: (dir, forAgent) =>
      real((calls += 1)) ? facts.home(dir, forAgent) : { kind: 'none' as const },
  });
}

/**
 * Whether one of a runtime's `endSessionsWhere` calls ended exactly this
 * session by its id, wherever it stands, and not another session in the home.
 *
 * @param calls - The runtime's recorded `endSessionsWhere` calls.
 * @param sessionId - The session.
 * @param home - The agent's home.
 */
export function endedOnly(
  calls: readonly (readonly unknown[])[],
  sessionId: string,
  home: string
): boolean {
  return calls.some((call) => {
    const picks = call[0] as (session: LiveSessionRef) => boolean;
    return (
      picks({ sessionId, cwd: '/elsewhere' }) && !picks({ sessionId: 'another-chat', cwd: home })
    );
  });
}
