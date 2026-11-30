/**
 * Proof D4 for the four core tools (spec `computer-side-starts-alone` §8, C9b):
 * each, on the real in-session and external servers, keeps its name, words,
 * search hint, audit name, tier, area, annotations and tokenless access; its
 * listed input is the same (none can ask, so no `approvalToken`); an extra
 * argument is still dropped; and the loopback runtimes are not offered it. Then
 * Security's term 2 for them: a stored old-name setting decides each call as the
 * hand gate did, on both servers, and the settings rows list each by that name.
 *
 * @module services/core/operator/agent-tools/__tests__/core-tools-d4
 */
import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { noopLogger } from '@dorkos/shared/logger';
import { searchHintFrom } from '../../../../runtimes/shared/tools/tool-exposure-policy.js';
import { createDorkOsToolServer } from '../../../../runtimes/claude-code/mcp-tools/index.js';
import { createExternalMcpServer } from '../../../mcp-server.js';
import {
  GUARDED_READ_ONLY_TOOL_NAMES,
  readOnlyMcpToolNamesOf,
} from '../../../external-mcp/tool-security.js';
import type { AgentToolDeps } from '../../../agent-tool-kit/agent-tool-kit.js';
import { composeRegistry } from '../../../capabilities/registry.js';
import { invokeCapabilityAsMcpResult } from '../../../capabilities/mcp-projection.js';
import {
  initPermissionGate,
  resetPermissionGate,
} from '../../../capabilities/permission-enforcement.js';
import { permissionActions } from '../../../permissions/index.js';
import { createCoreToolReach } from '../../../../../startup/agent-tool-reach/core-tool-reach.js';
import { CORE_AGENT_TOOL_NAMES, coreAgentToolsDomain } from '../core-agent-capabilities.js';
import { getCoreTools } from '../core-tools.js';

/** The hand table's rows, as they stood before C9b (the hand table, gone since C9b). */
const HAND_TITLES = {
  ping: 'Check that DorkOS is answering',
  get_server_info: 'Read server information',
  get_session_count: "Count an agent's chats",
  get_agent: "Read an agent's setup file",
} as const;

/** A registered tool, as the MCP SDK keeps it. */
interface Registered {
  description?: string;
  inputSchema?: { shape?: Record<string, unknown> };
  outputSchema?: unknown;
  annotations?: Record<string, boolean>;
  _meta?: Record<string, unknown>;
  handler: (args: unknown, extra: unknown) => Promise<CallToolResult>;
}

function deps(): AgentToolDeps {
  return {
    transcriptReader: { listSessions: async () => [] },
    defaultCwd: '/tmp/d4',
    dorkHome: '/tmp/d4-home',
    coreReach: createCoreToolReach(),
  } as unknown as AgentToolDeps;
}

const registered = (server: unknown) =>
  (server as { _registeredTools: Record<string, Registered> })._registeredTools;

const inSession = registered(createDorkOsToolServer(deps()).instance);
const external = registered(createExternalMcpServer(deps()));
const hand = Object.fromEntries(getCoreTools(deps()).map((t) => [t.name, t]));
const payloadOf = (result: CallToolResult) =>
  JSON.parse((result.content[0] as { text: string }).text) as Record<string, unknown>;

describe.each(CORE_AGENT_TOOL_NAMES)('%s (D4)', (name) => {
  const capability = coreAgentToolsDomain.capabilities.find((c) => c.gateActionId === name)!;

  it('keeps its name and words on both servers, and its search hint in session', () => {
    for (const server of [inSession, external]) {
      expect(server[name]?.description).toBe(hand[name]!.description);
    }
    expect(inSession[name]!._meta?.['anthropic/searchHint']).toBe(
      searchHintFrom(hand[name]!.description)
    );
  });

  it('keeps its audit name, tier, area and card title', () => {
    expect(capability.auditAction).toBe(`mcp.${name}`);
    expect(capability.tier).toBe('observe');
    expect(capability.area).toBeNull();
    expect(capability.areaNote).toBe('always on');
    expect(capability.title).toBe(HAND_TITLES[name]);
  });

  it('lists the same input on both servers, with no approvalToken: a read never asks', () => {
    for (const server of [inSession, external]) {
      const keys = Object.keys(server[name]!.inputSchema?.shape ?? {}).sort();
      expect(keys).toEqual(Object.keys(hand[name]!.inputSchema).sort());
    }
  });

  it('keeps its external annotations; three keep tokenless access, get_agent needs the token', () => {
    expect(external[name]!.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(readOnlyMcpToolNamesOf(coreAgentToolsDomain).has(name)).toBe(name !== 'get_agent');
    expect(GUARDED_READ_ONLY_TOOL_NAMES.has(name)).toBe(name === 'get_agent');
  });
});

describe('the core tools beside one another (D4)', () => {
  it('answer as before, and still answer a call with an extra unknown argument', async () => {
    for (const server of [inSession, external]) {
      expect(payloadOf(await server.ping!.handler({ bogus: 1 }, {}))).toMatchObject({
        status: 'pong',
        server: 'dorkos',
      });
      const info = payloadOf(await server.get_server_info!.handler({ bogus: 1 }, {}));
      expect(Object.keys(info).sort()).toEqual(['distribution', 'port', 'product', 'version']);
      const count = await server.get_session_count!.handler({ cwd: '/tmp/d4', bogus: 1 }, {});
      expect(payloadOf(count)).toEqual({ count: 0, backgroundWork: 0, cwd: '/tmp/d4' });
    }
  });

  it('keep get_agent’s output schema and structured result on the external server', async () => {
    expect(external.get_agent!.outputSchema).toBeDefined();
    const result = await external.get_agent!.handler({ cwd: '/tmp/d4-nobody' }, {});
    expect(result.structuredContent).toMatchObject({ agent: null });
  });

  it('refuse, rather than answer from nothing, when the reach is not wired', async () => {
    const registry = composeRegistry([coreAgentToolsDomain], {
      logger: noopLogger,
      operatorDeps: { ...deps(), coreReach: undefined },
    });
    const result = await invokeCapabilityAsMcpResult(
      registry,
      'operator.count_agent_chats',
      { cwd: '/tmp/d4' },
      { mcpServer: 'in-session' }
    );
    expect(result.isError).toBe(true);
  });

  it('are not offered to Codex, OpenCode or Doe: the loopback listener hides all four', () => {
    const read = (path: string) =>
      fs.readFileSync(new URL(`../../../../../startup/${path}`, import.meta.url), 'utf8');
    expect(read('agent-tool-reach/loopback-hidden-tools.ts')).toContain(
      '...CORE_AGENT_TOOL_NAMES,'
    );
    const source = read('steps/capabilities.ts');
    const hidden = source.slice(source.indexOf('agentServerFactory'));
    expect(hidden.indexOf('...LOOPBACK_HIDDEN_TOOL_NAMES')).toBeGreaterThan(-1);
    expect(hidden.indexOf('...LOOPBACK_HIDDEN_TOOL_NAMES')).toBeLessThan(
      hidden.indexOf('createAgentRuntimeMcpServer(')
    );
  });
});

describe('a stored old-name setting decides each core tool as the hand gate did (term 2)', () => {
  const AGENT = {
    agentPath: '/made-up/agents/ivo',
    displayName: 'Ivo',
    createdAt: '2026-11-01T00:00:00.000Z',
  };
  let actions: Record<string, 'blocked' | 'ask' | 'allowed'>;
  beforeEach(() => {
    actions = {};
    initPermissionGate({
      readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions } }),
      readAgentPermissions: async () => ({ actions }),
    });
  });
  afterEach(() => resetPermissionGate());

  const registry = composeRegistry([coreAgentToolsDomain], {
    logger: noopLogger,
    operatorDeps: deps(),
  });
  const rows = CORE_AGENT_TOOL_NAMES.flatMap((tool) =>
    (['blocked', 'ask'] as const).flatMap((state) =>
      (['in-session', 'external'] as const).map((server) => [tool, state, server] as const)
    )
  );

  // No area holds them (`always on`): the tier decides, on the hand gate and the registry
  // alike, so a stored setting under the old name neither blocks nor asks.
  it.each(rows)('%s stored %s, on %s: it reads, as before', async (tool, state, server) => {
    actions[tool] = state;
    const capability = coreAgentToolsDomain.capabilities.find((c) => c.gateActionId === tool)!;
    const args = tool === 'ping' || tool === 'get_server_info' ? {} : { cwd: '/tmp/d4' };
    const result = await invokeCapabilityAsMcpResult(registry, capability.id, args, {
      identity: AGENT,
      sessionId: 'ses-1',
      mcpServer: server,
    });
    // The tool's own answer, not a gate's: each names a key only it answers with.
    const answered = { ping: 'status', get_server_info: 'product', get_session_count: 'count' };
    const key = tool === 'get_agent' ? 'agent' : answered[tool];
    expect(result.isError).toBeFalsy();
    expect(payloadOf(result)).toHaveProperty(key);
  });

  it('lists each in the settings rows by its old name', () => {
    const rows = permissionActions(registry).filter((row) =>
      (CORE_AGENT_TOOL_NAMES as readonly string[]).includes(row.id)
    );
    expect(rows.map((row) => [row.id, row.toolName]).sort()).toEqual(
      CORE_AGENT_TOOL_NAMES.map((name) => [name, name]).sort()
    );
  });
});
