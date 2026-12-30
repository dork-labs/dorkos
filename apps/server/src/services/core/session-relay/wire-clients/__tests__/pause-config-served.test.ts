/**
 * @vitest-environment node
 *
 * How an agent computer serves its home's pause, resume and config notice
 * (spec `space-computer-contract` §5.8, step W19). Proof D11's pause and
 * config halves on the computer: each sent again after a drop is applied
 * once. Also: each reaches the computer only under its own agreed feature, a
 * view with a key it does not name is refused whole and writes nothing, a late
 * resume never undoes a newer pause, an agent with no facts is still paused,
 * and the config writer touches only the view's keys.
 */
import { describe, expect, it, vi } from 'vitest';
import { SESSION_RELAY_FEATURES, type RelayComputerFrame } from '@dorkos/shared/session-relay';
import type { UserConfig } from '@dorkos/shared/config-schema';
import type { ComputerConfigView, PauseConfigFrame } from '@dorkos/shared/wire/pause-config';
import { HubFeatureLink } from '../hub-features.js';
import {
  applyComputerConfigView,
  PauseConfigServed,
  type PauseConfigServedDeps,
} from '../hub-served.js';

const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const ORDER_1 = '01KJXYKJYW4N8QGQ5W4GB6YT01';
const ORDER_2 = '01KJXYKJYW4N8QGQ5W4GB6YT02';
const BOOT_1 = '01KJXYKJYW4N8QGQ5W4GB6YB01';
const BOOT_2 = '01KJXYKJYW4N8QGQ5W4GB6YB02';

const VIEW: ComputerConfigView = {
  runtimes: {
    default: 'codex',
    defaultTrustStop: 'act',
    maxAgentChats: 4,
    claudeCode: {
      defaultModel: 'opus',
      defaultEffort: 'high',
      defaultTrustStop: null,
      defaultAccount: 'work',
      accounts: [{ id: 'work', label: 'Work' }],
    },
    codex: { enabled: false, defaultModel: null, defaultEffort: null, defaultTrustStop: 'ask' },
  },
};

const pause = (
  orderId: string,
  op: 'agent.pause' | 'agent.resume' = 'agent.pause',
  homeBootId = BOOT_1
) =>
  ({
    type: 'request',
    id: `c${orderId}`,
    request: { op, agentId: AGENT, orderId, homeBootId },
  }) as const;
const config = (version: number, view: unknown = VIEW, homeBootId = BOOT_1) =>
  ({
    type: 'request',
    id: `c-${version}`,
    request: { op: 'config.changed', version, homeBootId, view },
  }) as unknown as PauseConfigFrame;

/** A computer with one agent synced. */
function computer(overrides: Partial<PauseConfigServedDeps> = {}) {
  const deps = {
    pause: vi.fn(async () => ({ runs: [], chats: [] })),
    resume: vi.fn(),
    agent: vi.fn(() => ({ name: 'Cedar', home: '/work/cedar' })),
    applyConfig: vi.fn(),
    now: () => new Date('2026-12-24T12:00:00.000Z'),
    ...overrides,
  };
  const served = new PauseConfigServed(deps);
  const answers: RelayComputerFrame[] = [];
  const send = (frame: PauseConfigFrame) => served.handle(frame, (out) => answers.push(out));
  return { deps, send, answers };
}

describe('pause and resume on the computer', () => {
  it('pauses through the face, then answers paused: the acknowledgement', async () => {
    const { deps, send, answers } = computer();
    await send(pause(ORDER_1));
    expect(deps.pause).toHaveBeenCalledWith({
      agentId: AGENT,
      name: 'Cedar',
      pausedAt: '2026-12-24T12:00:00.000Z',
      home: '/work/cedar',
    });
    expect(answers).toEqual([
      { type: 'result', id: `c${ORDER_1}`, ok: true, body: { agentId: AGENT, paused: true } },
    ]);
  });

  it('applies a pause sent again after a drop once (D11)', async () => {
    const { deps, send, answers } = computer();
    await send(pause(ORDER_1));
    await send(pause(ORDER_1));
    expect(deps.pause).toHaveBeenCalledTimes(1);
    expect(answers.map((a) => (a as { body: unknown }).body)).toEqual([
      { agentId: AGENT, paused: true },
      { agentId: AGENT, paused: true },
    ]);
  });

  it('never lets a late resume undo a newer pause', async () => {
    const { deps, send, answers } = computer();
    await send(pause(ORDER_2));
    await send(pause(ORDER_1, 'agent.resume'));
    expect(deps.resume).not.toHaveBeenCalled();
    expect((answers[1] as { body: unknown }).body).toEqual({ agentId: AGENT, paused: true });
    await send(pause('01KJXYKJYW4N8QGQ5W4GB6YT03', 'agent.resume'));
    expect(deps.resume).toHaveBeenCalledWith(AGENT);
  });

  it('applies a restarted home’s pause though its clock went back, and nothing late from before', async () => {
    const { deps, send, answers } = computer();
    await send(pause(ORDER_2, 'agent.resume', BOOT_1));
    await send(pause(ORDER_1, 'agent.pause', BOOT_2));
    expect(deps.pause).toHaveBeenCalledTimes(1);
    await send(pause('01KJXYKJYW4N8QGQ5W4GB6YT09', 'agent.resume', BOOT_1));
    expect(deps.resume).toHaveBeenCalledTimes(1);
    // Never an acknowledgement.
    expect(answers[2]).toMatchObject({ type: 'error', ok: false });
  });

  it('applies one at a time: a late resume waits for the pause being applied, then changes nothing', async () => {
    let finish = () => {};
    const { deps, send, answers } = computer({
      pause: vi.fn(() => new Promise<void>((resolve) => (finish = resolve))),
    });
    const pausing = send(pause(ORDER_2));
    const late = send(pause(ORDER_1, 'agent.resume'));
    await vi.waitFor(() => expect(deps.pause).toHaveBeenCalled());
    finish();
    await Promise.all([pausing, late]);
    expect(deps.resume).not.toHaveBeenCalled();
    expect(answers.map((a) => (a as { body: unknown }).body)).toEqual([
      { agentId: AGENT, paused: true },
      { agentId: AGENT, paused: true },
    ]);
  });

  it('applies the next one after a pause that failed', async () => {
    const face = vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValue(undefined);
    const { send, answers } = computer({ pause: face });
    await Promise.all([send(pause(ORDER_1)), send(pause(ORDER_1))]);
    expect(face).toHaveBeenCalledTimes(2);
    expect(answers.map((a) => a.type)).toEqual(['error', 'result']);
  });

  it('never lets an older resume lift a pause whose stop failed', async () => {
    const face = vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValue(undefined);
    const { deps, send, answers } = computer({ pause: face });
    await send(pause(ORDER_2));
    await send(pause(ORDER_1, 'agent.resume'));
    expect(deps.resume).not.toHaveBeenCalled();
    await send(pause(ORDER_2));
    expect(face).toHaveBeenCalledTimes(2);
    expect(answers.map((a) => a.type)).toEqual(['error', 'error', 'result']);
  });

  it('pauses an agent it has no facts for, with no home, so its turns are held', async () => {
    const { deps, send, answers } = computer({ agent: vi.fn(() => undefined) });
    await send(pause(ORDER_1));
    expect(deps.pause).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: AGENT, name: 'This agent', home: '' })
    );
    expect((answers[0] as { body: unknown }).body).toEqual({ agentId: AGENT, paused: true });
  });

  it('answers an error, never paused, when the face could not pause', async () => {
    const { send, answers } = computer({
      pause: vi.fn(async () => Promise.reject(new Error('x'))),
    });
    await send(pause(ORDER_1));
    expect(answers[0]).toMatchObject({ type: 'error', ok: false });
  });
});

describe('the config notice on the computer', () => {
  it('applies a version sent again after a drop once (D11)', async () => {
    const { deps, send, answers } = computer();
    await send(config(7));
    await send(config(7));
    expect(deps.applyConfig).toHaveBeenCalledTimes(1);
    expect(answers.map((a) => (a as { body: unknown }).body)).toEqual([
      { version: 7 },
      { version: 7 },
    ]);
    await send(config(8));
    expect(deps.applyConfig).toHaveBeenCalledTimes(2);
  });

  it('never lets a late, older view undo a newer one from the same home boot', async () => {
    const { deps, send, answers } = computer();
    await send(config(9));
    await send(config(8));
    expect(deps.applyConfig).toHaveBeenCalledTimes(1);
    expect((answers[1] as { body: unknown }).body).toEqual({ version: 8 });
  });

  it('applies the view a restarted home sends, whatever its version', async () => {
    const { deps, send } = computer();
    await send(config(9, VIEW, BOOT_1));
    await send(config(5, VIEW, BOOT_2));
    expect(deps.applyConfig).toHaveBeenCalledTimes(2);
    // A late view of the home process before it is not a new one.
    await send(config(10, VIEW, BOOT_1));
    expect(deps.applyConfig).toHaveBeenCalledTimes(2);
  });

  it('writes only the view’s keys, never an account row, and only a registered default', () => {
    const runtimes = {
      default: 'claude-code',
      defaultTrustStop: 'autonomy',
      maxAgentChats: 8,
      loadGate: { enabled: true },
      claudeCode: {
        defaultAccount: 'home',
        accounts: [{ id: 'home', path: '/Users/sam/.claude', label: 'Home' }],
        persistentSession: true,
      },
      codex: { enabled: true, binaryPath: '/opt/codex' },
    } as unknown as UserConfig['runtimes'];
    const set = vi.fn();
    applyComputerConfigView(VIEW, { get: () => runtimes as never, set });
    const written = set.mock.calls[0]![1];
    expect(set).toHaveBeenCalledWith('runtimes', expect.anything());
    expect(written.loadGate).toEqual({ enabled: true });
    expect(written.claudeCode.accounts).toEqual([
      { id: 'home', path: '/Users/sam/.claude', label: 'Home' },
    ]);
    // `work` is not registered here: the computer keeps its own default.
    expect(written.claudeCode.defaultAccount).toBe('home');
    expect(written.claudeCode.persistentSession).toBe(true);
    expect(written.codex).toEqual({
      enabled: false,
      binaryPath: '/opt/codex',
      defaultModel: null,
      defaultEffort: null,
      defaultTrustStop: 'ask',
    });
    expect(written.default).toBe('codex');
  });
});

describe('routing on the computer', () => {
  const request = (frame: unknown) => JSON.stringify(frame);

  function linkAgreeing(home: readonly string[]): HubFeatureLink {
    const named = [...SESSION_RELAY_FEATURES, 'computer.status', 'agent.pause', 'config.changed'];
    const link = new HubFeatureLink(named, 'agent-computer', {});
    link.read(JSON.stringify({ type: 'features', features: home }));
    return link;
  }

  it.each([
    ['agent.pause', pause(ORDER_1)],
    ['agent.pause', pause(ORDER_1, 'agent.resume')],
    ['config.changed', config(3)],
  ] as const)('hands it on only under %s', (feature, frame) => {
    expect(linkAgreeing([feature]).read(request(frame))).toEqual({ kind: 'turn', frame });
    expect(linkAgreeing([]).read(request(frame))).toMatchObject({
      kind: 'reply',
      frame: { type: 'error', ok: false, error: { code: 'needs_update' } },
    });
  });

  it.each(['remoteAccess', 'sessionRelay'])(
    'refuses a view with %s added, whole: the frame never reaches the computer',
    (key) => {
      const view = { ...VIEW, [key]: { enabled: true } };
      expect(linkAgreeing(['config.changed']).read(request(config(3, view)))).toEqual({
        kind: 'close',
      });
    }
  );
});
