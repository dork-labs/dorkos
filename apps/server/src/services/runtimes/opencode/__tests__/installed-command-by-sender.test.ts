/** Who may run an installed command, through the real message route and a scripted SDK transport. */
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { eq, session } from '@dorkos/db';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
// A launch reads agent homes through the agent facts port, wired as boot does.
import '../../../core/agent-identity/__tests__/wire-test-facts.js';
import { registerClaudeCodeFacts } from '../../../../startup/register-claude-code-facts.js';
import {
  claudeCodeFacts,
  setClaudeCodeFacts,
} from '../../../session/resolution/claude-code-facts.js';
import { frontDoorStepUpHarness } from '../../../../routes/__tests__/front-door-step-up-harness.js';
import { chatDoorGroup } from '../../../../routes/__tests__/chat-read-routes.js';
import { createSessionRoutes } from '../../../../routes/sessions.js';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import { sessionLocationStore } from '../../../core/runtime-seam/session-location-store.js';
import {
  adoptQueuedMessages,
  onDispatchLifecycle,
  resetMessageDispatcher,
} from '../../../session/message-dispatcher.js';
import {
  MessageQueueStore,
  getMessageQueueStore,
  setMessageQueueStore,
} from '../../../session/message-queue-store.js';
import {
  disposeProjector,
  getOrCreateProjector,
  peekProjector,
} from '../../../session/session-state-projector.js';
import { installedCommandReference } from '../messaging/installed-command-bindings.js';
import { OpenCodeRuntime } from '../opencode-runtime.js';
import { OpenCodeSessionMap } from '../sessions/session-map.js';
import {
  assistantMessage,
  messageUpdated,
  opencodeSimpleTurn,
  userMessage,
} from './opencode-sse-fixtures.js';
import { COMMAND, installFixture } from './installed-command-package-fixture.js';
import {
  installedCommandWorkspace,
  scriptedInstalledCommandSidecar,
} from './installed-command-sidecar-fixture.js';
import { registerWithTestRunIds } from '../../../../__tests__/setup/turn-rules-wiring.js';

const HELD = 'This command can’t run from this device. Send it from your computer.';

let sessionId: string;
let root: string, workspace: string, dorkHome: string, reference: string;
let runtime: OpenCodeRuntime;
let sidecar: ReturnType<typeof scriptedInstalledCommandSidecar>['sidecar'];
/** The arguments of each command OpenCode was asked to run, and the chat it ran in. */
const ran: { words: string; nativeId: string; messageID: string }[] = [];
const settled = vi.fn();
let unsubscribe: () => void;
/** OpenCode answers a command only when its turn ends. */
let releaseAnswer!: () => void;
let answer: Promise<void>;

beforeAll(async () => {
  registerClaudeCodeFacts();
  setClaudeCodeFacts({ ...claudeCodeFacts(), runtimeUnlessHeld: (manifest) => manifest?.runtime });
  ({ root, workspace, dorkHome } = await installedCommandWorkspace());
});

const harness = frontDoorStepUpHarness(() => {
  const db = harness.db();
  const scripted = scriptedInstalledCommandSidecar(root, workspace, async (request) => {
    if (request.method === 'GET') return Response.json({ name: 'NotFoundError' }, { status: 404 });
    const body = await request.json();
    const nativeId = request.url.split('/session/')[1]!.split('/')[0]!;
    ran.push({ words: body.arguments, nativeId, messageID: body.messageID });
    await answer;
    return Response.json({
      info: { ...assistantMessage(nativeId), parentID: body.messageID },
      parts: [],
    });
  });
  sidecar = scripted.sidecar;
  runtime = new OpenCodeRuntime({
    modelDirectory: workspace,
    sessionMap: new OpenCodeSessionMap(db),
    provider: scripted.provider,
  });
  runtimeRegistry.setDb(db);
  registerWithTestRunIds(runtimeRegistry, runtime);
  runtimeRegistry.setDefault('opencode');
  runtime.setSessionSettings(runtimeRegistry);
  setMessageQueueStore(new MessageQueueStore(db));
  return [
    {
      path: '/api/sessions',
      routes: createSessionRoutes({ personBirth: sessionLocationStore(db) }),
    },
    chatDoorGroup(),
  ];
});

// `lan` is a phone the owner let run agents; `lan-other` is a laptop they did not.
beforeAll(async () => {
  const cookie = harness.currentCookie('lan');
  const pair = cookie.split('; ').find((part) => part.includes('session_token='))!;
  const token = decodeURIComponent(pair.split('=')[1]!).split('.')[0]!;
  harness
    .db()
    .update(session)
    .set({ networkAgentTurnsAt: new Date() })
    .where(eq(session.token, token))
    .run();
  const [first] = await installFixture(root, dorkHome, workspace, 1);
  reference = installedCommandReference(first!);
});

beforeEach(async () => {
  sessionId = randomUUID();
  ran.length = 0;
  answer = new Promise<void>((resolve) => {
    releaseAnswer = resolve;
  });
  settled.mockClear();
  sidecar.client.session.promptAsync.mockClear();
  unsubscribe = onDispatchLifecycle((event) => {
    if (event.phase === 'settled') settled(event);
  });
  await runtimeRegistry.persistSessionRuntime(
    sessionId,
    'opencode',
    { kind: 'interactive' },
    workspace
  );
  await runtime.updateSession(sessionId, { permissionMode: 'default' });
  runtime.ensureSession(sessionId, { cwd: workspace, permissionMode: 'default' });
});

afterEach(async () => {
  unsubscribe();
  releaseAnswer();
  await runtime?.interruptQuery(sessionId);
  disposeProjector(sessionId);
  resetMessageDispatcher();
});

afterAll(async () => {
  sidecar?.end();
  setMessageQueueStore(undefined);
  vi.unstubAllEnvs();
  if (root) await rm(root, { recursive: true, force: true });
});

const SENDERS = {
  computer: ['direct', false],
  phone: ['lan', false],
  laptop: ['lan', true],
} as const;

function post(from: keyof typeof SENDERS, words: string, picked = false) {
  const [ingress, other] = SENDERS[from];
  return harness
    .call('post', `/api/sessions/${sessionId}/messages`, ingress, other)
    .set('X-Client-Id', `fixture-${from}-window`)
    .send({
      content: `/${COMMAND} ${words}`,
      cwd: workspace,
      ...(picked && { packageCommand: { kind: 'selected', reference } }),
    });
}

/** The events that end a simple turn: the message done, then idle twice. */
const TURN_END = -3;

/** Send one the owner may run, and have OpenCode start its answer: the route replies only then. */
async function start(from: 'computer' | 'phone', words: string) {
  const sending = post(from, words).then((response) => response);
  await vi.waitFor(() => expect(ran).toHaveLength(1));
  const { nativeId, messageID } = ran[0]!;
  sidecar.emit(messageUpdated(userMessage(nativeId, messageID)));
  for (const event of opencodeSimpleTurn(nativeId, 'Done').slice(0, TURN_END)) sidecar.emit(event);
  const sent = await sending;
  expect(sent.status, JSON.stringify(sent.body)).toBe(202);
}

/** Wait for a message to end as a command that never started, with nothing sent to OpenCode. */
async function expectHeld(messageId: string, before = 0) {
  await vi.waitFor(() =>
    expect(settled).toHaveBeenCalledWith(
      expect.objectContaining({
        messageId,
        outcome: 'failed',
        reason: 'package-command-unavailable',
      })
    )
  );
  expect(ran).toHaveLength(before);
  expect(sidecar.client.session.promptAsync).not.toHaveBeenCalled();
  expect(peekProjector(sessionId)?.getStatus().lastError?.message).toBe(HELD);
}

it.each([
  ['typed words', '@/made-up/plan.md', false],
  ['typed words with punctuation', '!`echo made-up`', false],
  ['picked from the list', 'blue ribbon', true],
])('tells a device that may not run agents: %s', async (_name, words, picked) => {
  const sent = await post('laptop', words, picked);
  expect(sent.status, JSON.stringify(sent.body)).toBe(202);
  await expectHeld(sent.body.messageId);
});

it.each(['computer', 'phone'] as const)('the owner’s %s runs one as typed', async (from) => {
  await start(from, '@docs/plan.md blue ribbon');
  expect(ran[0]!.words).toBe('@docs/plan.md blue ribbon');
});

it('holds one that waited behind the owner’s turn', async () => {
  await start('computer', 'blue ribbon');
  const waiting = await post('laptop', '@/made-up/plan.md');
  expect(waiting.status, JSON.stringify(waiting.body)).toBe(202);
  expect(getMessageQueueStore()?.get(waiting.body.messageId)?.packageCommand).toBeDefined();

  releaseAnswer();
  for (const event of opencodeSimpleTurn(ran[0]!.nativeId, 'Done').slice(TURN_END))
    sidecar.emit(event);
  await expectHeld(waiting.body.messageId, 1);
});

it('holds one still waiting when the server restarts', async () => {
  await start('computer', 'blue ribbon');
  const waiting = await post('laptop', '@/made-up/plan.md');
  expect(waiting.status, JSON.stringify(waiting.body)).toBe(202);

  // A restart: the running turn and everything kept in memory are gone, the saved row is not.
  await runtime.interruptQuery(sessionId);
  resetMessageDispatcher();
  disposeProjector(sessionId);
  const projector = getOrCreateProjector(sessionId);
  expect(adoptQueuedMessages({ sessionId, projector, runtime, cwd: workspace })).toBe(1);
  await expectHeld(waiting.body.messageId, 1);
});
