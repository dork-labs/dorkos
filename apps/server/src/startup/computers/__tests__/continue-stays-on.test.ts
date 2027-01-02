/**
 * @vitest-environment node
 *
 * A chat that ran out of usage and stays on the computer its agent has left
 * (spec `space-computer-contract` §9, W18): "Continue on another model" is
 * refused with where it stays, the end of a wait for the reset starts nothing,
 * and neither leaves a message waiting. If the agent moves after the check, the
 * turn port still starts nothing. On the home startup composes
 * (`two-computers-rig.ts`).
 */
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { sessionMetadata, turnRuns } from '@dorkos/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { initBoundary } from '../../../lib/boundary.js';
import { sessionProcessControl } from '../../../routes/session-process-control.js';
import type { ChatProcessControl } from '../../../services/core/runtime-doors/chat-doors/chat-process-capabilities.js';
import { runtimeRegistry } from '../../../services/core/runtime-registry.js';
import { setSessionAgentSources } from '../../../services/core/agent-identity/session-agent.js';
import { getRunRecord } from '../../../services/runs/index.js';
import { continueOnModel } from '../../../services/session/fleet/continue-on-model.js';
import {
  ACCOUNT_RESUME_SOURCE,
  sendResume,
} from '../../../services/session/fleet/resume-launch.js';
import { chatStaysOnNow } from '../remote-hand-over.js';
import { TestHome, type TwoComputers } from './two-computers-rig.js';

const SOON = 90_000;
const PERSON = { kind: 'person' };
const runtime = new FakeAgentRuntime('claude-code');
const SINCE = '2026-12-01T09:00:00.000Z';

// A case steps through minutes, a second at a time.
vi.setConfig({ testTimeout: 60_000 });

let home: TestHome;
beforeAll(async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
  });
  home = await TestHome.start();
  await initBoundary(tmpdir());
  runtimeRegistry.setDb(home.db);
  runtimeRegistry.register(runtime as never);
  setSessionAgentSources({ liveCwd: () => undefined, db: home.db });
  getRunRecord()!.port.registerSource(ACCOUNT_RESUME_SOURCE, {
    read: () => 'Carry on.',
    endedWithoutTurn: () => undefined,
  });
}, 60_000);
afterEach(() => {
  home.retire();
  vi.clearAllMocks();
});
afterAll(() => {
  setSessionAgentSources(undefined);
  home?.stop();
  vi.useRealTimers();
});

/** The limited chat, as the store keeps it. */
const limited = (sessionId: string) =>
  ({
    sessionId,
    limit: { accountId: 'meadow', since: SINCE, plan: { mode: 'waiting' } },
  }) as never;

/** The model a continue saved on the chat. */
const saveModel = vi.fn(async () => true);
/** The reset a chat was marked as resumed for. */
const mark = vi.fn();

/** The one answer the chat's own read gives. */
type StaysOn = typeof chatStaysOnNow;
/** As read before the agent moved: the chat could still take a turn. */
const readTooEarly: StaysOn = () => undefined;

/** A person presses "Continue on another model". */
const continueModel = (chat: string, staysOn: StaysOn = chatStaysOnNow) =>
  continueOnModel(
    limited(chat),
    'other-model',
    {
      clientId: 'web-7d1c2f00-0000-4000-8000-000000000002',
      checkModel: async () => null,
      meshCore: undefined,
      roomSessionPlace: undefined,
      turns: { handOver: getRunRecord()!.handOver, port: () => undefined, staysOn },
    } as never,
    { getInternalSessionId: () => undefined, updateSession: saveModel } as never
  );

/** The account's wait ends, and the chat was asked to go on by itself. */
const waitEnds = (chat: string, staysOn: StaysOn = chatStaysOnNow) =>
  sendResume({
    stored: limited(chat),
    previous: null,
    cwd: undefined,
    hold: {},
    port: getRunRecord()!.port,
    marks: { last: () => null, mark },
    launch: { meshCore: undefined, roomSessionPlace: undefined, turns: { staysOn } },
  } as never);

/** The chat's runs that have not begun. */
const waiting = (chat: string) =>
  getRunRecord()!
    .store.listForChat(chat)
    .filter((run) => run.status === 'queued');

/** A chat that ran on the first computer, whose agent then moved to the second. */
async function leftThere({ a, b, agentId }: TwoComputers): Promise<string> {
  const { chat } = await home.turn(a, agentId);
  expect(home.move(agentId, b).ok).toBe(true);
  await home.until(() => home.where(agentId).hostId === b.hostId, SOON);
  return chat;
}

/** A chat that ran on this home, whose agent then left for the first computer. */
async function leftHere({ agentId }: TwoComputers): Promise<string> {
  const chat = randomUUID();
  home.db
    .insert(sessionMetadata)
    .values({
      sessionId: chat,
      runtime: 'claude-code',
      agentPath: home.homeOf(agentId),
      createdAt: new Date().toISOString(),
    } as never)
    .run();
  return chat;
}

describe.each([
  ['the computer its agent left', leftThere, { computerName: 'Garage box' }, 'Garage box'],
  ['this home', leftHere, {}, 'another computer'],
] as const)('a chat out of usage that stays on %s', (_where, leave, staysOn, name) => {
  it('refuses another model with where it stays, and saves and queues nothing', async () => {
    const chat = await leave(await home.twoComputers());
    expect(chatStaysOnNow(chat)).toEqual(staysOn);
    await expect(continueModel(chat)).rejects.toMatchObject({
      status: 409,
      message: `This chat stays on ${name}.`,
    });
    expect(saveModel).not.toHaveBeenCalled();
    expect(waiting(chat)).toEqual([]);
  });

  it('starts and queues nothing when its wait ends, and counts that reset as used', async () => {
    const chat = await leave(await home.twoComputers());
    expect(await waitEnds(chat)).toBe(false);
    expect(waiting(chat)).toEqual([]);
    expect(mark.mock.calls).toEqual([[chat, SINCE]]);
  });

  it.each([
    // A person pressed it: its message waits in the chat, to remove.
    ['another model', continueModel, ['bound_elsewhere']],
    ['the end of a wait', waitEnds, []],
  ] as const)(
    'starts no turn for %s when its agent moves after the check',
    async (_what, act, left) => {
      const two = await home.twoComputers();
      const chat = await leave(two);
      const before = [two.a.starts().length, two.b.starts().length];
      await act(chat, readTooEarly);
      await home.pass(65_000);
      expect(waiting(chat).map((run) => run.waitReason)).toEqual(left);
      expect([two.a.starts().length, two.b.starts().length]).toEqual(before);
    }
  );
});

it('starts nothing once its wait ended, even when its agent moves back', async () => {
  const two = await home.twoComputers();
  const chat = await leftThere(two);
  await waitEnds(chat);
  expect(home.move(two.agentId, two.a).ok).toBe(true);
  await home.until(() => chatStaysOnNow(chat) === undefined, SOON);
  const before = two.a.starts().length;
  await home.pass(65_000);
  expect(waiting(chat)).toEqual([]);
  expect(two.a.starts().length).toBe(before);
});

it.each([
  [
    'fork',
    (c: ChatProcessControl, id: string) => c.fork(id, { launcher: PERSON, cwd: tmpdir() } as never),
  ],
  ['reload', (c: ChatProcessControl, id: string) => c.reloadPlugins(id)],
  ['Switch now', (c: ChatProcessControl, id: string) => c.switchNow(id)],
] as const)('starts no turn for %s in a chat that stays behind', async (_what, act) => {
  const two = await home.twoComputers();
  const chat = await leftHere(two);
  runtime.forkSession.mockResolvedValue({ id: randomUUID() } as never);
  const before = home.db.select().from(turnRuns).all().length;
  expect(
    await act(
      sessionProcessControl(undefined, (() => true) as never, () => false),
      chat
    )
  ).not.toMatchObject({ refused: 'place' });
  await home.pass(5_000);
  expect(home.db.select().from(turnRuns).all().length).toBe(before);
  expect(runtime.sendMessage).not.toHaveBeenCalled();
});

it('goes on another model on its own computer while its agent is still there', async () => {
  const { a, agentId } = await home.twoComputers();
  const { chat } = await home.turn(a, agentId);
  const before = a.starts().length;
  await continueModel(chat);
  await home.until(() => a.starts().length === before + 1, SOON);
  expect(saveModel).toHaveBeenCalledWith(chat, { model: 'other-model' });
});
