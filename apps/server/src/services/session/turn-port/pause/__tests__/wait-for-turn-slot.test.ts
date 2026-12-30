/**
 * Every turn has its agent program before anything else about it is decided.
 * A runtime with a line for its programs is asked for one first; the pause, the
 * level and the launch come after, at what they are by then.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { TurnSlotAsk } from '@dorkos/shared/dispatch-hold';
import type { StreamEvent } from '@dorkos/shared/types';
import { SLOT_WAIT_STATUS } from '@dorkos/shared/schemas';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { testRunOpts } from '../../../../../__tests__/setup/turn-rules-wiring.js';
import { SESSIONS } from '../../../../../config/constants.js';
import { UNWIRED_AGENT_FACTS, type AgentHome } from '@dorkos/shared/agent-facts';
import { setSessionAgentFacts } from '../../agent-facts.js';
import { fillPauseSet } from '../pause-set.js';
import { waitForTurnSlot } from '../wait-for-turn-slot.js';
import { decorateRuntime } from '../../../../core/runtime-seam/decorate-runtime.js';

const CHAT = 'chat-door';

let inner: FakeAgentRuntime;
let asks: TurnSlotAsk[];
let released: number;
let cancelled: number;
let free: boolean;

beforeEach(() => {
  vi.useFakeTimers();
  asks = [];
  released = 0;
  cancelled = 0;
  free = false;
  inner = new FakeAgentRuntime('door-demo').withScenarios([answer, answer]);
  inner.getInternalSessionId.mockReturnValue(undefined);
  (inner as AgentRuntime).claimTurnSlot = (_chat, ask) => {
    if (free) return { ready: true, release: () => void (released += 1) };
    asks.push(ask);
    return { ready: false, cancel: () => void (cancelled += 1) };
  };
});

afterEach(() => vi.useRealTimers());

async function* answer(): AsyncGenerator<StreamEvent> {
  yield { type: 'text_delta', data: { text: 'reply' } };
  yield { type: 'done', data: {} };
}

/** Run a turn to its end, collecting what it says. */
function start(runtime: AgentRuntime, opts?: MessageOpts) {
  const events: StreamEvent[] = [];
  const over = (async () => {
    for await (const event of runtime.sendMessage(CHAT, 'hello', testRunOpts(opts)))
      events.push(event);
  })();
  return { events, over };
}

const give = () => asks[0]!.onAnswer(() => void (released += 1));
const flush = () => vi.advanceTimersByTimeAsync(0);

describe('a turn that finds every agent program busy', () => {
  it('asks the runtime nothing until it has one, and keeps it until the turn ends', async () => {
    const turn = start(waitForTurnSlot(inner), { unattended: true });
    await flush();
    expect(inner.sendMessage).not.toHaveBeenCalled();
    expect(turn.events).toEqual([
      expect.objectContaining({
        type: 'system_status',
        data: expect.objectContaining({ status: SLOT_WAIT_STATUS, reason: 'claude_agents_full' }),
      }),
    ]);
    expect(asks[0]!.turn).toMatchObject({ unattended: true });
    expect(asks[0]!.until - asks[0]!.since).toBe(SESSIONS.WARM_SLOT_WAIT_MS);

    // It says so again, so nothing takes the wait for a stall.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(turn.events).toHaveLength(2);
    expect(released).toBe(0);
    give();
    await turn.over;
    expect(inner.sendMessage).toHaveBeenCalledTimes(1);
    expect(turn.events.at(-1)?.type).toBe('done');
    expect(released).toBe(1);
  });

  it('ends on a Stop, with nothing started', async () => {
    const runtime = waitForTurnSlot(inner);
    const turn = start(runtime);
    await flush();
    await expect(runtime.interruptQuery(CHAT)).resolves.toMatchObject({ outcome: 'acked' });
    await turn.over;
    expect(inner.sendMessage).not.toHaveBeenCalled();
    expect(inner.interruptQuery).not.toHaveBeenCalled();
    expect(turn.events.at(-1)?.type).toBe('done');
    expect(cancelled).toBe(1);
  });

  it('says it did not start when none came free in time', async () => {
    const turn = start(waitForTurnSlot(inner));
    await flush();
    asks[0]!.onAnswer(undefined);
    await turn.over;
    expect(inner.sendMessage).not.toHaveBeenCalled();
    expect(JSON.stringify(turn.events)).toContain('Every agent here stayed busy too long');
  });

  it('starts nothing and keeps nothing when a Stop meets the program it waited for', async () => {
    const runtime = waitForTurnSlot(inner);
    const turn = start(runtime);
    await flush();
    // Both land before the turn hears of either.
    give();
    void runtime.interruptQuery(CHAT);
    await turn.over;
    expect(inner.sendMessage).not.toHaveBeenCalled();
    expect(released).toBe(1);
  });

  it('gives its place up when its reader leaves', async () => {
    const reader = waitForTurnSlot(inner).sendMessage(CHAT, 'hello', testRunOpts());
    const waiting = reader.next();
    await flush();
    await waiting;
    await reader.return(undefined);
    expect(cancelled).toBe(1);
    // A program handed over at that same moment goes back.
    give();
    await flush();
    expect(released).toBe(1);
  });

  it('refuses a note for a chat with no program, and starts none for it', async () => {
    const runtime = waitForTurnSlot(inner);
    const note = { mode: 'stage', messageId: 'note-1' } as const;
    const refused = runtime.deliverIntoTurn!(CHAT, 'a note', note);
    // One real try, which may close an idle program, and no wait after it.
    expect(asks[0]!.until).toBe(asks[0]!.since);
    asks[0]!.onAnswer(undefined);
    await expect(refused).resolves.toMatchObject({ delivered: false, reason: 'no-free-program' });
    expect(inner.deliverIntoTurn).not.toHaveBeenCalled();
    free = true;
    await runtime.deliverIntoTurn!(CHAT, 'a note', note);
    expect(inner.deliverIntoTurn).toHaveBeenCalledTimes(1);
    expect(released).toBe(1);
  });
});

describe('a turn through the whole seam', () => {
  const HOME = '/projects/scout' as AgentHome;
  const pause = () =>
    fillPauseSet([
      { agentId: 'agent-scout', name: 'Scout', pausedAt: '2026-12-01T09:00:00.000Z', home: HOME },
    ]);

  beforeEach(() =>
    setSessionAgentFacts({
      ...UNWIRED_AGENT_FACTS,
      home: () => ({ kind: 'home', home: HOME, via: 'exact' }),
    })
  );
  afterEach(() => {
    fillPauseSet([]);
    setSessionAgentFacts(undefined);
  });

  it('is held for an agent paused in the wait', async () => {
    const turn = start(decorateRuntime(inner, { storedPermissionModeOf: () => 'default' }), {
      cwd: HOME,
    });
    const refused = expect(turn.over).rejects.toThrow('Scout');
    await flush();
    pause();
    give();
    await refused;
    expect(inner.sendMessage).not.toHaveBeenCalled();
    expect(released).toBe(1);
  });

  it('is held at once for an agent paused already, without waiting for a program', async () => {
    pause();
    const turn = start(decorateRuntime(inner, { storedPermissionModeOf: () => 'default' }), {
      cwd: HOME,
    });
    await expect(turn.over).rejects.toThrow('Scout');
    expect(asks).toEqual([]);
  });

  it.each([
    ['default', 'bypassPermissions'],
    ['bypassPermissions', 'default'],
  ] as const)(
    'runs at the level its chat has once the wait is over (%s to %s)',
    async (was, now) => {
      let stored: string = was;
      const read = vi.fn(() => stored);
      const turn = start(decorateRuntime(inner, { storedPermissionModeOf: read }));
      await flush();
      expect(read).not.toHaveBeenCalled();
      stored = now;
      give();
      await turn.over;
      expect(read).toHaveBeenCalled();
      expect(read.mock.results.every((result) => result.value === now)).toBe(true);
      expect(inner.sendMessage).toHaveBeenCalledTimes(1);
    }
  );
});
