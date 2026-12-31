/**
 * Heartbeats at boot (spec `heartbeats` §3.6, PR 3 review A5): off is really
 * off — no beat timer, no outbox tick, no wake window — and turning it on and
 * off again follows the setting.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';

const config = vi.hoisted(() => ({
  enabled: false,
  listeners: [] as Array<(change: { sections: string[]; paths: string[] }) => void>,
}));

vi.mock('../../core/config-manager.js', () => ({
  configManager: {
    get: (key: string) =>
      key === 'heartbeats'
        ? { enabled: config.enabled }
        : { timezone: 'America/New_York', workingHours: null, away: null },
    onChange: (listener: (change: { sections: string[]; paths: string[] }) => void) => {
      config.listeners.push(listener);
      return () => undefined;
    },
  },
}));

const role = vi.hoisted(() => ({ value: 'computer' as 'computer' | 'hub' | 'agent-computer' }));
vi.mock('../../../lib/server-role.js', () => ({ currentServerRole: () => role.value }));

import { startHeartbeats, stopHeartbeats } from '../heartbeats-wiring.js';
import { wakeAgent } from '../event-wakes.js';
import { isBeatTurn, registerBeatTurn, resetBeatTurns } from '../beat-turns.js';
import type { SpaceTurnPort, TurnRun } from '../../runs/index.js';

/** A space face that hears nothing, for the cases about timers. */
const quietPort = {
  watch: () => () => undefined,
  liveRuns: () => [],
  list: () => [],
  registerSource: () => () => undefined,
} as unknown as SpaceTurnPort;

/** Tell the wiring the setting changed. */
function changed(): void {
  for (const listener of config.listeners)
    listener({ sections: ['heartbeats'], paths: ['heartbeats'] });
}

/** Let the runner's async start and stop settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

beforeEach(() => {
  vi.useFakeTimers();
  role.value = 'computer';
  config.enabled = false;
  config.listeners = [];
});

afterEach(() => {
  stopHeartbeats();
  resetBeatTurns();
  vi.useRealTimers();
});

describe('startHeartbeats', () => {
  it('arms nothing with heartbeats off, follows the switch on, and clears everything off again', async () => {
    const observe = vi.fn(() => () => undefined);
    const handle = startHeartbeats({
      origins: {},
      db: createTestDb(),
      meshCore: () => undefined,
      turnPort: () => quietPort,
      rooms: { postFromTool: vi.fn() } as never,
      roomAuthors: { resolveAgent: vi.fn() } as never,
      notifyDm: undefined,
      relay: () => undefined,
      todoPromises: { observe, list: () => [] } as never,
      turnMarks: { readOutsideWords: () => false, refused: () => {}, recordReadChats: () => {} },
    });
    await settle();
    expect(vi.getTimerCount()).toBe(0);
    // A promise coming due, or any other source's wake, reaches no hub while
    // off: no coalescing window opens.
    const due = (observe.mock.calls[0] as unknown as [(event: unknown) => void])[0];
    due({ type: 'todo.due', todoPromise: { id: 'c1', agentId: 'agent-juno' } });
    wakeAgent('agent-juno', { type: 'room-mention' });
    expect(vi.getTimerCount()).toBe(0);

    config.enabled = true;
    changed();
    await settle();
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    expect(handle.runner.armedTimers).toBeGreaterThan(0);

    config.enabled = false;
    changed();
    await settle();
    expect(vi.getTimerCount()).toBe(0);
    expect(handle.runner.armedTimers).toBe(0);
    // Turned off, the hub answers no source either.
    wakeAgent('agent-juno', { type: 'room-mention' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('arms nothing on an agent computer, even with heartbeats on (DOR-2940)', async () => {
    role.value = 'agent-computer';
    config.enabled = true;
    const handle = startHeartbeats({
      origins: {},
      db: createTestDb(),
      meshCore: () => undefined,
      turnPort: () => quietPort,
      rooms: { postFromTool: vi.fn() } as never,
      roomAuthors: { resolveAgent: vi.fn() } as never,
      notifyDm: undefined,
      relay: () => undefined,
      todoPromises: { observe: () => () => undefined, list: () => [] } as never,
      turnMarks: { readOutsideWords: () => false, refused: () => {}, recordReadChats: () => {} },
    });
    changed();
    await settle();
    expect(vi.getTimerCount()).toBe(0);
    expect(handle.runner.armedTimers).toBe(0);
  });

  it('refuses to start without the run record, rather than never ending a beat', () => {
    expect(() =>
      startHeartbeats({
        origins: {},
        db: createTestDb(),
        meshCore: () => undefined,
        turnPort: () => undefined,
        rooms: { postFromTool: vi.fn() } as never,
        roomAuthors: { resolveAgent: vi.fn() } as never,
        notifyDm: undefined,
        relay: () => undefined,
        todoPromises: { observe: () => () => undefined, list: () => [] } as never,
        turnMarks: { readOutsideWords: () => false, refused: () => {}, recordReadChats: () => {} },
      })
    ).toThrow(/run record/);
  });

  it("treats a turn started by another message in a beat chat as that message's, not the beat's", () => {
    // The space face's `watch`, heard as the run record moves.
    const hearers: Array<(run: TurnRun) => void> = [];
    const port = {
      watch: (hear: (run: TurnRun) => void) => {
        hearers.push(hear);
        return () => undefined;
      },
      liveRuns: () => [],
      list: () => [],
      registerSource: () => () => undefined,
    } as unknown as SpaceTurnPort;
    const moved = (run: Partial<TurnRun>): void => {
      const full = {
        sessionId: 'beat-chat',
        openedBy: 'caller',
        startedAt: null,
        deliveredAt: null,
        ...run,
      } as TurnRun;
      for (const hear of hearers) hear(full);
    };
    startHeartbeats({
      origins: {},
      db: createTestDb(),
      meshCore: () => undefined,
      turnPort: () => port,
      rooms: { postFromTool: vi.fn() } as never,
      roomAuthors: { resolveAgent: vi.fn() } as never,
      notifyDm: undefined,
      relay: () => undefined,
      todoPromises: { observe: () => () => undefined, list: () => [] } as never,
      turnMarks: { readOutsideWords: () => false, refused: () => {}, recordReadChats: () => {} },
    });
    // A beat names its run by its message id before it starts.
    registerBeatTurn('beat-chat', { agentId: 'agent-juno', beatId: 'b1', messageId: 'beat-msg' });
    moved({ id: 'beat-msg', status: 'running', startedAt: 'a', deliveredAt: 'a' });
    expect(isBeatTurn('beat-chat')).toBe(true);
    // A turn the agent opened by itself carried no message.
    moved({ id: 'wake', status: 'running', openedBy: 'runtime', startedAt: 'b', deliveredAt: 'b' });
    expect(isBeatTurn('beat-chat')).toBe(true);
    // A person's start a pause held: started, then back in line, words never delivered.
    moved({ id: 'person-msg', status: 'started', startedAt: 'c' });
    moved({ id: 'person-msg', status: 'queued', startedAt: 'c' });
    expect(isBeatTurn('beat-chat')).toBe(true);
    // Their words reach the agent: the turn is theirs.
    moved({ id: 'person-msg', status: 'running', startedAt: 'd', deliveredAt: 'd' });
    expect(isBeatTurn('beat-chat')).toBe(false);
  });

  it('re-arms only report timers when a person’s hours or away change, never timed beats', async () => {
    config.enabled = true;
    const manifest = { id: 'agent-juno', name: 'juno', runtime: 'claude-code' };
    const handle = startHeartbeats({
      origins: {},
      db: createTestDb(),
      meshCore: () =>
        ({
          list: () => [manifest],
          get: (id: string) => (id === manifest.id ? manifest : undefined),
          getProjectPath: () => '/agents/juno',
          getByPath: () => manifest,
        }) as never,
      turnPort: () => quietPort,
      rooms: { postFromTool: vi.fn() } as never,
      roomAuthors: { resolveAgent: vi.fn() } as never,
      notifyDm: undefined,
      relay: () => undefined,
      todoPromises: { observe: vi.fn(() => () => undefined), list: () => [] } as never,
      turnMarks: { readOutsideWords: () => false, refused: () => {}, recordReadChats: () => {} },
    });
    await settle();
    const beats = vi.spyOn(handle.runner, 'refreshAgent');
    const reports = vi.spyOn(handle.runner, 'refreshReport');
    for (const listener of config.listeners)
      listener({ sections: ['profile'], paths: ['profile.away'] });
    await settle();
    expect(reports).toHaveBeenCalledWith('agent-juno');
    expect(beats).not.toHaveBeenCalled();
  });
});
