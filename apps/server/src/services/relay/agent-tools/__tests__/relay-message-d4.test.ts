/**
 * Proof D4 for the relay messaging and chat route tools (spec
 * `computer-side-starts-alone` §8, C9b): on both real servers each keeps its words,
 * gate rows and annotations; the two lists need the local token; services, reach,
 * the create rule and the verified sender are pinned; then Security's term 2.
 *
 * @module services/relay/agent-tools/__tests__/relay-message-d4
 */
import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { createTestDb } from '@dorkos/test-utils/db';
import { noopLogger } from '@dorkos/shared/logger';
import type { PermissionConfigInput } from '@dorkos/shared/permissions';
import { searchHintFrom } from '../../../runtimes/shared/tools/tool-exposure-policy.js';
import { createDorkOsToolServer } from '../../../runtimes/claude-code/mcp-tools/index.js';
import { createExternalMcpServer } from '../../../core/mcp-server.js';
import {
  GUARDED_READ_ONLY_TOOL_NAMES,
  readOnlyMcpToolNamesOf,
} from '../../../core/external-mcp/tool-security.js';
import type { AgentToolDeps } from '../../../core/agent-tool-kit/agent-tool-kit.js';
import { ApprovalService } from '../../../core/approvals/index.js';
import { eventFanOut } from '../../../core/event-fan-out.js';
import { composeRegistry } from '../../../core/capabilities/registry.js';
import { invokeCapabilityAsMcpResult } from '../../../core/capabilities/mcp-projection.js';
import {
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../../core/capabilities/tier-enforcement.js';
import {
  initPermissionGate,
  resetPermissionGate,
} from '../../../core/capabilities/permission-enforcement.js';
import type { AgentIdentity } from '../../../core/agent-identity/index.js';
import { createRelayToolReach } from '../../../../startup/agent-tool-reach/relay-tool-reach.js';
import { bindingCreateRaises as bindingBodyRaises } from '../../../../routes/relay-binding-step-up.js';
import {
  BINDING_TOOL_NAMES,
  RELAY_MESSAGE_TOOL_NAMES,
  relayMessageAgentToolsDomain,
} from '../relay-message-capabilities.js';
import { senderIdentityOf } from '../relay-message-tools.js';

const NAMES = [...RELAY_MESSAGE_TOOL_NAMES, ...BINDING_TOOL_NAMES] as const;
type Name = (typeof NAMES)[number];

/**
 * The hand table's rows and inputs, as they stood before C9b (the hand table, gone since C9b), except the
 * two route cards, which name the connection, the chat and the route as such (`approvalView`).
 */
const HAND: Record<
  Name,
  {
    tier: 'observe' | 'act';
    area: string;
    title: string;
    fields?: string[];
    input: string[];
    external: boolean;
  }
> = {
  relay_list_endpoints: {
    tier: 'observe',
    area: 'messages',
    title: 'List message endpoints',
    input: [],
    external: true,
  },
  relay_notify_user: {
    tier: 'act',
    area: 'messages',
    title: 'Send the person a message',
    fields: ['channel', 'message'],
    input: ['message', 'channel'],
    external: false,
  },
  binding_list: {
    tier: 'observe',
    area: 'connections',
    title: 'List chat routes',
    input: [],
    external: true,
  },
  binding_create: {
    tier: 'act',
    area: 'connections',
    title: 'Create a chat route',
    fields: ['connection', 'agentId', 'chat'],
    input: ['adapterId', 'agentId', 'sessionStrategy', 'chatId', 'channelType', 'label'],
    external: true,
  },
  binding_delete: {
    tier: 'act',
    area: 'connections',
    title: 'Remove a chat route',
    fields: ['route'],
    input: ['id'],
    external: true,
  },
  binding_list_sessions: {
    tier: 'observe',
    area: 'connections',
    title: 'List active chats',
    input: ['bindingId'],
    external: false,
  },
};

/** The external annotations each hand tool's preset gave it (`mcp-tool-metadata.ts`). */
const READ_LOCAL = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
const PRESETS: Partial<Record<Name, Record<string, boolean>>> = {
  relay_list_endpoints: READ_LOCAL,
  binding_list: READ_LOCAL,
  binding_create: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
  binding_delete: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },
};

const AGENT: AgentIdentity = {
  agentPath: '/made-up/agents/wren',
  displayName: 'Wren',
  createdAt: '2026-11-01T00:00:00.000Z',
};
const BINDING = {
  id: 'b-1',
  adapterId: 'tg-main',
  agentId: 'agent-wren',
  sessionStrategy: 'per-chat',
  label: 'Main',
  canInitiate: true,
  canReply: true,
  canReceive: true,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
};

const relayCore = {
  listEndpoints: vi.fn(() => []),
  getDispatchInboxTtlMs: vi.fn(() => 1_800_000),
  publish: vi.fn(async () => ({ messageId: 'msg-1', deliveredTo: 1 })),
};
const bindingStore = {
  getAll: vi.fn(() => [BINDING]),
  getById: vi.fn(() => BINDING),
  create: vi.fn(async () => BINDING),
  delete: vi.fn(async () => true),
};
const bindingRouter = {
  getAllSessions: vi.fn(() => []),
  getSessionsByBinding: vi.fn(() => []),
};
const adapterManager = { listAdapters: vi.fn(() => []) };
const meshCore = {
  getSubjectByPath: vi.fn((p: string) =>
    p === AGENT.agentPath
      ? { subject: 'relay.agent.ns.agent-wren', agentId: 'agent-wren' }
      : undefined
  ),
  get: vi.fn(() => ({ name: 'wren', displayName: 'Wren' })),
};

/** Tool deps with Relay, the chat-connection manager and the reach, each on or off. */
function deps(opts: { relay?: boolean; chats?: boolean; reach?: boolean } = {}): AgentToolDeps {
  return {
    transcriptReader: { listSessions: async () => [] },
    defaultCwd: '/tmp/d4',
    dorkHome: '/tmp/d4-home',
    meshCore,
    ...(opts.relay === false ? {} : { relayCore }),
    ...(opts.chats === false ? {} : { bindingStore, bindingRouter, adapterManager }),
    ...(opts.reach === false ? {} : { relayReach: createRelayToolReach() }),
  } as unknown as AgentToolDeps;
}

/** A registered tool, as the MCP SDK keeps it. */
interface Registered {
  description?: string;
  inputSchema?: { shape?: Record<string, unknown> };
  annotations?: Record<string, boolean>;
  _meta?: Record<string, unknown>;
  handler: (args: unknown, extra: unknown) => Promise<CallToolResult>;
}

const registered = (server: unknown) =>
  (server as { _registeredTools: Record<string, Registered> })._registeredTools;
const payloadOf = (result: CallToolResult) =>
  JSON.parse((result.content[0] as { text: string }).text) as Record<string, unknown>;
const capabilityOf = (name: string) =>
  relayMessageAgentToolsDomain.capabilities.find((c) => c.gateActionId === name)!;

const inSession = registered(createDorkOsToolServer(deps()).instance);
const external = registered(createExternalMcpServer(deps()));

beforeEach(() => vi.clearAllMocks());

describe.each(NAMES)('%s (D4)', (name) => {
  const capability = capabilityOf(name);
  const row = HAND[name];
  const servers = row.external ? [inSession, external] : [inSession];

  it('keeps its name and words, its search hint, and the servers it was on', () => {
    for (const server of servers) expect(server[name]?.description).toBe(capability.description);
    expect(inSession[name]!._meta?.['anthropic/searchHint']).toBe(
      searchHintFrom(capability.description)
    );
    if (!row.external) expect(external[name]).toBeUndefined();
  });

  it('keeps its audit name, tier, area, card title and card fields', () => {
    expect(capability.auditAction).toBe(`mcp.${name}`);
    expect(capability.tier).toBe(row.tier);
    expect(capability.area).toBe(row.area);
    expect(capability.title).toBe(row.title);
    expect(capability.approvalDisplayFields).toEqual(row.fields);
  });

  it('lists the same input, plus approvalToken only where it can ask', () => {
    for (const server of servers) {
      const keys = Object.keys(server[name]!.inputSchema?.shape ?? {}).sort();
      const expected = [...row.input, ...(row.tier === 'observe' ? [] : ['approvalToken'])];
      expect(keys).toEqual(expected.sort());
    }
  });

  it('keeps its external annotations; none is tokenless, and the two lists are guarded', () => {
    if (row.external) expect(external[name]!.annotations).toEqual(PRESETS[name]);
    const guarded = name === 'relay_list_endpoints' || name === 'binding_list';
    expect(readOnlyMcpToolNamesOf(relayMessageAgentToolsDomain).has(name)).toBe(false);
    expect(GUARDED_READ_ONLY_TOOL_NAMES.has(name)).toBe(guarded);
  });
});

describe('the relay messaging and chat route tools beside one another (D4)', () => {
  it('still answer a call with an extra unknown argument', async () => {
    for (const server of [inSession, external]) {
      const result = await server.binding_delete!.handler({ id: 'b-1', bogus: 1 }, {});
      expect(payloadOf(result)).toEqual({ result: 'Deleted', id: 'b-1' });
    }
    expect(bindingStore.delete).toHaveBeenCalledWith('b-1');
  });

  it('are listed only while the service each needs runs, and refuse by name otherwise', async () => {
    const noRelay = [
      registered(createDorkOsToolServer(deps({ relay: false })).instance),
      registered(createExternalMcpServer(deps({ relay: false }))),
    ];
    for (const server of noRelay) {
      for (const name of RELAY_MESSAGE_TOOL_NAMES) expect(server[name], name).toBeUndefined();
    }
    expect(noRelay[0]!.binding_list).toBeDefined();
    const noChats = [
      registered(createDorkOsToolServer(deps({ chats: false })).instance),
      registered(createExternalMcpServer(deps({ chats: false }))),
    ];
    for (const server of noChats) {
      for (const name of [...BINDING_TOOL_NAMES, 'relay_notify_user']) {
        expect(server[name], name).toBeUndefined();
      }
    }
    expect(noChats[0]!.relay_list_endpoints).toBeDefined();

    const registry = composeRegistry([relayMessageAgentToolsDomain], {
      logger: noopLogger,
      operatorDeps: deps({ chats: false }),
      runningServices: () => new Set(['relay'] as const),
    });
    const refused = await invokeCapabilityAsMcpResult(
      registry,
      'relay.notify_user',
      { message: 'hi' },
      { identity: AGENT, mcpServer: 'in-session' }
    );
    expect(payloadOf(refused)).toEqual({
      error: 'Chat connections are off. Turn on Agent messaging in Settings, under Tools.',
      code: 'SERVICE_NOT_RUNNING',
      service: 'chat-connections',
    });
  });

  it('refuse a note, a chat list and a new route with nothing wired to reach', async () => {
    const registry = composeRegistry([relayMessageAgentToolsDomain], {
      logger: noopLogger,
      operatorDeps: deps({ reach: false }),
      runningServices: () => new Set(['relay', 'chat-connections'] as const),
    });
    for (const [id, args] of [
      ['relay.notify_user', { message: 'hi' }],
      ['relay.list_binding_chats', {}],
      ['relay.create_binding', { adapterId: 'tg-main', agentId: 'agent-wren' }],
    ] as const) {
      const result = await invokeCapabilityAsMcpResult(registry, id, args, { identity: AGENT });
      expect(payloadOf(result), id).toMatchObject({ code: 'RELAY_UNWIRED' });
    }
    expect(relayCore.publish).not.toHaveBeenCalled();
    expect(bindingStore.create).not.toHaveBeenCalled();
  });

  it('judge a new route by the HTTP door’s own rule: what it would hold, the tool cannot ask for', async () => {
    const registry = composeRegistry([relayMessageAgentToolsDomain], {
      logger: noopLogger,
      operatorDeps: deps(),
      runningServices: () => new Set(['chat-connections'] as const),
    });
    const create = (args: Record<string, unknown>) =>
      invokeCapabilityAsMcpResult(registry, 'relay.create_binding', args, { identity: AGENT });
    const plain = { adapterId: 'tg-main', agentId: 'agent-wren', chatId: 'chat-1' };
    const looser = { ...plain, canInitiate: true, permissionMode: 'bypassPermissions' };
    expect(bindingBodyRaises(plain)).toBe(false);
    expect(bindingBodyRaises(looser)).toBe(true);
    // The tool drops the fields that loosen `looser`, so it stores what HTTP runs at once.
    for (const args of [plain, looser]) {
      bindingStore.create.mockClear();
      expect((await create(args)).isError).toBeFalsy();
      const stored = (bindingStore.create.mock.calls[0] as unknown[])[0];
      expect(stored).not.toHaveProperty('canInitiate');
      expect(bindingBodyRaises(stored)).toBe(false);
    }
    const held = composeRegistry([relayMessageAgentToolsDomain], {
      logger: noopLogger,
      operatorDeps: {
        ...deps(),
        relayReach: { ...createRelayToolReach(), bindingCreateRaises: () => true },
      } as AgentToolDeps,
      runningServices: () => new Set(['chat-connections'] as const),
    });
    bindingStore.create.mockClear();
    const refused = await invokeCapabilityAsMcpResult(held, 'relay.create_binding', plain, {
      identity: AGENT,
    });
    expect(payloadOf(refused)).toMatchObject({ code: 'ROUTE_NEEDS_OWNER' });
    expect(bindingStore.create).not.toHaveBeenCalled();
  });

  it('send a note as the agent the registry verified, never one named in the input', async () => {
    const deliverOverRelay = vi.fn(async () => ({
      ok: false as const,
      reason: 'NO_BINDING' as const,
    }));
    const reach = { ...createRelayToolReach(), deliverOverRelay, notifyAgentNote: vi.fn() };
    const registry = composeRegistry([relayMessageAgentToolsDomain], {
      logger: noopLogger,
      operatorDeps: { ...deps(), relayReach: reach } as unknown as AgentToolDeps,
      runningServices: () => new Set(['relay', 'chat-connections'] as const),
    });
    const note = (context: Record<string, unknown>) =>
      invokeCapabilityAsMcpResult(
        registry,
        'relay.notify_user',
        { message: 'done', agentId: 'agent-other', from: 'relay.agent.ns.agent-other' },
        { mcpServer: 'in-session', sessionId: 'ses-a', cwd: '/made-up/elsewhere', ...context }
      );

    await note({ identity: AGENT });
    expect(deliverOverRelay).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'agent-wren',
        fromPrincipal: 'relay.agent.ns.agent-wren',
        fromSessionId: 'ses-a',
      }),
      expect.anything()
    );

    // No verified home (a refused anchor, or a lookup that found nobody): not an agent.
    deliverOverRelay.mockClear();
    const unverified = await note({ agentIdentityPresented: true });
    expect(payloadOf(unverified)).toMatchObject({ code: 'NOT_AN_AGENT' });
    expect(deliverOverRelay).not.toHaveBeenCalled();
  });

  it('an identity presented but not resolved sends as the session, with no agent: nothing goes out', async () => {
    // The sender falls to the session's own subject, which names no agent.
    expect(senderIdentityOf(deps(), undefined, '/made-up/elsewhere')).not.toHaveProperty('agentId');
    const notifyAgentNote = vi.fn();
    const registry = composeRegistry([relayMessageAgentToolsDomain], {
      logger: noopLogger,
      operatorDeps: {
        ...deps(),
        relayReach: { ...createRelayToolReach(), notifyAgentNote },
      } as never,
      runningServices: () => new Set(['relay', 'chat-connections'] as const),
    });
    const result = await invokeCapabilityAsMcpResult(
      registry,
      'relay.notify_user',
      { message: 'hi' },
      {
        agentIdentityPresented: true,
        mcpServer: 'in-session',
        sessionId: 'ses-a',
        cwd: '/made-up/elsewhere',
      }
    );
    expect(payloadOf(result)).toMatchObject({ code: 'NOT_AN_AGENT' });
    expect(relayCore.publish).not.toHaveBeenCalled();
    expect(notifyAgentNote).not.toHaveBeenCalled();
  });

  it('are not offered to Codex, OpenCode or Doe: the loopback listener hides all six', () => {
    const read = (path: string) =>
      fs.readFileSync(new URL(`../../../../startup/${path}`, import.meta.url), 'utf8');
    const list = read('agent-tool-reach/loopback-hidden-tools.ts');
    expect(list).toContain('...RELAY_MESSAGE_TOOL_NAMES,');
    expect(list).toContain('...BINDING_TOOL_NAMES,');
    const source = read('steps/capabilities.ts');
    const hidden = source.slice(source.indexOf('agentServerFactory'));
    expect(hidden.indexOf('...LOOPBACK_HIDDEN_TOOL_NAMES')).toBeGreaterThan(-1);
    expect(hidden.indexOf('...LOOPBACK_HIDDEN_TOOL_NAMES')).toBeLessThan(
      hidden.indexOf('createAgentRuntimeMcpServer(')
    );
  });
});

describe('a stored old-name setting decides each tool as the hand gate did (term 2)', () => {
  let config: PermissionConfigInput;

  beforeEach(() => {
    config = { preset: 'trusted', defaults: { areas: {}, actions: {} } };
    vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
    initCapabilityTierGate({ approvals: new ApprovalService(createTestDb()) });
    initPermissionGate({ readConfig: () => config });
  });

  afterEach(() => {
    resetCapabilityTierGate();
    resetPermissionGate();
    vi.restoreAllMocks();
  });

  const reach = { ...createRelayToolReach(), notifyAgentNote: vi.fn() };
  const registry = composeRegistry([relayMessageAgentToolsDomain], {
    logger: noopLogger,
    operatorDeps: { ...deps(), relayReach: reach } as AgentToolDeps,
    runningServices: () => new Set(['relay', 'chat-connections'] as const),
  });
  const ARGS: Partial<Record<Name, Record<string, unknown>>> = {
    relay_notify_user: { message: 'done' },
    binding_create: { adapterId: 'tg-main', agentId: 'agent-wren' },
    binding_delete: { id: 'b-1' },
  };
  const rows = NAMES.flatMap((tool) =>
    (HAND[tool].external ? (['in-session', 'external'] as const) : (['in-session'] as const)).map(
      (server) => [tool, server] as const
    )
  );
  const call = (tool: Name, server: 'in-session' | 'external') =>
    invokeCapabilityAsMcpResult(registry, capabilityOf(tool).id, ARGS[tool] ?? {}, {
      identity: AGENT,
      sessionId: 'ses-a',
      mcpServer: server,
    });

  it.each(rows)('%s on %s: a stored Blocked blocks, and nothing runs', async (tool, server) => {
    config.defaults.actions[tool] = 'blocked';
    expect(payloadOf(await call(tool, server))).toMatchObject({
      capabilityId: tool,
      reason: 'permission_blocked',
    });
    for (const fn of [...Object.values(relayCore), ...Object.values(bindingStore)]) {
      expect(fn).not.toHaveBeenCalled();
    }
  });

  it.each(rows)('%s on %s: a stored Ask asks where it changes something', async (tool, server) => {
    config.defaults.actions[tool] = 'ask';
    const payload = payloadOf(await call(tool, server));
    if (HAND[tool].tier === 'observe') {
      expect(payload.status).not.toBe('approval_required');
      return;
    }
    expect(payload).toMatchObject({
      status: 'approval_required',
      capabilityId: tool,
      capabilityTitle: HAND[tool].title,
    });
    expect(bindingStore.create).not.toHaveBeenCalled();
    expect(bindingStore.delete).not.toHaveBeenCalled();
    expect(relayCore.publish).not.toHaveBeenCalled();
  });
});
