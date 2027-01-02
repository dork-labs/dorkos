/**
 * @vitest-environment node
 *
 * A chat that stays behind on the computer its agent left takes no new turn (spec
 * `space-computer-contract` §9, W18), whichever door asks: a message, a command or
 * a press on a widget, on its path and by id. The messages waiting there can still
 * be read, edited and removed. On the home startup composes (`two-computers-rig.ts`).
 */
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { sessionMetadata } from '@dorkos/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import request from '@dorkos/test-utils/supertest';
import { honoGroupListener } from '../../../http/__tests__/hono-group-listener.js';
import { initBoundary } from '../../../lib/boundary.js';
import { chatReadRoutes } from '../../../routes/__tests__/chat-read-routes.js';
import { commandIntentControl } from '../../../routes/session-command-intent-handler.js';
import { queuedMessageControl } from '../../../routes/session-queue-handler.js';
import { sendMessageControl } from '../../../routes/session-send-message.js';
import { widgetActionControl } from '../../../routes/session-ui-action-handler.js';
import { setSessionAgentSources } from '../../../services/core/agent-identity/session-agent.js';
import { setCommandIntentControl } from '../../../services/core/runtime-doors/chat-turns/command-intent-capability.js';
import { setQueuedMessageControl } from '../../../services/core/runtime-doors/chat-turns/queued-message-capabilities.js';
import { setSendMessageControl } from '../../../services/core/runtime-doors/chat-turns/send-message-capability.js';
import { setWidgetActionControl } from '../../../services/core/runtime-doors/chat-turns/widget-action-capability.js';
import { setTurnControl } from '../../../services/core/runtime-doors/turn-control-capabilities.js';
import { runtimeRegistry } from '../../../services/core/runtime-registry.js';
import { getRunRecord } from '../../../services/runs/index.js';
import { listQueuedMessages } from '../../../services/session/message-dispatcher.js';
import { registerClaudeCodeFacts } from '../../register-claude-code-facts.js';
import { chatStaysOnNow } from '../remote-hand-over.js';
import { TestHome, type TwoComputers } from './two-computers-rig.js';

// Unregistered, the protected-folder rule refuses every folder.
registerClaudeCodeFacts();

// A case steps through minutes, a second at a time.
vi.setConfig({ testTimeout: 60_000 });

const SOON = 90_000;
const site = swappableServer();
const runtime = new FakeAgentRuntime('claude-code');
const anyone = () => true;

let home: TestHome;
beforeAll(async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
  });
  home = await TestHome.start();
  await initBoundary(tmpdir());
  runtimeRegistry.setDb(home.db);
  runtimeRegistry.register(runtime as never);
  // This home's own runtime stands in for the one that forwards to a computer.
  vi.spyOn(runtimeRegistry, 'resolveForSession').mockResolvedValue(runtime as never);
  runtime.hasSession.mockReturnValue(true);
  const can = runtime.getCapabilities();
  runtime.getCapabilities.mockReturnValue({
    ...can,
    commandIntents: { ...can.commandIntents, compact: { supported: true } },
  } as never);
  setSessionAgentSources({ liveCwd: () => undefined, db: home.db });
  const turns = { handOver: getRunRecord()!.handOver, port: () => getRunRecord()!.port };
  setSendMessageControl(sendMessageControl({ turns } as never, anyone));
  setCommandIntentControl(commandIntentControl(turns as never, anyone));
  setWidgetActionControl(widgetActionControl(undefined, anyone));
  setQueuedMessageControl(queuedMessageControl(undefined, anyone));
  setTurnControl({ mayReadChat: anyone, queue: listQueuedMessages } as never);
  site.mount(honoGroupListener({ path: '/', routes: chatReadRoutes() }));
}, 60_000);
afterEach(() => {
  home.retire();
  runtime.sendMessage.mockClear();
});
afterAll(() => {
  setSendMessageControl(undefined);
  setCommandIntentControl(undefined);
  setWidgetActionControl(undefined);
  setQueuedMessageControl(undefined);
  setTurnControl(undefined);
  vi.restoreAllMocks();
  setSessionAgentSources(undefined);
  home?.stop();
  vi.useRealTimers();
});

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

type Door = 'path' | 'id';

/** Call one of the chat's capabilities on its own path, or by its id. */
function call(
  door: Door,
  id: string,
  [method, path]: readonly ['get' | 'post' | 'patch' | 'delete', string],
  inPath: Record<string, string>,
  body: object = {},
  bodyField?: string
) {
  if (door === 'id') {
    return request(site.server)
      .post(`/api/capabilities/${id}/invoke`)
      .send({ ...inPath, ...(bodyField ? { [bodyField]: body } : body) });
  }
  const asked = request(site.server)[method](path);
  return method === 'get' || method === 'delete' ? asked : asked.send(body);
}

const say = (door: Door, chat: string, content: string) =>
  call(
    door,
    'sessions.send_message',
    ['post', `/api/sessions/${chat}/messages`],
    { id: chat },
    { content }
  );
const compact = (door: Door, chat: string) =>
  call(
    door,
    'sessions.run_command_intent',
    ['post', `/api/sessions/${chat}/command-intents/compact`],
    {
      id: chat,
      intent: 'compact',
    }
  );
const press = (door: Door, chat: string) =>
  call(
    door,
    'sessions.send_widget_action',
    ['post', `/api/sessions/${chat}/ui-action`],
    { id: chat },
    { actionId: 'approve-plan', eventId: randomUUID() },
    'click'
  );
const read = (door: Door, chat: string) =>
  call(door, 'sessions.queue', ['get', `/api/sessions/${chat}/queue`], { id: chat });
const edit = (door: Door, chat: string, messageId: string, content: string) =>
  call(
    door,
    'sessions.update_queued_message',
    ['patch', `/api/sessions/${chat}/queue/${messageId}`],
    { id: chat, messageId },
    { content },
    'change'
  );
const remove = (door: Door, chat: string, messageId: string) =>
  call(
    door,
    'sessions.remove_queued_message',
    ['delete', `/api/sessions/${chat}/queue/${messageId}`],
    {
      id: chat,
      messageId,
    }
  );

describe.each([
  ['the computer its agent left', leftThere],
  ['this home', leftHere],
] as const)('a chat that stays on %s', (_where, leave) => {
  it.each([
    ['a message', 'path', (chat: string) => say('path', chat, 'Sweep the floor.')],
    ['a message', 'id', (chat: string) => say('id', chat, 'Sweep the floor.')],
    ['a command', 'path', (chat: string) => compact('path', chat)],
    ['a command', 'id', (chat: string) => compact('id', chat)],
    ['a press on a widget', 'path', (chat: string) => press('path', chat)],
    ['a press on a widget', 'id', (chat: string) => press('id', chat)],
  ] as const)('starts no turn for %s, by %s', async (what, _door, ask) => {
    const two = await home.twoComputers();
    const chat = await leave(two);
    expect(chatStaysOnNow(chat)).toBeDefined();
    const before = [two.a.starts().length, two.b.starts().length];
    const res = await ask(chat);
    // A command is for now or never, words wait for the agent, and a press ends with a card.
    if (what === 'a command') expect([res.status, res.body.code]).toEqual([409, 'session_locked']);
    else expect(res.status).toBeLessThan(300);
    await home.pass(65_000);
    expect(waiting(chat).map((run) => run.waitReason)).toEqual(
      what === 'a message' ? ['bound_elsewhere'] : []
    );
    expect([two.a.starts().length, two.b.starts().length]).toEqual(before);
    expect(runtime.sendMessage).not.toHaveBeenCalled();
  });

  it.each(['path', 'id'] as const)(
    'lets its waiting messages be read, edited and removed, by %s',
    async (door) => {
      const chat = await leave(await home.twoComputers());
      await say(door, chat, 'Sweep the floor.');
      await say(door, chat, 'Lock the shed.');
      const list = async () =>
        (await read(door, chat)).body.queue as { id: string; content: string }[];
      const [first, second] = await list();
      expect([first?.content, second?.content]).toEqual(['Sweep the floor.', 'Lock the shed.']);
      expect((await edit(door, chat, first!.id, 'Mop the floor.')).status).toBe(200);
      expect((await remove(door, chat, second!.id)).status).toBe(200);
      expect((await list()).map((message) => message.content)).toEqual(['Mop the floor.']);
      expect(waiting(chat)).toHaveLength(1);
    }
  );
});
