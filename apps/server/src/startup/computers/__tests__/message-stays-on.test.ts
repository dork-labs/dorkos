/**
 * @vitest-environment node
 *
 * A message from the API or from another chat's `chat_send` to a chat that
 * stays on the computer its agent has left (spec `space-computer-contract` §9,
 * W18). It is refused, and nothing is saved or queued. A caller that may see
 * the chat hears where it stays; any other gets the answer a chat that does
 * not exist gives. A message to the agent itself opens a new chat where it runs
 * now. Over the real session routes and chat messaging, on the home startup
 * composes (`two-computers-rig.ts`).
 */
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatMessages, sessionMetadata, turnRuns } from '@dorkos/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import request from '@dorkos/test-utils/supertest';
import { honoGroupListener } from '../../../http/__tests__/hono-group-listener.js';
import { initBoundary } from '../../../lib/boundary.js';
import { chatDoorGroup } from '../../../routes/__tests__/chat-read-routes.js';
import { sendMessageControl } from '../../../routes/session-send-message.js';
import { createSessionRoutes } from '../../../routes/sessions.js';
import { ChatMessageStore } from '../../../services/conversations/chat-messages/chat-message-store.js';
import type { ChatMessageService } from '../../../services/conversations/chat-messages/chat-message-service.js';
import { wireChatMessaging } from '../../../services/conversations/chat-messages/chat-message-wiring.js';
import { setSessionAgentSources } from '../../../services/core/agent-identity/session-agent.js';
import { runtimeRegistry } from '../../../services/core/runtime-registry.js';
import {
  initSessionVisibility,
  resetSessionVisibility,
} from '../../../services/record/audit/session-visibility.js';
import { handOverTurn, turnPort } from '../../../services/runs/index.js';
import { chatStaysOnNow } from '../remote-hand-over.js';
import { TestHome, type TwoComputers } from './two-computers-rig.js';

const SOON = 90_000;
const AN_AGENT = { 'x-dorkos-agent': 'made-up-token' };
/** The chat `chat_send` is called from. */
const SENDER = { sessionId: randomUUID(), agentPath: '/projects/ana' };
const turns = { handOver: handOverTurn, port: turnPort, staysOn: chatStaysOnNow };

// A case steps through minutes, a second at a time.
vi.setConfig({ testTimeout: 60_000 });

const target = swappableServer();
let home: TestHome;
let messaging: ChatMessageService;
let two: TwoComputers;
/** The chats every agent may read; any other is its person's own. */
let shared: Set<string>;

beforeAll(async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
  });
  home = await TestHome.start();
  await initBoundary(tmpdir());
  runtimeRegistry.setDb(home.db);
  runtimeRegistry.register(new FakeAgentRuntime('claude-code') as never);
  runtimeRegistry.setDefault('claude-code');
  setSessionAgentSources({ liveCwd: () => undefined, db: home.db });
  initSessionVisibility(
    (ids) => new Map(ids.map((id) => [id, shared.has(id) ? 'space' : 'participants'] as const))
  );
  messaging = wireChatMessaging({
    db: home.db,
    store: new ChatMessageStore(home.db),
    meshCore: () =>
      ({
        get: (id: string) => (id === two.agentId ? { id, name: 'prober' } : undefined),
        getProjectPath: (id: string) => (id === two.agentId ? home.homeOf(id) : undefined),
        listWithPaths: () => [],
      }) as never,
    roomSessionPlace: () => undefined,
    turns,
  }).service;
}, 60_000);
beforeEach(async () => {
  shared = new Set();
  two = await home.twoComputers();
});
afterEach(() => home.retire());
afterAll(() => {
  messaging?.stop();
  resetSessionVisibility();
  setSessionAgentSources(undefined);
  home?.stop();
  vi.useRealTimers();
});

/** Post a message to a chat over the API. */
async function post(chat: string, headers = {}, asked = {}) {
  const routes = createSessionRoutes({ turns, staysOn: chatStaysOnNow });
  const { status, body } = await request(
    target.mount(honoGroupListener([{ path: '/api/sessions', routes }, chatDoorGroup()]))
  )
    .post(`/api/sessions/${chat}/messages`)
    .set(headers)
    .send({ content: 'Please review.', ...asked });
  return { status, code: body.code, title: body.title, detail: body.detail };
}

/** Send a message to a chat or an agent with `chat_send`; what it was refused with. */
const refused = (to: string) =>
  messaging.send(SENDER, { to, message: 'Please review.' }).then(
    (receipt) => ({ receipt }),
    ({ code, message }) => ({ code, message })
  );

/** Everything a message could have left behind. */
const kept = () => ({
  runs: home.db.select().from(turnRuns).all().length,
  receipts: home.db.select().from(chatMessages).all().length,
});

/** The chat's own row on the home, as a chat another chat may write into. */
const chatRow = (sessionId: string) =>
  home.db
    .insert(sessionMetadata)
    .values({
      sessionId,
      runtime: 'claude-code',
      agentPath: home.homeOf(two.agentId),
      launchOrigin: 'chat-message',
      createdAt: new Date().toISOString(),
    } as never)
    .onConflictDoUpdate({
      target: sessionMetadata.sessionId,
      set: { launchOrigin: 'chat-message', agentPath: home.homeOf(two.agentId) },
    })
    .run();

/** A chat that ran on the first computer, whose agent then moved to the second. */
async function leftThere(): Promise<string> {
  const { a, b, agentId } = two;
  const { chat } = await home.turn(a, agentId);
  chatRow(chat);
  expect(home.move(agentId, b).ok).toBe(true);
  await home.until(() => home.where(agentId).hostId === b.hostId, SOON);
  return chat;
}

/** A chat that ran on this home, whose agent then left for the first computer. */
async function leftHere(): Promise<string> {
  const chat = randomUUID();
  chatRow(chat);
  return chat;
}

describe.each([
  ['the computer its agent left', leftThere, 'Garage box'],
  ['this home', leftHere, 'another computer'],
] as const)('a message to a chat that stays on %s', (_where, leave, name) => {
  it('says where it stays to a caller that may see it, and keeps nothing', async () => {
    const chat = await leave();
    shared.add(chat);
    const before = kept();
    const overTheApi = {
      status: 409,
      code: 'conflict',
      detail: `This chat stays on ${name}. Start a new chat with its agent.`,
    };
    expect(await post(chat)).toMatchObject(overTheApi);
    expect(await post(chat, AN_AGENT)).toMatchObject(overTheApi);
    expect(await refused(chat)).toEqual({
      code: 'NOT_ALLOWED',
      message: `This chat stays on ${name}. Send to its agent’s id to start a new chat with it.`,
    });
    expect(kept()).toEqual(before);
  });

  it('is answered as for a chat that does not exist to any other caller', async () => {
    const chat = await leave();
    const before = kept();
    const missing = await post(randomUUID(), AN_AGENT);
    expect(missing.status).toBe(404);
    expect(await post(chat, AN_AGENT)).toEqual(missing);
    // Asking to start a chat under this id is checked the same way.
    expect(await post(chat, AN_AGENT, { create: true })).toEqual(missing);
    const unknown = await refused(randomUUID());
    expect(unknown).toMatchObject({ code: 'NOT_FOUND' });
    expect(await refused(chat)).toEqual(unknown);
    expect(kept()).toEqual(before);
  });
});

it('never takes the id of a chat that stays elsewhere for an unused one', async () => {
  const control = (staysOn?: object) =>
    sendMessageControl({ turns, staysOn: () => staysOn } as never, () => false);
  const id = randomUUID();
  expect(await control().isUnusedId(id, undefined)).toBe(true);
  expect(await control({}).isUnusedId(id, undefined)).toBe(false);
});

it('opens a new chat where the agent runs now, for a message to the agent itself', async () => {
  const chat = await leftThere();
  new ChatMessageStore(home.db).keepDmChat(SENDER.agentPath, two.agentId, chat);
  const { a, b, agentId } = two;
  const before = [a.starts().length, b.starts().length] as const;
  const { chatId } = await messaging.send(SENDER, { to: agentId, message: 'Please review.' });
  expect(chatId).not.toBe(chat);
  await home.until(() => b.starts().length === before[1] + 1, SOON);
  expect(a.starts().length).toBe(before[0]);
});
