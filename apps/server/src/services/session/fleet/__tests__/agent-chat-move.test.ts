/**
 * An agent's chat whose account ran out moves by itself (the agent-teams lead
 * sat 87 hours on an out account): core's own `auto` plan for an unclaimed
 * agent chat left at `ask`, and a sweep that finds chats already waiting when
 * an account frees up or a setting changes. A person's own chat, a claimed
 * one, one that can only wait and one a person kept where it is never move.
 *
 * Real stores on a test database; the account pick is the one injected edge.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import type { LimitPlan } from '@dorkos/shared/schemas';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import { SessionLimitStore, setSessionLimitStore } from '../session-limit-store.js';
import { planNewLimit, readStoredLimit, writePlan } from '../limit-plans.js';
import {
  AGENT_MOVE_DELAY_MS,
  AGENT_MOVE_MAX_TRIES,
  installAgentLimitMoves,
  sweepAgentLimits,
} from '../auto-handoff.js';
import { cancelAutoContinue } from '../continue-service.js';
// Hands the computer a room seat's required launch, as each boot does.
import '../../../rooms/reseat/required-launch-store.js';

const NOW = new Date('2026-11-10T12:00:00.000Z');
const SINCE = '2026-11-10T11:59:00.000Z';
const RESETS = '2026-11-13T01:00:00.000Z';

let store: SessionLimitStore;
let uninstall: (() => void) | undefined;
/** What the injected pick answers; `null` when no account has room. */
let target: string | null;
const pickTarget = vi.fn(async () => target);

/** A Claude Code chat started by `origin`, out of usage on `acct-a`, planned. */
async function limitedChat(
  id: string,
  origin: string,
  plan: LimitPlan = { mode: 'ask' },
  when: { since?: string; resetsAt?: string | null } = {}
): Promise<void> {
  await runtimeRegistry.persistSessionRuntime(id, 'claude-code', { kind: origin } as never);
  store.upsert({
    sessionId: id,
    limit: {
      accountId: 'acct-a',
      window: 'seven_day',
      resetsAt: when.resetsAt === undefined ? RESETS : when.resetsAt,
      since: when.since ?? SINCE,
      plan,
      scope: 'account',
      state: 'limited',
    },
    scope: 'account',
    accountPath: '/accounts/acct-a',
    cwd: '/work/project',
  });
}

function planOf(id: string): LimitPlan | undefined {
  return readStoredLimit(id)?.limit.plan;
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  });
  vi.setSystemTime(NOW);
  const db = createTestDb();
  store = new SessionLimitStore(db, () => new Date());
  setSessionLimitStore(store);
  runtimeRegistry.setDb(db);
  runtimeRegistry.register(new FakeAgentRuntime('claude-code') as never);
  target = 'acct-b';
  pickTarget.mockClear();
});

afterEach(() => {
  uninstall?.();
  uninstall = undefined;
  setSessionLimitStore(undefined);
  vi.useRealTimers();
});

describe('an agent chat out of usage', () => {
  it('moves by itself: its ask plan becomes an automatic move to an account with room', async () => {
    uninstall = installAgentLimitMoves({ pickTarget });
    // The first sweep finds nothing, so only the new limit's own plan can move it.
    await sweepAgentLimits();
    await limitedChat('lead-1', 'agent-launch');
    await planNewLimit('lead-1', SINCE);
    await vi.waitFor(() => expect(planOf('lead-1')?.mode).toBe('auto'));
    const plan = planOf('lead-1') as Extract<LimitPlan, { mode: 'auto' }>;
    expect(plan.target).toBe('acct-b');
    // It fires after the countdown a person may cancel.
    const delay = Date.parse(plan.fireAt) - NOW.getTime();
    expect(delay).toBeGreaterThanOrEqual(AGENT_MOVE_DELAY_MS);
    expect(delay).toBeLessThan(AGENT_MOVE_DELAY_MS + 1_000);
  });

  it('already waiting before the move was on: the first sweep moves it', async () => {
    await limitedChat('lead-2', 'agent-launch');
    uninstall = installAgentLimitMoves({ pickTarget });
    await sweepAgentLimits();
    expect(planOf('lead-2')).toMatchObject({ mode: 'auto', target: 'acct-b' });
  });

  it('no account with room: it waits, and moves once a signal says one may have room', async () => {
    target = null;
    let signal: () => void = () => undefined;
    uninstall = installAgentLimitMoves({
      pickTarget,
      triggers: [
        (onChange) => {
          signal = onChange;
          return () => undefined;
        },
      ],
    });
    await limitedChat('lead-3', 'agent-launch');
    await planNewLimit('lead-3', SINCE);
    await sweepAgentLimits();
    expect(planOf('lead-3')).toEqual({ mode: 'ask' });

    target = 'acct-c';
    signal();
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() =>
      expect(planOf('lead-3')).toMatchObject({ mode: 'auto', target: 'acct-c' })
    );
  });

  it('with nothing signalling, the periodic look finds the room', async () => {
    target = null;
    uninstall = installAgentLimitMoves({ pickTarget, sweepMs: 5 * 60_000 });
    await limitedChat('lead-4', 'agent-launch');
    await sweepAgentLimits();
    expect(planOf('lead-4')).toEqual({ mode: 'ask' });

    target = 'acct-b';
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await vi.waitFor(() => expect(planOf('lead-4')).toMatchObject({ mode: 'auto' }));
  });

  it('a move that failed is tried again by a later sweep, at most a few times', async () => {
    uninstall = installAgentLimitMoves({ pickTarget });
    await limitedChat('lead-5', 'agent-launch');
    await sweepAgentLimits();
    for (let i = 1; i <= AGENT_MOVE_MAX_TRIES + 1; i++) {
      // The fire failed (a full launch cap, say): the handoff wrote `ask` again.
      const stored = readStoredLimit('lead-5')!;
      if (stored.limit.plan.mode === 'auto') await writePlan(stored, { mode: 'ask' });
      // Not at once: the failure's own `ask` starts no new try.
      await vi.advanceTimersByTimeAsync(0);
      expect(planOf('lead-5')).toEqual({ mode: 'ask' });
      await sweepAgentLimits();
    }
    expect(pickTarget).toHaveBeenCalledTimes(AGENT_MOVE_MAX_TRIES);
    expect(planOf('lead-5')).toEqual({ mode: 'ask' });
  });
});

describe('chats that never move by themselves', () => {
  it.each([
    ['a person’s own chat', 'interactive', { mode: 'ask' } as LimitPlan],
    ['a chat from the web', 'session-relay', { mode: 'ask' } as LimitPlan],
    ['a chat that can only wait', 'agent-launch', { mode: 'ask', carryOver: false } as LimitPlan],
    [
      'a chat waiting for its reset',
      'agent-launch',
      { mode: 'waiting', resumeAt: RESETS, autoResume: true } as LimitPlan,
    ],
  ])('%s stays where it is', async (_name, origin, plan) => {
    await limitedChat('chat-1', origin, plan);
    uninstall = installAgentLimitMoves({ pickTarget });
    await sweepAgentLimits();
    expect(planOf('chat-1')).toEqual(plan);
    expect(pickTarget).not.toHaveBeenCalled();
  });

  it('a chat a mini app claimed is the mini app’s to move', async () => {
    await limitedChat('flow-1', 'agent-launch');
    store.update('flow-1', SINCE, { claimedBy: 'flow' });
    uninstall = installAgentLimitMoves({ pickTarget });
    await sweepAgentLimits();
    expect(planOf('flow-1')).toEqual({ mode: 'ask' });
  });

  it('a chat whose move a person cancelled stays where it is, across a restart', async () => {
    await limitedChat('lead-6', 'agent-launch');
    uninstall = installAgentLimitMoves({ pickTarget });
    await sweepAgentLimits();
    expect(planOf('lead-6')?.mode).toBe('auto');
    await cancelAutoContinue('lead-6');
    await sweepAgentLimits();
    expect(planOf('lead-6')).toMatchObject({ mode: 'ask' });
    // A restart forgets everything held in memory; the person's choice is on the plan.
    uninstall();
    uninstall = installAgentLimitMoves({ pickTarget });
    await sweepAgentLimits();
    expect(planOf('lead-6')).toMatchObject({ mode: 'ask' });
    expect(pickTarget).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['its reset has passed', { resetsAt: '2026-11-10T06:00:00.000Z' }],
    ['it ran out more than a week ago', { since: '2026-11-02T11:00:00.000Z', resetsAt: null }],
  ])('a stale limit stays where it is: %s', async (_name, when) => {
    await limitedChat('old-1', 'agent-launch', { mode: 'ask' }, when);
    uninstall = installAgentLimitMoves({ pickTarget });
    await sweepAgentLimits();
    expect(planOf('old-1')).toEqual({ mode: 'ask' });
    expect(pickTarget).not.toHaveBeenCalled();
  });
});

describe('a chat that already moved once', () => {
  /** `from` ran out and its work went on in `to`, a carry-over chat that is now out too. */
  async function movedOnce(from: string, fromOrigin: string, to: string): Promise<void> {
    await limitedChat(from, fromOrigin);
    store.update(from, SINCE, { plan: { mode: 'continued', sessionId: to, accountId: 'acct-b' } });
    await limitedChat(to, 'account-handoff');
  }

  it('a person’s chat, already moved once, stays', async () => {
    await movedOnce('person-1', 'interactive', 'carried-1');
    uninstall = installAgentLimitMoves({ pickTarget });
    await sweepAgentLimits();
    expect(planOf('carried-1')).toEqual({ mode: 'ask' });
    expect(pickTarget).not.toHaveBeenCalled();
  });

  it('control: an agent’s chat, already moved once, moves again', async () => {
    await movedOnce('agent-1', 'agent-launch', 'carried-2');
    uninstall = installAgentLimitMoves({ pickTarget });
    await sweepAgentLimits();
    expect(planOf('carried-2')).toMatchObject({ mode: 'auto', target: 'acct-b' });
  });

  it('a carry-over whose first chat is unknown stays', async () => {
    await limitedChat('carried-3', 'account-handoff');
    uninstall = installAgentLimitMoves({ pickTarget });
    await sweepAgentLimits();
    expect(planOf('carried-3')).toEqual({ mode: 'ask' });
  });
});
