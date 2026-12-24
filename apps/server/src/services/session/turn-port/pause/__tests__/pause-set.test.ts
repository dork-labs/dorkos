/**
 * The computer's pause set (spec `computer-side-starts-alone` §5.6): filled
 * from the space at boot, held by `pause`, lifted only by `resume`, a turn's
 * agent read only through the facts port's `home(folder)`, and its answer
 * keyed only by what this computer holds (Security conditions 2 and 5).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  UNWIRED_AGENT_FACTS,
  type AgentHome,
  type HomeResolution,
} from '@dorkos/shared/agent-facts';
import { setSessionAgentFacts } from '../../agent-facts.js';
import { trackTurn } from '../live-turns.js';
import {
  fillPauseSet,
  pausedAgentOfSessionHere,
  pausedAgentOfTurnHere,
  pauseHere,
  resumeHere,
  type PauseEntry,
} from '../pause-set.js';

const SCOUT: PauseEntry = {
  agentId: '01SCOUTAGENTULID0000000000',
  name: 'Scout',
  pausedAt: '2026-12-01T09:00:00.000Z',
  home: '/projects/scout',
};
const OTHER_HOME = '/projects/other';

/** A facts port that knows two homes, refuses one folder and throws on another. */
function facts(dir: string | undefined, forAgent?: string): HomeResolution {
  const where = forAgent ?? dir;
  if (where === '/projects/shared') return { kind: 'refused', reason: 'not-the-turns-agent' };
  if (where === '/projects/broken') throw new Error('the registry is unreadable');
  if (where?.startsWith(SCOUT.home) || where?.startsWith(OTHER_HOME)) {
    const home = (where.startsWith(SCOUT.home) ? SCOUT.home : OTHER_HOME) as AgentHome;
    return { kind: 'home', home, via: 'exact' };
  }
  return { kind: 'none' };
}

beforeEach(() => {
  fillPauseSet([]);
  setSessionAgentFacts({ ...UNWIRED_AGENT_FACTS, home: facts });
});

afterEach(() => setSessionAgentFacts(undefined));

const noRuns = { holds: () => false, stop: () => undefined };

describe('the computer’s pause set', () => {
  it('holds what boot filled it with, matched by the facts port’s home, before anything runs', () => {
    fillPauseSet([SCOUT]);
    expect(pausedAgentOfTurnHere({ cwd: '/projects/scout/worktree' })).toEqual({
      id: SCOUT.agentId,
      name: 'Scout',
      pausedAt: SCOUT.pausedAt,
    });
    expect(pausedAgentOfTurnHere({ cwd: OTHER_HOME })).toBeUndefined();
    expect(pausedAgentOfTurnHere({ cwd: '/tmp/notes' })).toBeUndefined();
  });

  it('holds a turn whose agent the facts port refuses to name or cannot answer for', () => {
    fillPauseSet([SCOUT]);
    expect(pausedAgentOfTurnHere({ cwd: '/projects/shared' })).toEqual({
      id: '',
      name: 'This agent',
    });
    expect(pausedAgentOfTurnHere({ cwd: '/projects/broken' })).toEqual({
      id: '',
      name: 'This agent',
    });
    // With nothing paused, nothing is asked and nothing is held.
    fillPauseSet([]);
    expect(pausedAgentOfTurnHere({ cwd: '/projects/broken' })).toBeUndefined();
  });

  it('finds a session dispatched as the agent from another folder by the home it last ran as', () => {
    const forget = trackTurn({
      sessionId: 'chat-made-up-1',
      opts: { cwd: '/tmp/elsewhere', forAgent: SCOUT.home },
      interrupt: async () => ({ outcome: 'acked' }),
    });
    forget();
    fillPauseSet([SCOUT]);
    expect(pausedAgentOfSessionHere('chat-made-up-1', () => '/tmp/elsewhere')?.id).toBe(
      SCOUT.agentId
    );
  });

  it('pause stops the named runs it holds and the agent’s running turns, and only resume lifts it', async () => {
    const interrupted: string[] = [];
    const forgetMine = trackTurn({
      sessionId: 'chat-made-up-2',
      opts: { cwd: SCOUT.home },
      interrupt: async () => (interrupted.push('mine'), { outcome: 'acked' }),
    });
    const forgetTheirs = trackTurn({
      sessionId: 'chat-made-up-3',
      opts: { cwd: OTHER_HOME },
      interrupt: async () => (interrupted.push('theirs'), { outcome: 'acked' }),
    });
    const stopped: string[] = [];
    const answer = await pauseHere(SCOUT, ['run-held', 'run-elsewhere'], {
      holds: (runId) => runId === 'run-held',
      stop: async (runId) => {
        stopped.push(runId);
        return { outcome: 'acked', runtime: 'test-mode' };
      },
    });
    expect(stopped).toEqual(['run-held']);
    expect(interrupted).toEqual(['mine']);
    expect(answer).toEqual({
      runs: [{ runId: 'run-held', outcome: 'acked' }],
      chats: ['chat-made-up-2'],
    });
    expect(pausedAgentOfTurnHere({ cwd: SCOUT.home })?.id).toBe(SCOUT.agentId);
    resumeHere(SCOUT.agentId);
    expect(pausedAgentOfTurnHere({ cwd: SCOUT.home })).toBeUndefined();
    forgetMine();
    forgetTheirs();
  });

  it('a stop that throws answers failed', async () => {
    const answer = await pauseHere(SCOUT, ['run-held'], {
      ...noRuns,
      holds: () => true,
      stop: () => Promise.reject(new Error('runtime gone')),
    });
    expect(answer.runs).toEqual([{ runId: 'run-held', outcome: 'failed' }]);
  });
});
