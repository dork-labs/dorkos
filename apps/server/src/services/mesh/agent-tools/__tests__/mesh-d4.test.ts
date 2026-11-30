/**
 * Proof D4 for the eight agent directory tools (spec `computer-side-starts-alone`
 * §8, C9b): on the real in-session and external servers each keeps its name,
 * words, search hint, audit name, tier, area, card fields and annotations; the
 * four reads need the local token; its listed input gains nothing but `approvalToken`
 * where it can ask; an extra argument is still dropped; the loopback runtimes
 * are not offered it; it is listed with no registry and answers that the
 * directory is off; and a tool that needs the reach refuses when none is wired.
 * Then Security's term 2: a stored old-name setting decides each call as the
 * hand gate did, on both servers.
 *
 * @module services/mesh/agent-tools/__tests__/mesh-d4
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
import {
  AgentIdentityService,
  initAgentIdentityService,
  resetAgentIdentityService,
} from '../../../core/agent-identity/agent-identity-service.js';
import { createMeshToolReach } from '../../../../startup/agent-tool-reach/mesh-tool-reach.js';
import { MESH_AGENT_TOOL_NAMES, meshAgentToolsDomain } from '../mesh-agent-capabilities.js';

/** The hand table's rows, as they stood before C9b (the hand table, gone since C9b). */
const HAND_ROWS = {
  mesh_discover: { tier: 'act', title: 'Scan for agents', fields: ['roots', 'includeRegistered'] },
  mesh_register: { tier: 'act', title: 'Register an agent', fields: ['path', 'name'] },
  mesh_list: { tier: 'observe', title: 'List registered agents', fields: undefined },
  mesh_deny: {
    tier: 'act',
    title: 'Block a path from future scans',
    fields: ['path', 'reason'],
  },
  mesh_unregister: {
    tier: 'destructive',
    title: 'Remove an agent and its setup file, and turn off its scheduled tasks',
    fields: ['agentId'],
  },
  mesh_status: { tier: 'observe', title: 'Read mesh health', fields: undefined },
  mesh_inspect: { tier: 'observe', title: 'Inspect one agent', fields: undefined },
  mesh_query_topology: {
    tier: 'observe',
    title: 'Read the agent network layout',
    fields: undefined,
  },
} as const;

/** The hand tools' inputs, as their keys stood before C9b. */
const HAND_INPUTS: Record<(typeof MESH_AGENT_TOOL_NAMES)[number], string[]> = {
  mesh_discover: ['roots', 'maxDepth', 'includeRegistered'],
  mesh_register: [
    'path',
    'name',
    'displayName',
    'description',
    'runtime',
    'capabilities',
    'icon',
    'color',
  ],
  mesh_list: ['runtime', 'capability', 'callerNamespace', 'cursor', 'limit'],
  mesh_deny: ['path', 'reason'],
  mesh_unregister: ['agentId'],
  mesh_status: [],
  mesh_inspect: ['agentId'],
  mesh_query_topology: ['namespace'],
};

/** The four reads, which need the local token on the login-off `/mcp` server. */
const GUARDED = new Set(['mesh_list', 'mesh_status', 'mesh_inspect', 'mesh_query_topology']);

const AGENT: AgentIdentity = {
  agentPath: '/made-up/agents/wren',
  displayName: 'Wren',
  createdAt: '2026-11-01T00:00:00.000Z',
};

const meshCore = {
  list: vi.fn(() => []),
  listWithPaths: vi.fn(() => []),
  getStatus: vi.fn(() => ({ totalAgents: 0, byProject: {} })),
  getTopology: vi.fn(() => ({ callerNamespace: '*', namespaces: [], accessRules: [] })),
  get: vi.fn(() => undefined),
  deny: vi.fn(async () => undefined),
  unregister: vi.fn(async () => ({ manifestKept: false })),
  registerByPath: vi.fn(),
  inspect: vi.fn(() => undefined),
  getSubject: vi.fn(() => undefined),
  getProjectPath: vi.fn(() => undefined),
  // The session's relay identity reads its subject when the session is an agent's.
  getSubjectByPath: vi.fn(() => undefined),
};

/** Tool deps with a registry and the tools' reach, or without either. */
function deps(opts: { mesh?: boolean; reach?: boolean } = {}): AgentToolDeps {
  return {
    transcriptReader: { listSessions: async () => [] },
    defaultCwd: '/tmp/d4',
    dorkHome: '/tmp/d4-home',
    ...(opts.mesh === false ? {} : { meshCore }),
    ...(opts.reach === false ? {} : { meshReach: createMeshToolReach() }),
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

const inSession = registered(createDorkOsToolServer(deps()).instance);
const external = registered(createExternalMcpServer(deps()));
const capabilityOf = (name: string) =>
  meshAgentToolsDomain.capabilities.find((c) => c.gateActionId === name)!;

beforeEach(() => vi.clearAllMocks());

describe.each(MESH_AGENT_TOOL_NAMES)('%s (D4)', (name) => {
  const capability = capabilityOf(name);
  const row = HAND_ROWS[name];

  it('keeps its name and words on both servers, and its search hint in session', () => {
    for (const server of [inSession, external]) {
      expect(server[name]?.description).toBe(capability.description);
    }
    expect(inSession[name]!._meta?.['anthropic/searchHint']).toBe(
      searchHintFrom(capability.description)
    );
  });

  it('keeps its audit name, tier, area, card title and card fields', () => {
    expect(capability.auditAction).toBe(`mcp.${name}`);
    expect(capability.tier).toBe(row.tier);
    expect(capability.area).toBe('agents');
    expect(capability.title).toBe(row.title);
    expect(capability.approvalDisplayFields).toEqual(row.fields);
  });

  it('lists the same input, plus approvalToken only where it can ask', () => {
    for (const server of [inSession, external]) {
      const keys = Object.keys(server[name]!.inputSchema?.shape ?? {}).sort();
      const expected = [...HAND_INPUTS[name], ...(row.tier === 'observe' ? [] : ['approvalToken'])];
      expect(keys).toEqual(expected.sort());
    }
  });

  it('keeps its external annotations; none is tokenless, and the four reads are guarded', () => {
    expect(external[name]!.annotations).toEqual({
      readOnlyHint: row.tier === 'observe',
      destructiveHint: row.tier === 'destructive',
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(readOnlyMcpToolNamesOf(meshAgentToolsDomain).has(name)).toBe(false);
    expect(GUARDED_READ_ONLY_TOOL_NAMES.has(name)).toBe(GUARDED.has(name));
  });
});

describe('the agent directory tools beside one another (D4)', () => {
  it('still answer a call with an extra unknown argument', async () => {
    for (const server of [inSession, external]) {
      const result = await server.mesh_status!.handler({ bogus: 1 }, {});
      expect(result.structuredContent).toEqual({ totalAgents: 0, byProject: {} });
    }
  });

  it('are listed with no registry, and answer that the directory is off', async () => {
    for (const server of [
      registered(createDorkOsToolServer(deps({ mesh: false })).instance),
      registered(createExternalMcpServer(deps({ mesh: false }))),
    ]) {
      for (const name of MESH_AGENT_TOOL_NAMES) expect(server[name], name).toBeDefined();
      const result = await server.mesh_status!.handler({}, {});
      expect(payloadOf(result)).toEqual({
        error: 'The agent directory is off',
        code: 'MESH_DISABLED',
      });
    }
  });

  it('refuses a register, a scan and a roster read with nothing wired to reach', async () => {
    const registry = composeRegistry([meshAgentToolsDomain], {
      logger: noopLogger,
      operatorDeps: deps({ reach: false }),
    });
    for (const [id, args] of [
      ['mesh.register_folder', { path: '/tmp/d4/scout' }],
      ['mesh.discover_agents', { roots: ['/tmp/d4'] }],
      ['mesh.list_roster', {}],
    ] as const) {
      const result = await invokeCapabilityAsMcpResult(registry, id, args, {});
      expect(payloadOf(result), id).toMatchObject({ code: 'MESH_UNWIRED' });
    }
    expect(meshCore.registerByPath).not.toHaveBeenCalled();
  });

  it('answer a missing agent by name, as the hand tool did', async () => {
    const result = await external.mesh_inspect!.handler({ agentId: 'nobody' }, {});
    expect(result.isError).toBe(true);
    expect(payloadOf(result)).toEqual({ error: 'Agent nobody not found' });
  });

  it('are not offered to Codex, OpenCode or Doe: the loopback listener hides all eight', () => {
    const read = (path: string) =>
      fs.readFileSync(new URL(`../../../../startup/${path}`, import.meta.url), 'utf8');
    expect(read('agent-tool-reach/loopback-hidden-tools.ts')).toContain(
      '...MESH_AGENT_TOOL_NAMES,'
    );
    const source = read('steps/capabilities.ts');
    const hidden = source.slice(source.indexOf('agentServerFactory'));
    expect(hidden.indexOf('...LOOPBACK_HIDDEN_TOOL_NAMES')).toBeGreaterThan(-1);
    expect(hidden.indexOf('...LOOPBACK_HIDDEN_TOOL_NAMES')).toBeLessThan(
      hidden.indexOf('createAgentRuntimeMcpServer(')
    );
  });
});

describe('in a session, a failed identity lookup never reads as the person', () => {
  const HOME = '/made-up/agents/wren';
  const OTHER = {
    id: 'agent-ranger',
    name: 'ranger',
    registeredAt: '2026-11-01T00:00:00.000Z',
    persona: 'Ranger’s instructions.',
    projectPath: '/made-up/agents/ranger',
  };
  /** The session's tools, anchored to Wren's home, with whatever lookup the test set up. */
  const anchored = () =>
    registered(
      createDorkOsToolServer(deps(), undefined, 'ses-a', undefined, undefined, new Set(), {
        kind: 'home',
        home: HOME,
        via: 'home',
      } as never).instance
    );
  const firstAgent = (result: CallToolResult) =>
    (result.structuredContent as { agents: Record<string, unknown>[] }).agents[0]!;

  beforeEach(() => {
    meshCore.list.mockReturnValue([OTHER] as never);
    meshCore.getStatus.mockReturnValue({ totalAgents: 1, byProject: { [HOME]: 1 } } as never);
  });
  afterEach(() => {
    resetAgentIdentityService();
    vi.restoreAllMocks();
    meshCore.list.mockReturnValue([]);
    meshCore.getStatus.mockReturnValue({ totalAgents: 0, byProject: {} });
  });

  it.each([
    ['finds nobody', () => undefined],
    [
      'throws',
      () => {
        initAgentIdentityService(createTestDb());
        vi.spyOn(AgentIdentityService.prototype, 'describeAgent').mockRejectedValue(
          new Error('the store is closed')
        );
      },
    ],
  ])('a lookup that %s gets no person-scoped roster or counts', async (_how, setUp) => {
    setUp();
    const tools = anchored();
    const roster = firstAgent(await tools.mesh_list!.handler({}, {}));
    expect(roster).not.toHaveProperty('persona');
    expect(roster).not.toHaveProperty('projectPath');
    const status = await tools.mesh_status!.handler({}, {});
    expect(status.structuredContent).toMatchObject({ byProject: {} });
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

  const registry = composeRegistry([meshAgentToolsDomain], {
    logger: noopLogger,
    operatorDeps: deps(),
  });
  const ARGS: Record<string, Record<string, unknown>> = {
    mesh_discover: { roots: ['/tmp/d4'] },
    mesh_register: { path: '/tmp/d4/scout' },
    mesh_deny: { path: '/tmp/d4/scout' },
    mesh_unregister: { agentId: 'agent-scout' },
    mesh_inspect: { agentId: 'agent-scout' },
  };
  const rows = MESH_AGENT_TOOL_NAMES.flatMap((tool) =>
    (['in-session', 'external'] as const).map((server) => [tool, server] as const)
  );
  const call = (tool: string, server: 'in-session' | 'external') =>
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
    for (const fn of Object.values(meshCore)) expect(fn).not.toHaveBeenCalled();
  });

  it.each(rows)('%s on %s: a stored Ask asks where it changes something', async (tool, server) => {
    config.defaults.actions[tool] = 'ask';
    const capability = capabilityOf(tool);
    const payload = payloadOf(await call(tool, server));
    if (capability.tier === 'observe') {
      expect(payload.status).not.toBe('approval_required');
      return;
    }
    expect(payload).toMatchObject({
      status: 'approval_required',
      capabilityId: tool,
      capabilityTitle: capability.title,
    });
  });
});
