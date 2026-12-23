/**
 * The computer's pause set (spec `computer-side-starts-alone` §5.6): filled
 * from the space at boot, held by `pause`, lifted only by `resume`, and its
 * answer keyed only by runs this computer holds (Security conditions 2 and 5).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { fillPauseSet, isAgentPausedHere, pauseHere, resumeHere } from '../pause-set.js';

const SCOUT = '01SCOUTAGENTULID0000000000';
const OTHER = '01OTHERAGENTULID0000000000';

beforeEach(() => fillPauseSet([]));

describe('the computer’s pause set', () => {
  it('holds what boot filled it with, before anything else runs', () => {
    fillPauseSet([SCOUT]);
    expect(isAgentPausedHere(SCOUT)).toBe(true);
    expect(isAgentPausedHere(OTHER)).toBe(false);
    expect(isAgentPausedHere(undefined)).toBe(false);
  });

  it('pause holds the agent and stops only the named runs it holds', async () => {
    const stopped: string[] = [];
    const answer = await pauseHere(SCOUT, ['run-held', 'run-elsewhere'], {
      holds: (runId) => runId === 'run-held',
      stop: async (runId) => {
        stopped.push(runId);
        return { outcome: 'acked', runtime: 'test-mode' };
      },
    });
    expect(isAgentPausedHere(SCOUT)).toBe(true);
    expect(stopped).toEqual(['run-held']);
    expect(answer).toEqual({ agentId: SCOUT, runs: [{ runId: 'run-held', outcome: 'acked' }] });
  });

  it('a stop that throws answers failed, and only resume lifts the hold', async () => {
    const answer = await pauseHere(SCOUT, ['run-held'], {
      holds: () => true,
      stop: () => Promise.reject(new Error('runtime gone')),
    });
    expect(answer.runs).toEqual([{ runId: 'run-held', outcome: 'failed' }]);
    resumeHere(SCOUT);
    expect(isAgentPausedHere(SCOUT)).toBe(false);
  });
});
