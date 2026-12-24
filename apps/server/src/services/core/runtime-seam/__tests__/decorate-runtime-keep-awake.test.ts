/**
 * Keep-awake and the pause hold, wired together the way every registered
 * runtime is: a paused agent's self-started turn and leftover background work
 * keep nothing awake. Fails if `decorateRuntime` stops handing keep-awake the
 * pause probe.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { decorateRuntime } from '../decorate-runtime.js';
import { keepAwakeService } from '../../keep-awake/keep-awake-service.js';
import { UNWIRED_AGENT_FACTS, type AgentHome } from '@dorkos/shared/agent-facts';
import { setSessionAgentFacts } from '../../../session/turn-port/agent-facts.js';
import { isSessionPaused } from '../../../session/turn-port/pause/hold-paused-turns.js';
import { fillPauseSet } from '../../../session/turn-port/pause/pause-set.js';
import { withTestRunIds } from '../../../../__tests__/setup/turn-rules-wiring.js';

const EVENT = { type: 'text_delta', data: { text: 'hi' } } as StreamEvent;

async function* events(n: number): AsyncGenerator<StreamEvent> {
  for (let i = 0; i < n; i++) yield EVENT;
}

const HOME = '/projects/agent-one';
const ENTRY = {
  agentId: 'agent-1',
  name: 'Agent',
  pausedAt: '2026-12-01T09:00:00.000Z',
  home: HOME,
};

/** Pause or lift the one agent on this computer's pause set. */
function setPaused(paused: boolean): void {
  fillPauseSet(paused ? [ENTRY] : []);
}

beforeEach(() => {
  setSessionAgentFacts({
    ...UNWIRED_AGENT_FACTS,
    home: (dir) =>
      dir === HOME ? { kind: 'home', home: HOME as AgentHome, via: 'exact' } : { kind: 'none' },
  });
});

/** A runtime with controllable background work and self-started turns. */
function fakeRuntime(type: string) {
  const state = { background: false };
  let listener: ((sessionId: string, events: AsyncIterable<StreamEvent>) => void) | null = null;
  const runtime = {
    type,
    sendMessage: () => events(1),
    isHelperWorking: () => false,
    holdsBackgroundWork: () => state.background,
    getSessionCwd: () => HOME,
    onRuntimeTurn: (l: (sessionId: string, events: AsyncIterable<StreamEvent>) => void) => {
      listener = l;
      return () => {};
    },
  } as unknown as AgentRuntime;
  return {
    runtime,
    state,
    startTurn: (sessionId: string, turn: AsyncIterable<StreamEvent>) => listener?.(sessionId, turn),
  };
}

const chats = () => keepAwakeService.status().working.chats;

afterEach(() => {
  fillPauseSet([]);
  setSessionAgentFacts(undefined);
});

describe('decorateRuntime: keep-awake and a paused agent', () => {
  it('holds nothing for a turn a paused agent starts on its own', async () => {
    setPaused(true);
    const { runtime, startTurn } = fakeRuntime('fake-seam-paused-late');
    const decorated = withTestRunIds(
      decorateRuntime(runtime, { storedPermissionModeOf: () => undefined })
    );
    const before = chats();
    const seen: number[] = [];
    let done!: Promise<void>;
    decorated.onRuntimeTurn!((_sessionId, turn) => {
      done = (async () => {
        for await (const _event of turn) seen.push(chats());
      })();
    });

    startTurn('s-paused', events(2));
    await done;
    expect(seen).toEqual([before, before]);
  });

  it('lets go of background work once its agent is paused', async () => {
    setPaused(false);
    const { runtime, state } = fakeRuntime('fake-seam-paused-background');
    const decorated = withTestRunIds(
      decorateRuntime(runtime, { storedPermissionModeOf: () => undefined })
    );
    const before = chats();
    state.background = true;

    for await (const _event of decorated.sendMessage('s-bg', 'hello')) {
      // drain
    }
    expect(chats()).toBe(before + 1);

    setPaused(true);
    keepAwakeService.sweepIdleTurns();
    expect(chats()).toBe(before);
  });
});

describe('isSessionPaused', () => {
  it('reads the computer’s pause set, and is false when nothing is paused', () => {
    const { runtime } = fakeRuntime('fake-is-paused');
    expect(isSessionPaused(runtime, 's1')).toBe(false);
    setPaused(true);
    expect(isSessionPaused(runtime, 's1')).toBe(true);
  });
});
