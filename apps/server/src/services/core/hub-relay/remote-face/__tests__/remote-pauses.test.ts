/**
 * An agent's pause and resume on its computer, and the config notice (spec
 * `space-computer-contract` §5.8, §5.6; W19).
 *
 * - **G7:** a pause the computer does not acknowledge stops the agent's runs
 *   there after 5 seconds, and marks the computer unhealthy at the copy's end;
 *   an answer clears it. A pause the channel never carried stops nothing.
 * - **D11:** a pause or a config view sent before a drop is sent again,
 *   byte for byte, when the computer is back.
 * - **Restart:** a home that just started sends every placed agent its state,
 *   and counts the computer settled only once each is acknowledged.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RelayError } from '@dorkos/shared/session-relay';
import type { ComputerConfigView } from '@dorkos/shared/wire/pause-config';
import type { RulesChannel } from '../../rules-copy/home-rules.js';
import { RemoteConfig } from '../remote-config.js';
import { RemotePauses, type RemotePausesDeps } from '../remote-pauses.js';

const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const OTHER = '01HZY8X3K7Q4M2N6P9R5T1V0WC';
const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB01';
const HOME_BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB09';
const NEXT_BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB02';
const DROPPED: RelayError = { status: 503, code: 'internal', message: 'Not connected.' };
const REFUSED: RelayError = { status: 501, code: 'needs_update', message: 'Not understood.' };

/** What the fake computer does with a request: answer it, leave it open, drop it, or refuse it. */
type Reply = 'answer' | 'silent' | 'drop' | 'refuse';

/** The computer's end of the control lane: each request it got. */
function computerEnd(reply: () => Reply) {
  const got: { op: string; [key: string]: unknown }[] = [];
  const channel: RulesChannel = {
    computerId: 'computer-1',
    sendControl: async (_features, encode, parse) => {
      const frame = JSON.parse(encode('c1')!) as { request: { op: string; [k: string]: unknown } };
      got.push(frame.request);
      const how = reply();
      if (how === 'drop') return { ok: false, error: DROPPED };
      if (how === 'refuse') return { ok: false, error: REFUSED };
      if (how === 'silent') return new Promise(() => {});
      const request = frame.request;
      const body =
        request.op === 'config.changed'
          ? { version: request.version }
          : { agentId: request.agentId, paused: request.op === 'agent.pause' };
      return { ok: true, body: parse(body) };
    },
  };
  return { channel, got };
}

function pausesOver(channel: RulesChannel | null, overrides: Partial<RemotePausesDeps> = {}) {
  const deps = {
    homeBootId: HOME_BOOT,
    channel: vi.fn(() => channel),
    computerOf: vi.fn(() => 'computer-1'),
    placedOn: vi.fn(() => [AGENT]),
    isPaused: vi.fn<(agentId: string) => boolean | undefined>(() => true),
    copyEnds: vi.fn(() => 60_000),
    unacknowledged: vi.fn(),
    unhealthy: vi.fn(),
    answered: vi.fn(),
    steady: () => 0,
    ...overrides,
  };
  return { deps, pauses: new RemotePauses(deps) };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('a pause the computer does not acknowledge (G7)', () => {
  it('stops the agent’s runs there after 5 seconds, and marks the computer at the copy’s end', async () => {
    const { channel } = computerEnd(() => 'silent');
    const { deps, pauses } = pausesOver(channel);
    void pauses.changed(AGENT, true);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(deps.unacknowledged).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(deps.unacknowledged).toHaveBeenCalledWith('computer-1', AGENT);
    expect(deps.unhealthy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(55_000);
    expect(deps.unhealthy).toHaveBeenCalledWith('computer-1', AGENT);
  });

  it('keeps both clocks running on a refusal the computer sends back', async () => {
    const { channel } = computerEnd(() => 'refuse');
    const { deps, pauses } = pausesOver(channel);
    await pauses.changed(AGENT, true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(deps.unacknowledged).toHaveBeenCalledWith('computer-1', AGENT);
    expect(deps.unhealthy).toHaveBeenCalledWith('computer-1', AGENT);
  });

  it('marks a computer that keeps sending statuses, at the first copy’s end, and stops once', async () => {
    const { channel } = computerEnd(() => 'silent');
    let now = 0;
    // Each status renews the copy: its end moves on, the pause's deadline does not.
    const { deps, pauses } = pausesOver(channel, {
      steady: () => now,
      copyEnds: () => now + 60_000,
    });
    void pauses.changed(AGENT, true);
    for (let status = 0; status < 3; status += 1) {
      await vi.advanceTimersByTimeAsync(20_000);
      now += 20_000;
      void pauses.statusApplied('computer-1', BOOT);
    }
    expect(deps.unhealthy).toHaveBeenCalledTimes(1);
    expect(deps.unacknowledged).toHaveBeenCalledTimes(1);
  });

  it('stops nothing and marks nothing once the computer answers', async () => {
    const { channel } = computerEnd(() => 'answer');
    const { deps, pauses } = pausesOver(channel);
    await pauses.changed(AGENT, true);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(deps.unacknowledged).not.toHaveBeenCalled();
    expect(deps.unhealthy).not.toHaveBeenCalled();
    expect(deps.answered).toHaveBeenCalledWith('computer-1');
  });

  it('stops nothing for a pause the channel never carried, and a resume never stops', async () => {
    const dropped = computerEnd(() => 'drop');
    const first = pausesOver(dropped.channel);
    await first.pauses.changed(AGENT, true);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(first.deps.unacknowledged).not.toHaveBeenCalled();
    const silent = computerEnd(() => 'silent');
    const second = pausesOver(silent.channel, { isPaused: () => false });
    void second.pauses.changed(AGENT, false);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(second.deps.unacknowledged).not.toHaveBeenCalled();
  });
});

describe('a drop after the pause is sent (D11)', () => {
  it('sends the same pause again when the computer is back, with the same order', async () => {
    let reply: Reply = 'drop';
    const { channel, got } = computerEnd(() => reply);
    const { pauses } = pausesOver(channel);
    await pauses.changed(AGENT, true);
    reply = 'answer';
    await pauses.statusApplied('computer-1', BOOT);
    expect(got).toHaveLength(2);
    expect(got[1]).toEqual(got[0]);
    expect(pauses.settled('computer-1')).toBe(true);
    await pauses.statusApplied('computer-1', BOOT);
    expect(got).toHaveLength(2);
  });

  it('sends only the newest of a pause and a resume', async () => {
    let reply: Reply = 'drop';
    const { channel, got } = computerEnd(() => reply);
    let paused = true;
    const { pauses } = pausesOver(channel, { isPaused: () => paused });
    await pauses.changed(AGENT, true);
    paused = false;
    await pauses.changed(AGENT, false);
    reply = 'answer';
    await pauses.statusApplied('computer-1', BOOT);
    expect(got.map((r) => r.op)).toEqual(['agent.pause', 'agent.resume', 'agent.resume']);
    expect((got[2]!.orderId as string) > (got[0]!.orderId as string)).toBe(true);
  });
});

describe('an unhealthy mark', () => {
  it('outlives another agent’s answer, and goes with its own', async () => {
    let refuses = true;
    const { channel: answering } = computerEnd(() => 'answer');
    const { channel: refusing } = computerEnd(() => 'refuse');
    const channel: RulesChannel = {
      computerId: 'computer-1',
      sendControl: (features, encode, parse) => {
        const mine = JSON.parse(encode('c1')!).request.agentId === AGENT;
        return (mine && refuses ? refusing : answering).sendControl(features, encode, parse);
      },
    };
    const { deps, pauses } = pausesOver(channel);
    await pauses.changed(AGENT, true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(deps.unhealthy).toHaveBeenCalledTimes(1);
    await pauses.changed(OTHER, false);
    expect(deps.answered).not.toHaveBeenCalled();
    refuses = false;
    await pauses.statusApplied('computer-1', BOOT);
    expect(deps.answered).toHaveBeenCalledTimes(1);
  });

  it('goes when its agent moved off the computer', async () => {
    const { channel } = computerEnd(() => 'refuse');
    let home = 'computer-1';
    const { deps, pauses } = pausesOver(channel, {
      computerOf: () => home,
      placedOn: () => (home === 'computer-1' ? [AGENT] : []),
    });
    await pauses.changed(AGENT, true);
    await vi.advanceTimersByTimeAsync(60_000);
    home = 'computer-2';
    await pauses.statusApplied('computer-1', BOOT);
    expect(deps.answered).toHaveBeenCalledWith('computer-1');
  });

  it('comes again for an agent that moved away and back, told its state now', async () => {
    const { channel, got } = computerEnd(() => 'refuse');
    let home = 'computer-1';
    const { deps, pauses } = pausesOver(channel, {
      computerOf: () => home,
      placedOn: () => (home === 'computer-1' ? [AGENT] : []),
    });
    await pauses.changed(AGENT, true);
    await vi.advanceTimersByTimeAsync(60_000);
    home = 'computer-2';
    await pauses.statusApplied('computer-1', BOOT);
    home = 'computer-1';
    await pauses.statusApplied('computer-1', BOOT);
    expect(got[1]!.orderId).not.toBe(got[0]!.orderId);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(deps.unhealthy).toHaveBeenCalledTimes(2);
  });

  it('comes at the first pause’s deadline, though the agent is paused again', async () => {
    const { channel, got } = computerEnd(() => 'silent');
    let now = 0;
    const { deps, pauses } = pausesOver(channel, {
      steady: () => now,
      copyEnds: () => now + 60_000,
    });
    void pauses.changed(AGENT, true);
    now = 40_000;
    await vi.advanceTimersByTimeAsync(40_000);
    void pauses.changed(AGENT, true);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(deps.unhealthy).toHaveBeenCalledTimes(1);
    expect(got[1]).toEqual(got[0]);
  });
});

describe('a computer that restarted', () => {
  it('is sent the pause again: its earlier boot’s answer no longer counts', async () => {
    const { channel, got } = computerEnd(() => 'answer');
    const { pauses } = pausesOver(channel);
    await pauses.statusApplied('computer-1', BOOT);
    await pauses.statusApplied('computer-1', BOOT);
    expect(got).toHaveLength(1);
    await pauses.statusApplied('computer-1', NEXT_BOOT);
    expect(got.map((r) => r.op)).toEqual(['agent.pause', 'agent.pause']);
  });

  it('is sent the config again', async () => {
    const { channel, got } = computerEnd(() => 'answer');
    const config = new RemoteConfig({
      homeBootId: HOME_BOOT,
      channel: () => channel,
      agreed: () => ['config.changed'],
      computers: () => ['computer-1'],
      view: () => VIEW,
    });
    await config.statusApplied('computer-1', BOOT);
    await config.statusApplied('computer-1', NEXT_BOOT);
    expect(got).toHaveLength(2);
  });
});

describe('a home that just started', () => {
  it('sends every placed agent its state, and is settled only once each answers', async () => {
    let reply: Reply = 'silent';
    const { channel, got } = computerEnd(() => reply);
    const { pauses } = pausesOver(channel, {
      placedOn: () => [AGENT, OTHER],
      isPaused: (agentId) => agentId === AGENT,
    });
    expect(pauses.settled('computer-1')).toBe(false);
    void pauses.statusApplied('computer-1', BOOT);
    await vi.advanceTimersByTimeAsync(0);
    expect(got.map((r) => [r.op, r.agentId])).toEqual([
      ['agent.pause', AGENT],
      ['agent.resume', OTHER],
    ]);
    expect(pauses.settled('computer-1')).toBe(false);
    reply = 'answer';
    await pauses.statusApplied('computer-1', BOOT);
    expect(pauses.settled('computer-1')).toBe(true);
  });

  it('runs the 5-second stop on the pause it sends after a restart', async () => {
    const { channel } = computerEnd(() => 'silent');
    const { deps, pauses } = pausesOver(channel);
    void pauses.statusApplied('computer-1', BOOT);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(deps.unacknowledged).toHaveBeenCalledWith('computer-1', AGENT);
  });

  it('sends neither way for an agent whose state it cannot read', async () => {
    const { channel, got } = computerEnd(() => 'answer');
    const { pauses } = pausesOver(channel, { isPaused: () => undefined });
    await pauses.statusApplied('computer-1', BOOT);
    expect(got).toEqual([]);
    expect(pauses.settled('computer-1')).toBe(false);
  });
});

const VIEW: ComputerConfigView = {
  runtimes: {
    default: 'claude-code',
    defaultTrustStop: 'autonomy',
    maxAgentChats: 8,
    claudeCode: {
      defaultModel: null,
      defaultEffort: null,
      defaultTrustStop: null,
      defaultAccount: null,
      accounts: [],
    },
    codex: { enabled: true, defaultModel: null, defaultEffort: null, defaultTrustStop: null },
  },
};

describe('the config notice', () => {
  function configOver(channel: RulesChannel, view: () => ComputerConfigView | null = () => VIEW) {
    return new RemoteConfig({
      homeBootId: HOME_BOOT,
      channel: () => channel,
      agreed: () => ['config.changed'],
      computers: () => ['computer-1'],
      view,
      now: () => 1_000,
    });
  }

  it('sends the view again after a drop at the same version and boot (D11)', async () => {
    let reply: Reply = 'drop';
    const { channel, got } = computerEnd(() => reply);
    const config = configOver(channel);
    await config.statusApplied('computer-1', BOOT);
    reply = 'answer';
    await config.statusApplied('computer-1', BOOT);
    expect(got).toHaveLength(2);
    expect(got[1]).toEqual(got[0]);
    expect(config.settled('computer-1')).toBe(true);
    await config.statusApplied('computer-1', BOOT);
    expect(got).toHaveLength(2);
  });

  it('numbers each new view above the last, and sends nothing for a change outside it', async () => {
    const { channel, got } = computerEnd(() => 'answer');
    let view = VIEW;
    const config = configOver(channel, () => view);
    await config.statusApplied('computer-1', BOOT);
    await config.changed();
    expect(got).toHaveLength(1);
    view = { ...VIEW, runtimes: { ...VIEW.runtimes, maxAgentChats: 4 } };
    await config.changed();
    expect(got.map((r) => r.version)).toEqual([1_000, 1_001]);
    expect(got[1]!.homeBootId).toBe(got[0]!.homeBootId);
  });

  it('sends nothing to a computer that did not agree, and counts it settled', async () => {
    const { channel, got } = computerEnd(() => 'answer');
    const config = new RemoteConfig({
      homeBootId: HOME_BOOT,
      channel: () => channel,
      agreed: () => [],
      computers: () => ['computer-1'],
      view: () => VIEW,
    });
    await config.statusApplied('computer-1', BOOT);
    expect(got).toEqual([]);
    expect(config.settled('computer-1')).toBe(true);
  });
});
