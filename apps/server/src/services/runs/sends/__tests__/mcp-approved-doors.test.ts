/**
 * An approved `agent_send` and `runs_halt` over `/mcp` keep their caller (spec
 * `send-to-an-agent` §6.2, P52, D11), a peer's stop is recorded by its credential's
 * kind (§9.6), and an agent that reads a reply there has its turn marked (P43). A
 * send there carries what its caller's own work does (P6), and one from the network
 * is held to the runtime's default. The real endpoint, gate, approvals, run record
 * and turn marks; only the credential check before `/mcp` is stood in for.
 *
 * @vitest-environment node
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Hono } from 'hono';
import { ulid } from 'ulidx';
import { z } from 'zod';
import { agentSends, sessionMetadata, type Db } from '@dorkos/db';
import type { AgentRuntime, MessageOpts, TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import { noopLogger } from '@dorkos/shared/logger';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import type { StreamEvent } from '@dorkos/shared/types';
import { createTestDb } from '@dorkos/test-utils/db';
import { honoListener, swappableServer } from '@dorkos/test-utils/listening-server';
import type { ApiEnv } from '../../../../http/api-chain.js';
import { apiRequestBody } from '../../../../http/request-body.js';
import { keyUser } from '../../../../lib/program-reach/__tests__/program-fixture.js';
import { createMcpEndpoint } from '../../../../routes/mcp.js';
import type { AgentToolDeps } from '../../../core/agent-tool-kit/agent-tool-kit.js';
import { setAgentHomeRegistry } from '../../../core/agent-identity/agent-home.js';
import { ApprovalService } from '../../../core/approvals/index.js';
import {
  composeRegistry,
  defineCapability,
  initCapabilityTierGate,
  resetCapabilityTierGate,
  resetPermissionGate,
  type CapabilityHandlerContext,
} from '../../../core/capabilities/index.js';
import { callerChatOf } from '../../../core/capabilities/context/caller-chat.js';
import { markCallerTurnWithSources } from '../../../core/capabilities/mark-caller-turn.js';
import { initPermissionGate } from '../../../core/capabilities/permission-enforcement.js';
import { initConfigManager } from '../../../core/config-manager.js';
import {
  everOutsideOf,
  setEverOutsideDb,
} from '../../../core/turn-power/mark-record/ever-outside.js';
import { eventFanOut } from '../../../core/event-fan-out.js';
import { markIngress } from '../../../core/remote/ingress-mark.js';
import { createExternalMcpServer } from '../../../core/mcp-server.js';
import {
  chatHoldsOutsideText,
  chatReadSources,
} from '../../../core/turn-power/chat-outside-words.js';
import { setContinuationHoldDb } from '../../../core/turn-power/continuation-hold.js';
import { resetChosenTurns } from '../../../core/turn-power/full-autonomy.js';
import type { TurnMarks } from '../../../core/turn-power/turn-marks.js';
import { resetLiveOutsiderTurns } from '../../../core/turn-power/live-outsider-turns.js';
import {
  markRunningTurnOutsider,
  marksOf,
  recordTurnLevels,
} from '../../../core/turn-power/turn-levels.js';
import { marksHold } from '../../../core/turn-power/turn-marks.js';
import { renderChatMessage } from '../../../conversations/chat-messages/chat-message-fence.js';
import { setAgentPathLookup } from '../../../mesh/agent-path-lookup.js';
import { writeSendPolicy } from '../../../mesh/send-policy/send-policy-store.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import { holdRun, releaseRun } from '../../../session/turn-port/facts.js';
import { directSendDepsFor } from '../../../../startup/steps/agent-persona-deps.js';
import { createRunFactsSink } from '../../run-facts-sink.js';
import { runDoorCapabilities } from '../run-doors.js';
import { agentSendDomain } from '../send-capability.js';
import {
  AGENT,
  ceilingOf,
  OTHER_AGENT,
  OWNER,
  runRow,
  sendWorld,
  type SendWorld,
} from './send-fixture.js';

const KEY = 'key-build-bot';
const OTHER_KEY = 'key-docs-bot';
/** A key its owner raised to {@link RAISED}, its words trusted. */
const RAISED_KEY = 'key-raised-bot';
const RAISED = PROGRAM_LEVELS.Act;
/** The bearer the stand-in admits as the local token's peer. */
const LOCAL_TOKEN = 'local-token-value-made-up';
const FOX_PATH = '/agents/fox';
const WREN_PATH = '/agents/wren';
const WORDS = { to: AGENT, words: 'Draft the release notes.' };

let home: string;
let world: SendWorld;
let approvals: ApprovalService;
let messages: 'ask' | 'allowed';
let probed: CapabilityHandlerContext | undefined;
/** The chat Fox's token names. */
let foxChat: string;
const clients: Client[] = [];
const held: string[] = [];
const site = swappableServer();

/** Another capability that asks, and says nothing about its caller. */
const probeDomain = {
  name: 'probe',
  capabilities: [
    defineCapability({
      id: 'probe.act',
      title: 'Probe',
      description: 'Records its caller.',
      tier: 'act',
      area: 'messages',
      approvalDisplayFields: [],
      input: z.object({}),
      output: z.object({}),
      surfaces: { mcp: { toolName: 'probe_act', servers: ['external'] } },
      invoke: async (_deps, _input, context) => {
        probed = context;
        return {};
      },
    }),
  ],
};

/** The real endpoint, behind a stand-in for the credential check, which says what each one proves. */
function mountMcp(): void {
  const registry = composeRegistry(
    [agentSendDomain, { name: 'runs', capabilities: runDoorCapabilities }, probeDomain],
    { logger: noopLogger, directSendDeps: world.deps }
  );
  const app = new Hono<ApiEnv>();
  app.use(apiRequestBody());
  app.use(async (c, next) => {
    // As the network listener marks what it admits.
    if (c.req.header('x-test-listener') === 'network') markIngress(c.env.incoming, 'lan');
    const bearer = c.req.header('authorization')?.replace(/^Bearer /u, '');
    if (bearer === LOCAL_TOKEN) c.set('mcpPeer', 'local-token');
    else if (bearer) c.set('user', keyUser(bearer));
    if (c.req.header('x-dorkos-agent') === 'fox') {
      // As the identity step resolves a live token: it names its chat, and no `sessionId`.
      c.set('agentIdentity', {
        agentPath: FOX_PATH,
        displayName: 'Fox',
        createdAt: '2026-12-01T12:00:00.000Z',
        chatId: foxChat,
      });
    }
    await next();
  });
  const deps = { defaultCwd: '/nowhere', dorkHome: '/nowhere' } as unknown as AgentToolDeps;
  app.route(
    '/mcp',
    createMcpEndpoint((caller) =>
      createExternalMcpServer(
        deps,
        undefined,
        registry,
        caller.identity,
        caller,
        caller.agentIdentityPresented,
        undefined,
        caller.seatScope
      )
    )
  );
  site.mount(honoListener(app));
}

/** An MCP client that sends these headers on every call. */
async function client(headers: Record<string, string>): Promise<Client> {
  const { port } = site.server.address() as AddressInfo;
  const made = new Client({ name: 'mcp-approved-doors-test', version: '1.0.0' });
  const url = new URL(`http://localhost:${port}/mcp`);
  await made.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }));
  clients.push(made);
  return made;
}
const program = (key: string) => client({ Authorization: `Bearer ${key}` });
const fox = () => client({ 'X-DorkOS-Agent': 'fox' });

/** One tool call's JSON answer. */
async function tool(from: Client, name: string, args: object, approvalToken?: string) {
  const result = (await from.callTool({
    name,
    arguments: { ...args, ...(approvalToken ? { approvalToken } : {}) },
  })) as { content: { text: string }[] };
  return JSON.parse(result.content[0]!.text) as Record<string, unknown>;
}

/** Ask, have the person say yes, and answer the token the retry carries. */
async function approved(from: Client, name: string, args: object): Promise<string> {
  const asked = await tool(from, name, args);
  expect(asked.status).toBe('approval_required');
  expect(approvals.grant(asked.approvalId as string)).toBeUndefined();
  return asked.approvalToken as string;
}

const sends = () => world.db.select().from(agentSends).all();

/** A chat born in this process, running one turn at Full autonomy. */
async function liveChat(holds: Db, name: string, opts: Partial<MessageOpts> = {}): Promise<string> {
  const sessionId = `${name}-${ulid()}`;
  holds.insert(sessionMetadata).values({ sessionId, createdAt: new Date().toISOString() }).run();
  const runtime = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => 'bypassPermissions'
  );
  for await (const _event of runtime.sendMessage(sessionId, 'hi', opts as MessageOpts)) {
    // drain
  }
  return sessionId;
}

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'dorkos-mcp-approved-doors-'));
  initConfigManager(home);
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

beforeEach(() => {
  probed = undefined;
  messages = 'ask';
  foxChat = 'chat-fox';
  approvals = new ApprovalService(createTestDb());
  initCapabilityTierGate({ approvals });
  initPermissionGate({
    readConfig: () => ({
      preset: 'trusted',
      defaults: { areas: { messages }, actions: {} },
    }),
    readAgentPermissions: async () => undefined,
  });
  setAgentPathLookup({
    getByPath: (path: string) => (path === FOX_PATH ? { id: OTHER_AGENT } : undefined),
  } as never);
  setAgentHomeRegistry({
    isRegisteredHome: (dir) => dir === FOX_PATH,
    listRegisteredHomes: () => [FOX_PATH],
    managedWorkspaceOwner: () => null,
    roomsDir: null,
  });
  world = sendWorld([
    { id: KEY },
    { id: OTHER_KEY },
    {
      id: RAISED_KEY,
      row: { reach: 'own', levelJson: JSON.stringify(RAISED), wordsTrusted: true },
    },
  ]);
  writeSendPolicy(
    world.db,
    AGENT,
    { programs: { mode: 'all' }, agents: { mode: 'all' }, outsidePeers: true },
    OWNER
  );
  mountMcp();
});

afterEach(async () => {
  await Promise.all(clients.splice(0).map((made) => made.close()));
  for (const runId of held.splice(0)) releaseRun(runId);
  setAgentPathLookup(undefined);
  setAgentHomeRegistry(undefined);
  resetCapabilityTierGate();
  resetPermissionGate();
  vi.restoreAllMocks();
});

describe('an approved call on /mcp', () => {
  it.each([
    ['a program', () => program(KEY), `program:${KEY}`],
    ['an agent', fox, `agent:${OTHER_AGENT}`],
  ])('sends once for %s that asked, as itself', async (_name, connect, callerKey) => {
    const asker = await connect();
    const token = await approved(asker, 'agent_send', WORDS);
    expect(sends()).toEqual([]);
    const sent = await tool(asker, 'agent_send', WORDS, token);
    expect(sent.runId).toBe(sends()[0]!.runId);
    expect(sends()).toMatchObject([{ callerKey }]);
  });

  it('fits no other caller, and stays unspent for its own', async () => {
    const bot = await program(KEY);
    const token = await approved(bot, 'agent_send', WORDS);
    for (const other of [await program(OTHER_KEY), await fox()]) {
      const refused = await tool(other, 'agent_send', WORDS, token);
      expect([refused.status, refused.reason]).toEqual(['approval_required', 'wrong_action']);
    }
    expect(sends()).toEqual([]);
    await tool(bot, 'agent_send', WORDS, token);
    expect(sends()).toMatchObject([{ callerKey: `program:${KEY}` }]);
  });

  it('stops a run for the program that asked, and for no other caller', async () => {
    const bot = await program(KEY);
    const token = await approved(bot, 'agent_send', WORDS);
    const { runId } = (await tool(bot, 'agent_send', WORDS, token)) as { runId: string };
    const stop = await approved(bot, 'runs_halt', { runId });
    const refused = await tool(await program(OTHER_KEY), 'runs_halt', { runId }, stop);
    expect(refused.reason).toBe('wrong_action');
    expect(runRow(world.db, runId).status).toBe('queued');
    expect(await tool(bot, 'runs_halt', { runId }, stop)).toMatchObject({ stopped: true });
  });

  it('names no caller on any other capability’s retry', async () => {
    // An agent, because a made-up action has no answer for a key.
    const agent = await fox();
    await tool(agent, 'probe_act', {}, await approved(agent, 'probe_act', {}));
    expect(probed).toBeDefined();
    expect(probed!.caller).toBeUndefined();
  });
});

describe('a peer on /mcp', () => {
  it('asks its run to stop, recorded by the kind of credential and never the credential', async () => {
    messages = 'allowed';
    const peer = await program(LOCAL_TOKEN);
    const { runId } = (await tool(peer, 'agent_send', WORDS)) as { runId: string };
    const { store } = world.record;
    // Held, as a launch under way is, so it is not retired as dead.
    holdRun(runId);
    held.push(runId);
    store.move(store.get(runId)!, 'starting', store.lease());
    // Still starting: nothing has stopped yet, and the stop is on the record.
    expect(await tool(peer, 'runs_halt', { runId })).toMatchObject({
      status: 'starting',
      stopped: false,
    });
    const run = store.get(runId)!;
    expect(run.endingDetail.stopRequests).toMatchObject([{ via: 'stop', by: 'peer:local-token' }]);
    expect(JSON.stringify(run)).not.toContain(LOCAL_TOKEN);
  });
});

describe('a send on /mcp carries what holds its caller', () => {
  beforeEach(() => {
    messages = 'allowed';
  });

  it('holds a raised key’s send from the network to the runtime’s default', async () => {
    const network = await client({
      Authorization: `Bearer ${RAISED_KEY}`,
      'X-Test-Listener': 'network',
    });
    const held = (await tool(network, 'agent_send', WORDS)) as { runId: string };
    expect(ceilingOf(world, held.runId)).toEqual(['runtime-default', { ...RAISED, byKey: true }]);

    const local = await program(RAISED_KEY);
    const free = (await tool(local, 'agent_send', WORDS)) as { runId: string };
    expect(ceilingOf(world, free.runId)).toEqual({ ...RAISED, byKey: true });
  });

  it('carries a marked agent’s mark, and none from an unmarked one (P6)', async () => {
    resetChosenTurns();
    resetLiveOutsiderTurns();
    vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
    const holds = createTestDb();
    setContinuationHoldDb(holds);
    setEverOutsideDb(holds);
    onTestFinished(() => setEverOutsideDb(undefined));
    foxChat = await liveChat(holds, 'fox');
    // The hold as boot works it out, from the chat Fox's token names.
    const boot = directSendDepsFor(world.db, () => undefined, {} as never).directSendDeps;
    Object.assign(world.deps, {
      callingChat: async () => ({ chatId: foxChat, agentPath: FOX_PATH }),
      agentTurnHold: boot.agentTurnHold,
      carryRecord: boot.carryRecord,
    });
    const agent = await fox();

    const clean = (await tool(agent, 'agent_send', WORDS)) as { runId: string };
    expect(runRow(world.db, clean.runId)).toMatchObject({ origin: { marked: false }, marks: null });
    expect(everOutsideOf(runRow(world.db, clean.runId).sessionId!)).toEqual([]);

    markRunningTurnOutsider(foxChat, FOX_PATH, { kind: 'web', tool: 'WebFetch' });
    const marked = (await tool(agent, 'agent_send', WORDS)) as { runId: string };
    expect(runRow(world.db, marked.runId)).toMatchObject({
      origin: { caller: 'agent', marked: true },
      marks: { outsider: true },
    });
    expect(everOutsideOf(runRow(world.db, marked.runId).sessionId!)).toEqual([{ kind: 'web' }]);
  });
});

describe('an agent’s send on /mcp during an API key’s turn', () => {
  it.each([
    ...(['Read only', 'Ask first', 'Act'] as const).flatMap((level) => [
      { who: `a key at ${level}`, limit: { ...PROGRAM_LEVELS[level], byKey: true as const } },
      {
        who: `a key at ${level}, its words not trusted`,
        limit: { ...PROGRAM_LEVELS[level], byKey: true as const },
        carriedMarks: { outsider: true as const },
      },
    ]),
    { who: 'a key at Full autonomy', limit: PROGRAM_LEVELS['Full autonomy'], want: 'none' },
    { who: 'a person', limit: undefined, want: 'none' },
  ] as { who: string; limit?: TurnPermissionLevel; carriedMarks?: TurnMarks; want?: 'none' }[])(
    'starts its turn under the limit of $who',
    async ({ limit, carriedMarks, want }) => {
      messages = 'allowed';
      resetChosenTurns();
      resetLiveOutsiderTurns();
      vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
      const holds = createTestDb();
      setContinuationHoldDb(holds);
      foxChat = await liveChat(holds, 'fox', {
        ...(limit ? { permissionCeiling: limit } : {}),
        ...(carriedMarks ? { carriedMarks } : {}),
      });
      const boot = directSendDepsFor(world.db, () => undefined, {} as never).directSendDeps;
      Object.assign(world.deps, {
        callingChat: async () => ({ chatId: foxChat, agentPath: FOX_PATH }),
        agentTurnHold: boot.agentTurnHold,
      });
      const sent = (await tool(await fox(), 'agent_send', WORDS)) as { runId: string };
      const bounds = [ceilingOf(world, sent.runId)].flat();
      if (want === 'none') expect(bounds).toEqual([undefined]);
      else expect(bounds).toContainEqual(limit);
    }
  );
});

describe('an agent reading a reply on /mcp (P43)', () => {
  it.each([
    ['held words from outside', true],
    ['only held the team’s words', false],
  ])('reads it fenced, its turn marked only when the run’s chat %s', async (_name, outside) => {
    messages = 'allowed';
    resetChosenTurns();
    resetLiveOutsiderTurns();
    vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
    const holds = createTestDb();
    setContinuationHoldDb(holds);
    foxChat = await liveChat(holds, 'fox');
    const reader = await fox();
    const { runId } = (await tool(reader, 'agent_send', WORDS)) as { runId: string };
    const { sessionId } = world.record.port.get(runId)!;
    holds.insert(sessionMetadata).values({ sessionId, createdAt: new Date().toISOString() }).run();
    if (outside) {
      markRunningTurnOutsider(sessionId, WREN_PATH, { kind: 'web', tool: 'WebFetch' });
    }
    const { report } = createRunFactsSink(world.record.store);
    const base = { runId, sessionId, runtime: 'claude-code', runtimeTurnRef: 1 };
    report({ kind: 'started', ...base, openedBy: 'caller' });
    const timestamp = world.record.port.get(runId)!.startedAt!;
    // As boot wires them (`startup/steps/agent-persona-deps.ts`); the history is the runtime's.
    Object.assign(world.deps, {
      chatHistory: async () => [
        { id: 'a1', role: 'assistant', content: 'Three things shipped.', timestamp },
      ],
      fenceReply: (from: { agentId: string | null; chatId: string }, text: string) =>
        renderChatMessage({ agentName: 'Owl', chatTitle: null, ...from }, 'report', text).text,
      holdsOutsideWords: chatHoldsOutsideText,
      callingChat: async (context: CapabilityHandlerContext) => {
        const chat = await callerChatOf(
          {
            agentIdForPath: (path) => (path === FOX_PATH ? OTHER_AGENT : undefined),
            resolveChat: (id) => id,
            liveRun: () => ({ agentId: OTHER_AGENT }),
            projectorBusy: () => false,
            chatAgentPath: async () => FOX_PATH,
          },
          context
        );
        return chat.ok ? chat : undefined;
      },
      markChatRead: (chat: { chatId: string; agentPath: string }, chatId: string) =>
        markCallerTurnWithSources(
          { sessionId: chat.chatId, identity: { agentPath: chat.agentPath } },
          chatReadSources(chatId),
          'runs.get'
        ),
    });
    report({ kind: 'ended', runId, ending: 'completed' });

    const { reply } = (await tool(reader, 'runs_get', { runId })) as {
      reply: { text: string; outsideWords: boolean };
    };
    expect(reply.text).toContain('Three things shipped.');
    expect(reply.text).toContain('A message from a teammate agent');
    expect(reply.outsideWords).toBe(outside);
    expect(marksHold(marksOf(foxChat, FOX_PATH))).toBe(outside);
  });
});
