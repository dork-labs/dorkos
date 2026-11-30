/**
 * Proofs D4 and D6 for the four chat-connection tools (spec
 * `computer-side-starts-alone` §8, C9b): on the real in-session and external
 * servers each keeps its name, words, search hint, audit name, tier, area,
 * annotations (`relay_list_adapters` needs the local token); its listed input gains nothing but
 * `approvalToken` where it can ask; an extra argument is still dropped; the
 * loopback runtimes are not offered it; and it runs only while the
 * chat-connection manager runs (`requires`). D6: turning a connection back on
 * asks a person through `relay_enable_adapter`'s own `escalate` field, as the
 * hand gate's escalator did, and the lowered case is refused by the handler.
 * Then Security's term 2: a stored old-name setting decides each call as the
 * hand gate did, on both servers.
 *
 * @module services/relay/agent-tools/__tests__/relay-settings-d4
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
import { noteRoomTurnWords } from '../../../core/turn-power/outside-words.js';
import type { AgentIdentity } from '../../../core/agent-identity/index.js';
import { createRelayToolReach } from '../../../../startup/agent-tool-reach/relay-tool-reach.js';
import { adapterToolDefinitions } from '../adapter-tools.js';
import {
  RELAY_SETTINGS_TOOL_NAMES,
  relaySettingsAgentToolsDomain,
} from '../relay-settings-capabilities.js';

/** The hand table's rows, as they stood before C9b (the hand table, gone since C9b), and the presets. */
const HAND_ROWS = {
  relay_list_adapters: { tier: 'observe', title: 'List chat connections', openWorld: false },
  relay_enable_adapter: { tier: 'act', title: 'Turn a chat connection on', openWorld: true },
  relay_disable_adapter: { tier: 'act', title: 'Turn a chat connection off', openWorld: false },
  relay_reload_adapters: { tier: 'act', title: 'Reload chat connections', openWorld: true },
} as const;

const AGENT: AgentIdentity = {
  agentPath: '/made-up/agents/porter',
  displayName: 'Porter',
  createdAt: '2026-11-01T00:00:00.000Z',
};

let enabled: boolean;
const manager = {
  listAdapters: vi.fn(() => []),
  getAdapter: vi.fn((id: string) =>
    id === 'tg' ? { config: { id, type: 'telegram', enabled } } : undefined
  ),
  resolveAdapterName: vi.fn(() => 'Northwind Telegram'),
  enable: vi.fn(async () => undefined),
  disable: vi.fn(async () => undefined),
  reload: vi.fn(async () => undefined),
};

/** Tool deps on a computer whose chat-connection manager runs, or not. */
function deps(withManager = true): AgentToolDeps {
  return {
    transcriptReader: { listSessions: async () => [] },
    defaultCwd: '/tmp/d4',
    dorkHome: '/tmp/d4-home',
    relayReach: createRelayToolReach(),
    ...(withManager ? { adapterManager: manager } : {}),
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
const hand = Object.fromEntries(adapterToolDefinitions(deps()).map((t) => [t.name, t]));

beforeEach(() => {
  enabled = true;
  vi.clearAllMocks();
});

describe.each(RELAY_SETTINGS_TOOL_NAMES)('%s (D4)', (name) => {
  const capability = relaySettingsAgentToolsDomain.capabilities.find(
    (c) => c.gateActionId === name
  )!;
  const row = HAND_ROWS[name];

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
    expect(capability.tier).toBe(row.tier);
    expect(capability.area).toBe('connections');
    expect(capability.title).toBe(row.title);
  });

  it('lists the same input, plus approvalToken only where it can ask', () => {
    for (const server of [inSession, external]) {
      const keys = Object.keys(server[name]!.inputSchema?.shape ?? {}).sort();
      const expected = [
        ...Object.keys(hand[name]!.inputSchema),
        ...(row.tier === 'observe' ? [] : ['approvalToken']),
      ];
      expect(keys).toEqual(expected.sort());
    }
  });

  it('keeps its external annotations; none is tokenless, and relay_list_adapters is guarded', () => {
    expect(external[name]!.annotations).toMatchObject({
      readOnlyHint: row.tier === 'observe',
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: row.openWorld,
    });
    expect(readOnlyMcpToolNamesOf(relaySettingsAgentToolsDomain).has(name)).toBe(false);
    expect(GUARDED_READ_ONLY_TOOL_NAMES.has(name)).toBe(name === 'relay_list_adapters');
  });
});

describe('the chat-connection tools beside one another (D4)', () => {
  it('still answer a call with an extra unknown argument', async () => {
    for (const server of [inSession, external]) {
      const result = await server.relay_list_adapters!.handler({ bogus: 1 }, {});
      expect(payloadOf(result)).toEqual({ adapters: [], count: 0 });
    }
  });

  it('are listed nowhere, and refuse by name, while no chat-connection manager runs', async () => {
    const quiet = [
      registered(createDorkOsToolServer(deps(false)).instance),
      registered(createExternalMcpServer(deps(false))),
    ];
    for (const server of quiet) {
      for (const name of RELAY_SETTINGS_TOOL_NAMES) expect(server[name], name).toBeUndefined();
    }
    const registry = composeRegistry([relaySettingsAgentToolsDomain], {
      logger: noopLogger,
      operatorDeps: deps(false),
      runningServices: () => new Set(),
    });
    expect(registry.catalog().capabilities).toEqual([]);
    const refused = await invokeCapabilityAsMcpResult(registry, 'relay.list_adapters', {}, {});
    expect(payloadOf(refused)).toMatchObject({
      code: 'SERVICE_NOT_RUNNING',
      service: 'chat-connections',
    });
    // Before the input is parsed, so before any member or gate step reads it: a call with
    // no `id` still answers that the service is off, not that the input is wrong.
    const early = await invokeCapabilityAsMcpResult(registry, 'relay.enable_adapter', {}, {});
    expect(payloadOf(early)).toMatchObject({ code: 'SERVICE_NOT_RUNNING' });
  });

  it('are not offered to Codex, OpenCode or Doe: the loopback listener hides all four', () => {
    const read = (path: string) =>
      fs.readFileSync(new URL(`../../../../startup/${path}`, import.meta.url), 'utf8');
    expect(read('agent-tool-reach/loopback-hidden-tools.ts')).toContain(
      '...RELAY_SETTINGS_TOOL_NAMES,'
    );
    const source = read('steps/capabilities.ts');
    const hidden = source.slice(source.indexOf('agentServerFactory'));
    expect(hidden.indexOf('...LOOPBACK_HIDDEN_TOOL_NAMES')).toBeGreaterThan(-1);
    expect(hidden.indexOf('...LOOPBACK_HIDDEN_TOOL_NAMES')).toBeLessThan(
      hidden.indexOf('createAgentRuntimeMcpServer(')
    );
  });
});

describe('the gate, on the registry', () => {
  let config: PermissionConfigInput;
  let approvals: ApprovalService;

  beforeEach(() => {
    config = { preset: 'trusted', defaults: { areas: {}, actions: {} } };
    approvals = new ApprovalService(createTestDb());
    vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
    initCapabilityTierGate({ approvals });
    initPermissionGate({ readConfig: () => config });
  });

  afterEach(() => {
    resetCapabilityTierGate();
    resetPermissionGate();
    vi.restoreAllMocks();
  });

  const registryWith = (tools: AgentToolDeps = deps()) =>
    composeRegistry([relaySettingsAgentToolsDomain], {
      logger: noopLogger,
      operatorDeps: tools,
      runningServices: () => new Set(['chat-connections'] as const),
    });

  /** One call, as the agent's own chat on the in-session server, or by name on the external. */
  const call = async (
    id: string,
    args: Record<string, unknown>,
    caller: { server?: 'in-session' | 'external'; sessionId?: string; named?: boolean } = {},
    registry = registryWith()
  ) =>
    invokeCapabilityAsMcpResult(registry, id, args, {
      ...(caller.named === false ? {} : { identity: AGENT }),
      sessionId: caller.sessionId ?? 'ses-a',
      mcpServer: caller.server ?? 'in-session',
    });

  describe('turning a chat connection back on (D6)', () => {
    beforeEach(() => {
      enabled = false;
    });

    it('raises a card naming the connection, and the yes turns on this exact one', async () => {
      const registry = registryWith();
      const first = payloadOf(await call('relay.enable_adapter', { id: 'tg' }, {}, registry));
      expect(first).toMatchObject({
        status: 'approval_required',
        capabilityId: 'relay_enable_adapter',
      });
      expect(JSON.stringify(approvals.listPending())).toContain('Northwind Telegram');
      expect(manager.enable).not.toHaveBeenCalled();

      approvals.grant(first.approvalId as string);
      const args = { id: 'tg', approvalToken: first.approvalToken };
      const done = payloadOf(await call('relay.enable_adapter', args, {}, registry));
      expect(done).toMatchObject({ ok: true, action: 'enabled' });
      expect(manager.enable).toHaveBeenCalledExactlyOnceWith('tg');
    });

    it('raises the card even when connections are Allowed', async () => {
      config.defaults.areas.connections = 'allowed';
      const first = payloadOf(await call('relay.enable_adapter', { id: 'tg' }));
      expect(first).toMatchObject({ status: 'approval_required' });
      expect(manager.enable).not.toHaveBeenCalled();
    });

    // The lowered case (term 4): the escalator lets the call through with no card, and the
    // handler refuses it, because no person said yes to this call.
    it('refuses a turn that read outside words, with no card', async () => {
      noteRoomTurnWords('ses-marked', true);
      try {
        const result = await call(
          'relay.enable_adapter',
          { id: 'tg' },
          { sessionId: 'ses-marked' }
        );
        expect(result.isError).toBe(true);
        expect(payloadOf(result).code).toBe('ENABLE_NEEDS_YES');
        expect(approvals.listPending()).toEqual([]);
        expect(manager.enable).not.toHaveBeenCalled();
      } finally {
        noteRoomTurnWords('ses-marked', false);
      }
    });

    it('refuses a caller it cannot name, with no card', async () => {
      const result = await call(
        'relay.enable_adapter',
        { id: 'tg' },
        { server: 'external', named: false }
      );
      expect(payloadOf(result).code).toBe('ENABLE_NEEDS_YES');
      expect(approvals.listPending()).toEqual([]);
      expect(manager.enable).not.toHaveBeenCalled();
    });

    it('refuses, with nothing wired to reach, rather than turning it on', async () => {
      const unwired = registryWith({ ...deps(), relayReach: undefined });
      const result = await call('relay.enable_adapter', { id: 'tg' }, {}, unwired);
      expect(payloadOf(result).code).toBe('ENABLE_NEEDS_YES');
      expect(manager.enable).not.toHaveBeenCalled();
    });

    it('answers at once for a connection that is already on', async () => {
      enabled = true;
      const done = payloadOf(await call('relay.enable_adapter', { id: 'tg' }));
      expect(done).toMatchObject({ ok: true });
      expect(approvals.listPending()).toEqual([]);
    });
  });

  describe('a stored old-name setting decides each tool as the hand gate did (term 2)', () => {
    const rows = RELAY_SETTINGS_TOOL_NAMES.flatMap((tool) =>
      (['in-session', 'external'] as const).map((server) => [tool, server] as const)
    );
    const idOf = (tool: string) =>
      relaySettingsAgentToolsDomain.capabilities.find((c) => c.gateActionId === tool)!;
    const argsOf = (tool: string) =>
      tool === 'relay_list_adapters' || tool === 'relay_reload_adapters' ? {} : { id: 'tg' };

    it.each(rows)('%s on %s: a stored Blocked blocks, and nothing runs', async (tool, server) => {
      config.defaults.actions[tool] = 'blocked';
      const payload = payloadOf(await call(idOf(tool).id, argsOf(tool), { server }));
      expect(payload).toMatchObject({ capabilityId: tool, reason: 'permission_blocked' });
      expect(manager.enable).not.toHaveBeenCalled();
      expect(manager.disable).not.toHaveBeenCalled();
      expect(manager.reload).not.toHaveBeenCalled();
    });

    it.each(rows)(
      '%s on %s: a stored Ask asks where it changes something',
      async (tool, server) => {
        config.defaults.actions[tool] = 'ask';
        const capability = idOf(tool);
        const payload = payloadOf(await call(capability.id, argsOf(tool), { server }));
        if (capability.tier === 'observe') {
          expect(payload).toEqual({ adapters: [], count: 0 });
          return;
        }
        expect(payload).toMatchObject({
          status: 'approval_required',
          capabilityId: tool,
          capabilityTitle: capability.title,
        });
      }
    );
  });
});
