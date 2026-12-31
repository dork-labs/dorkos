/**
 * What `agent.send` (`POST /api/messages`), an agent's own message over HTTP (`httpLaunchOf`) and
 * `session_start` hand on of the API key the work came from. The deps and chat ports boot builds,
 * the real agent token, run record and launch; only the runtime underneath and the agent registry
 * are doubles.
 *
 * @vitest-environment node
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono, type MiddlewareHandler } from 'hono';
import { agents, type Db } from '@dorkos/db';
import type { AgentRuntime, TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import { noopLogger } from '@dorkos/shared/logger';
import type { StreamEvent } from '@dorkos/shared/types';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import request from '@dorkos/test-utils/supertest';
import type { ApiEnv } from '../../http/api-chain.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { honoRequestFacts } from '../../http/request-facts.js';
import { initBoundary } from '../../lib/boundary.js';
import { AGENT_IDENTITY_HEADER } from '../../lib/http/agent-identity-header.js';
import { installPrograms } from '../../lib/program-reach/__tests__/program-fixture.js';
import { installProgramReach, LOWEST_LEVEL } from '../../lib/program-reach/program-reach.js';
import { resolveAgentIdentityFromHeaders } from '../../middleware/agent-identity.js';
import {
  httpLaunchOf,
  launcherTurnCeiling,
  limitedTurnQueueRefusal,
} from '../../routes/session-launcher.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../services/core/agent-identity/__tests__/agent-home-fixture.js';
import {
  holdTokenChat,
  initAgentIdentityService,
  resetAgentIdentityService,
} from '../../services/core/agent-identity/agent-identity-service.js';
import { setSessionAgentSources } from '../../services/core/agent-identity/session-agent.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { chatStartSpinOffToolsDomain } from '../../services/core/operator/agent-tools/start-spin-off-capability.js';
import { setProtectedAccountRoots } from '../../services/core/protected-paths/protected-path-roots.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { setRunningChats } from '../../services/core/turn-power/chat-row/chat-key-limit.js';
import { setContinuationHoldDb } from '../../services/core/turn-power/continuation-hold.js';
import { recordTurnLevels } from '../../services/core/turn-power/turn-levels.js';
import { outsiderStartCeiling } from '../../services/conversations/chat-messages/spin-off/facts.js';
import { setAgentPathLookup } from '../../services/mesh/agent-path-lookup.js';
import { writeSendPolicy } from '../../services/mesh/send-policy/send-policy-store.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../services/runtimes/claude-code/runtime-constants.js';
import { getRunRecord, installRunRecord, uninstallRunRecord } from '../../services/runs/index.js';
import { agentSendDomain, sendToAgent } from '../../services/runs/sends/send-capability.js';
import { dispatchSessionMessage } from '../../services/session/launch/launch-session.js';
import { resetMessageDispatcher } from '../../services/session/message-dispatcher.js';
import {
  MessageQueueStore,
  setMessageQueueStore,
} from '../../services/session/message-queue-store.js';
import { createComputerTurnPort } from '../../services/session/turn-port/computer-turn-port.js';
import { setRunAgentResolver } from '../../services/session/turn-port/index.js';
import { wireAgentHomes } from '../agent-facts.js';
import { startServices } from '../agent-tool-reach/session-start.js';
import { directSendDepsFor } from '../steps/agent-persona-deps.js';
import { chatTurnCapabilityDeps } from '../steps/work-graph.js';
// Hands the registry a room seat's required launch, as each boot does.
import '../../services/rooms/reseat/required-launch-store.js';

const OWL = '01JZAGENTAAA0000000000000A';
const FOX = '01JZAGENTBBB0000000000000B';
const KEY = 'key-build-bot';
/** What a key at each level hands the turn it starts. */
const ASK = { ...PROGRAM_LEVELS['Ask first'], byKey: true } as const;
const ACT = { ...PROGRAM_LEVELS.Act, byKey: true } as const;
/** What a caller with no key of its own hands the turn it starts. */
const READ = { ...LOWEST_LEVEL, byKey: true } as const;

const site = swappableServer();
let db: Db;
let root: string;
let foxHome: string;
let owlHome: string;
let runtime: FakeAgentRuntime;
let send: ReturnType<typeof directSendDepsFor>;
/** The chats running now, each with what ends its turn. */
let running: Map<string, () => void>;

/** The real chain step, which reads the agent token off the request. */
const resolving: MiddlewareHandler<ApiEnv> = async (c, next) => {
  const identity = await resolveAgentIdentityFromHeaders(
    Object.fromEntries(c.req.raw.headers.entries()),
    'test'
  );
  if (identity) c.set('agentIdentity', identity);
  await next();
};

/** Start a turn in one of Fox's chats, named by its folder alone, and leave it running. */
async function foxTurn(chat: string, limit?: TurnPermissionCeiling, trusted = true) {
  await dispatchSessionMessage({
    origin: { kind: 'interactive' },
    sessionId: chat,
    clientId: 'client',
    roomSessionPlace: undefined,
    request: { content: 'Ask Owl.', cwd: foxHome, runtime: runtime.type },
    launcher: limit ? { kind: 'program', keyId: KEY } : { kind: 'person' },
    ...(limit ? { permissionCeiling: limit } : {}),
    ...(trusted ? {} : { carriedMarks: { outsider: true } }),
    meshCore: undefined,
  } as never);
  await vi.waitFor(() => expect(running.has(chat)).toBe(true));
}

/** End a chat's running turn. */
async function endTurn(chat: string): Promise<void> {
  running.get(chat)!();
  running.delete(chat);
  await vi.waitFor(() => expect(getRunRecord()!.store.liveRunOf(chat)).toBeUndefined());
}

/** Fox's agent token, held by the process that runs `chat` when one is given. */
async function foxToken(chat?: string): Promise<string> {
  const token = await initAgentIdentityService(db).mint({ agentPath: foxHome, displayName: 'Fox' });
  if (chat) holdTokenChat(token, chat);
  return token;
}

/** Send to Owl over HTTP as Fox, and read the limit Owl's turn starts under. */
async function askOwl(token: string): Promise<unknown> {
  const res = await request(site.server)
    .post('/api/messages')
    .set(AGENT_IDENTITY_HEADER, token)
    .send({ to: OWL, words: 'Draft the notes.' });
  expect([res.status, res.body.caller?.kind]).toEqual([202, 'agent']);
  const payload = getRunRecord()!.effects.openStartOf(res.body.runId)?.payload as
    { permissionCeiling?: unknown } | undefined;
  expect(payload).toBeDefined();
  return payload!.permissionCeiling;
}

/** The launch and queue answers a message of Fox's own gets over HTTP. */
async function ownMessage(token: string) {
  const res = await request(site.server).get('/own-message').set(AGENT_IDENTITY_HEADER, token);
  expect([res.status, res.body.launch?.launcher.kind]).toEqual([200, 'agent']);
  return res.body as { launch: { permissionCeiling?: unknown }; queue: string | null };
}

/** The limit a chat Fox starts with `session_start` runs under. */
async function newChat(token: string): Promise<unknown> {
  const identity = await resolveAgentIdentityFromHeaders(
    { [AGENT_IDENTITY_HEADER]: token },
    'test'
  );
  let limit: unknown;
  const startSpinOff = async (_deps: unknown, _args: unknown, caller: () => object) => {
    const start = { chat: null, ...caller() } as Parameters<typeof outsiderStartCeiling>[1];
    limit = outsiderStartCeiling(startServices, start).permissionCeiling;
    return { content: [{ type: 'text', text: '{}' }] };
  };
  await chatStartSpinOffToolsDomain.capabilities[0]!.invoke(
    { operatorDeps: { coreReach: { startSpinOff } } } as never,
    { cwd: foxHome, prompt: 'Draft the notes.' },
    { identity } as never
  );
  return limit;
}

/** Each door, by the limit it hands on. */
const DOORS: [string, (token: string) => Promise<unknown>][] = [
  ['a send to another agent', askOwl],
  [
    'its own message over HTTP',
    async (token) => (await ownMessage(token)).launch.permissionCeiling,
  ],
  ['a new chat', newChat],
];

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'agent-send-limit-')));
  [foxHome, owlHome] = ['fox', 'owl'].map((name) => {
    mkdirSync(join(root, name));
    return join(root, name);
  }) as [string, string];
  vi.stubEnv('HOME', join(root, 'person'));
  vi.stubEnv('XDG_CONFIG_HOME', '');
  vi.stubEnv('DORK_HOME', join(root, 'person', '.dork'));
  setProtectedAccountRoots(() => [join(root, 'person', '.claude')]);
  mkdirSync(join(root, 'person', '.dork'), { recursive: true });
  initConfigManager(join(root, 'person', '.dork'));
  await initBoundary(root);

  db = installPrograms([{ id: KEY }]);
  runtime = new FakeAgentRuntime();
  running = new Map();
  runtime.getCapabilities.mockReturnValue({
    ...CLAUDE_CODE_CAPABILITIES,
    type: runtime.type,
  } as never);
  runtime.sendMessage.mockImplementation(async function* (chat: string) {
    yield { type: 'text_delta', data: { text: 'Working.' } } as StreamEvent;
    await new Promise<void>((resolve) => running.set(chat, resolve));
    yield { type: 'done', data: {} } as StreamEvent;
  });
  const team = [
    { id: OWL, name: 'Owl', projectPath: owlHome, runtime: runtime.type },
    { id: FOX, name: 'Fox', projectPath: foxHome, runtime: runtime.type },
  ];
  const at = new Date().toISOString();
  db.insert(agents)
    .values(team.map((agent) => ({ ...agent, registeredAt: at, updatedAt: at })))
    .run();
  const mesh = {
    get: (id: string) => team.find((agent) => agent.id === id),
    getByPath: (path: string) => team.find((agent) => agent.projectPath === path),
    getProjectPath: (id: string) => team.find((agent) => agent.id === id)?.projectPath,
    listWithPaths: () => team,
  };
  registerTestHomes([foxHome, owlHome]);
  setRunAgentResolver((folder) => mesh.getByPath(folder)?.id);
  setAgentPathLookup(mesh as never);
  wireAgentHomes({ meshCore: mesh } as never, db, join(root, 'person', '.dork'));
  runtime.getSessionCwd = (chat) => (running.has(chat) ? foxHome : undefined);
  setContinuationHoldDb(db);
  setMessageQueueStore(new MessageQueueStore(db));
  runtimeRegistry.setDb(db);
  runtimeRegistry.register(
    recordTurnLevels(runtime as unknown as AgentRuntime, () => 'bypassPermissions')
  );
  runtimeRegistry.setDefault(runtime.type);
  const policy = { programs: { mode: 'all' }, agents: { mode: 'all' }, outsidePeers: false };
  writeSendPolicy(db, OWL, policy as never, 'owner-1');
  installRunRecord(db, {
    epoch: '01BOOTEPOCHAGENTSEND000001',
    agentHome: () => mesh.getProjectPath,
    computer: () =>
      createComputerTurnPort({ meshCore: () => mesh, roomSessionPlace: () => undefined }),
  });
  const { chatTurnDeps } = chatTurnCapabilityDeps(() => mesh as never);
  send = directSendDepsFor(db, () => mesh as never, chatTurnDeps);
  const own = new Hono<ApiEnv>().get('/own-message', (c) => {
    const facts = honoRequestFacts(c as never);
    return c.json({ launch: httpLaunchOf(facts), queue: limitedTurnQueueRefusal(facts) });
  });
  site.mount(
    honoGroupListener([capabilityGroup(agentSendDomain, send), { path: '/', routes: own }], {
      before: resolving,
    })
  );
});

afterEach(() => {
  for (const end of running.values()) end();
  uninstallRunRecord();
  resetMessageDispatcher();
  setMessageQueueStore(undefined);
  setRunAgentResolver(undefined);
  setAgentPathLookup(undefined);
  setSessionAgentSources(undefined);
  setRunningChats(undefined);
  setContinuationHoldDb(undefined);
  resetAgentIdentityService();
  installProgramReach(null);
  clearTestHomes();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it('runs the other agent’s turn within the key’s limit, from a first turn and a later one', async () => {
  const chat = crypto.randomUUID();
  const token = await foxToken(chat);
  for (const turn of [1, 2]) {
    await foxTurn(chat, ACT);
    expect(await askOwl(token)).toEqual(ACT);
    await getRunRecord()!.worker.runOnce();
    await vi.waitFor(() => expect(runtime.sendMessage).toHaveBeenCalledTimes(turn * 2));
    expect(runtime.sendMessage.mock.lastCall![2]).toMatchObject({
      cwd: owlHome,
      permissionCeiling: ACT,
    });
    await endTurn(chat);
  }
});

describe.each(DOORS)('%s', (_door, limitOf) => {
  it('stays read only from a turn a caller DorkOS can’t identify started', async () => {
    const chat = crypto.randomUUID();
    const token = await foxToken(chat);
    const { permissionCeiling } = launcherTurnCeiling({ kind: 'unidentified' }, {} as never);
    await foxTurn(chat, permissionCeiling, false);
    expect(await limitOf(token)).toEqual(READ);
  });

  it.each(['override-key', 'local-token'] as const)(
    'stays read only from a turn the MCP %s started',
    async (credential) => {
      const policy = { programs: { mode: 'all' }, agents: { mode: 'none' }, outsidePeers: true };
      writeSendPolicy(db, FOX, policy as never, 'owner-1');
      const caller = { kind: 'peer', credential } as const;
      const sent = await sendToAgent(
        { logger: noopLogger, ...send },
        { to: FOX, words: 'Ask Owl.' },
        { caller } as never
      );
      await getRunRecord()!.worker.runOnce();
      await vi.waitFor(() => expect(running.size).toBe(1));
      expect(await limitOf(await foxToken(sent.chat.slice('dork:chat:'.length)))).toEqual(READ);
    }
  );

  it.each([
    ['Ask first', ASK, true],
    ['Act', ACT, true],
    ['Act, its words not trusted', ACT, false],
  ])('carries a key at %s from the chat the token names', async (_level, limit, trusted) => {
    const chat = crypto.randomUUID();
    const token = await foxToken(chat);
    await foxTurn(chat, limit, trusted);
    expect(await limitOf(token)).toEqual(limit);
    await endTurn(chat);
    expect(await limitOf(token)).toEqual(limit);
  });

  it('carries every key behind a running turn when the token names no chat', async () => {
    const token = await foxToken();
    await foxTurn(crypto.randomUUID());
    expect(await limitOf(token)).toBeUndefined();
    await foxTurn(crypto.randomUUID(), ACT);
    expect(await limitOf(token)).toEqual(ACT);
    await foxTurn(crypto.randomUUID(), ASK);
    expect([await limitOf(token)].flat()).toEqual(expect.arrayContaining([ACT, ASK]));
  });

  it('carries no limit from a person’s turn, whatever the agent’s other chats run', async () => {
    const mine = crypto.randomUUID();
    await foxTurn(crypto.randomUUID(), ACT);
    await foxTurn(mine);
    expect(await limitOf(await foxToken(mine))).toBeUndefined();
  });
});

it('lets an agent change its waiting messages unless a key’s limit holds its turn', async () => {
  const [mine, keys] = [crypto.randomUUID(), crypto.randomUUID()];
  await foxTurn(keys, ACT);
  await foxTurn(mine);
  expect((await ownMessage(await foxToken(mine))).queue).toBeNull();
  expect((await ownMessage(await foxToken(keys))).queue).toContain('A turn under limits');
});
