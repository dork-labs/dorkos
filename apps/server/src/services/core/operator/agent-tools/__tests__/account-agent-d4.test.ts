/**
 * Proof D4 for the account tools and `create_agent` (spec
 * `computer-side-starts-alone` §8, C9b): on the real in-session and external
 * servers each keeps its name, words, search hint, audit name, tier, area, card
 * fields and annotations; `accounts_usage` needs the local token and still lists
 * its result; its listed input gains nothing but `approvalToken` where it can
 * ask; an extra argument is still dropped; a turn that read outside words is
 * refused the account tools in a session; the loopback runtimes are not offered
 * them; and with nothing wired each refuses. Then Security's term 2: a stored
 * old-name setting decides each call as the hand gate did, on both servers.
 *
 * @module services/core/operator/agent-tools/__tests__/account-agent-d4
 */
import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { createTestDb } from '@dorkos/test-utils/db';
import { noopLogger } from '@dorkos/shared/logger';
import type { PermissionConfigInput } from '@dorkos/shared/permissions';
import { searchHintFrom } from '../../../../runtimes/shared/tools/tool-exposure-policy.js';
import { createDorkOsToolServer } from '../../../../runtimes/claude-code/mcp-tools/index.js';
import { createExternalMcpServer } from '../../../mcp-server.js';
import {
  GUARDED_READ_ONLY_TOOL_NAMES,
  readOnlyMcpToolNamesOf,
} from '../../../external-mcp/tool-security.js';
import type { AgentToolDeps } from '../../../agent-tool-kit/agent-tool-kit.js';
import { ApprovalService } from '../../../approvals/index.js';
import { eventFanOut } from '../../../event-fan-out.js';
import { composeRegistry } from '../../../capabilities/registry.js';
import { invokeCapabilityAsMcpResult } from '../../../capabilities/mcp-projection.js';
import {
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../../capabilities/tier-enforcement.js';
import {
  initPermissionGate,
  resetPermissionGate,
} from '../../../capabilities/permission-enforcement.js';
import { setAccountUsageStore } from '../../../usage/current-usage-store.js';
import type { AccountUsageStore } from '../../../usage/account-usage-store.js';
import { noteRoomTurnWords } from '../../../turn-power/outside-words.js';
import type { AgentIdentity } from '../../../agent-identity/index.js';
import { createCoreToolReach } from '../../../../../startup/agent-tool-reach/core-tool-reach.js';
import {
  ACCOUNT_AGENT_TOOL_NAMES,
  agentsCreateAgentToolsDomain,
  runtimesAccountToolsDomain,
} from '../account-agent-capabilities.js';

/** The hand table's rows, as they stood before C9b (the hand table, gone since C9b), and the presets. */
const HAND_ROWS = {
  accounts_usage: {
    tier: 'observe',
    area: null,
    title: 'Read how much of each Claude account is used',
    fields: undefined,
    idempotent: true,
    input: [],
  },
  accounts_probe: {
    tier: 'act',
    area: null,
    title: "Check a Claude account's usage without running a turn",
    fields: undefined,
    idempotent: true,
    input: ['account'],
  },
  create_agent: {
    tier: 'act',
    area: 'agents',
    title: 'Create a new agent workspace',
    fields: ['name', 'directory'],
    idempotent: false,
    input: ['name', 'directory', 'description', 'runtime', 'heartbeatTemplate'],
  },
} as const;

const AGENT: AgentIdentity = {
  agentPath: '/made-up/agents/wren',
  displayName: 'Wren',
  createdAt: '2026-11-01T00:00:00.000Z',
};

const DOMAINS = [runtimesAccountToolsDomain, agentsCreateAgentToolsDomain];
const capabilityOf = (name: string) =>
  DOMAINS.flatMap((d) => d.capabilities).find((c) => c.gateActionId === name)!;

/** Tool deps with the live reach, or with nothing wired. */
function deps(wired = true): AgentToolDeps {
  return {
    transcriptReader: { listSessions: async () => [] },
    defaultCwd: '/tmp/d4',
    dorkHome: '/tmp/d4-home',
    ...(wired ? { coreReach: createCoreToolReach() } : {}),
  } as unknown as AgentToolDeps;
}

/** A registered tool, as the MCP SDK keeps it. */
interface Registered {
  description?: string;
  inputSchema?: { shape?: Record<string, unknown> };
  outputSchema?: unknown;
  annotations?: Record<string, boolean>;
  _meta?: Record<string, unknown>;
  handler: (args: unknown, extra: unknown) => Promise<CallToolResult>;
}

const registered = (server: unknown) =>
  (server as { _registeredTools: Record<string, Registered> })._registeredTools;
const payloadOf = (result: CallToolResult) =>
  JSON.parse((result.content[0] as { text: string }).text) as Record<string, unknown>;

// A real in-session server always serves one chat, so the server here names one.
const inSession = registered(createDorkOsToolServer(deps(), undefined, 'ses-d4').instance);
const external = registered(createExternalMcpServer(deps()));

const ACCOUNTS = [{ runtime: 'claude-code', accountId: 'default', state: 'ok' }];
beforeEach(() => setAccountUsageStore({ list: () => ACCOUNTS } as unknown as AccountUsageStore));
afterEach(() => setAccountUsageStore(undefined));

describe.each(ACCOUNT_AGENT_TOOL_NAMES)('%s (D4)', (name) => {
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
    expect(capability.area).toBe(row.area);
    expect(capability.title).toBe(row.title);
    expect(capability.approvalDisplayFields).toEqual(row.fields);
  });

  it('lists the same input, plus approvalToken only where it can ask', () => {
    const canAsk = row.tier === 'act' && row.area !== null;
    for (const server of [inSession, external]) {
      const keys = Object.keys(server[name]!.inputSchema?.shape ?? {}).sort();
      expect(keys).toEqual([...row.input, ...(canAsk ? ['approvalToken'] : [])].sort());
    }
  });

  it('keeps its external annotations; none is tokenless, and accounts_usage is guarded', () => {
    expect(external[name]!.annotations).toEqual({
      readOnlyHint: row.tier === 'observe',
      destructiveHint: false,
      idempotentHint: row.idempotent,
      openWorldHint: false,
    });
    for (const domain of DOMAINS) expect(readOnlyMcpToolNamesOf(domain).has(name)).toBe(false);
    expect(GUARDED_READ_ONLY_TOOL_NAMES.has(name)).toBe(name === 'accounts_usage');
  });
});

describe('the account tools and create_agent beside one another (D4)', () => {
  it('accounts_usage still answers structured content, and lists its result on /mcp', async () => {
    for (const server of [inSession, external]) {
      const result = await server.accounts_usage!.handler({ bogus: 1 }, {});
      expect(result.structuredContent).toEqual({ attention: [], accounts: ACCOUNTS });
    }
    expect(external.accounts_usage!.outputSchema).toBeDefined();
  });

  it('refuses the account tools to a session whose turn read outside words, not to /mcp', async () => {
    const registry = composeRegistry(DOMAINS, { logger: noopLogger, operatorDeps: deps() });
    noteRoomTurnWords('ses-marked', true);
    const marked = await invokeCapabilityAsMcpResult(
      registry,
      'runtimes.read_account_usage',
      {},
      {
        identity: AGENT,
        sessionId: 'ses-marked',
        mcpServer: 'in-session',
      }
    );
    expect(payloadOf(marked)).toMatchObject({ code: 'MARKED_TURN' });
    const outside = await invokeCapabilityAsMcpResult(
      registry,
      'runtimes.read_account_usage',
      {},
      {
        identity: AGENT,
        sessionId: 'ses-marked',
        mcpServer: 'external',
      }
    );
    expect(outside.isError).toBeFalsy();
    noteRoomTurnWords('ses-marked', false);
  });

  it('asks an in-session call with no session id about its mark, by its agent', async () => {
    const reach = createCoreToolReach();
    const asked = vi.fn(() => true);
    const tools = { ...deps(), coreReach: { ...reach, turnReadOutsideWords: asked } };
    const registry = composeRegistry(DOMAINS, { logger: noopLogger, operatorDeps: tools });
    const result = await invokeCapabilityAsMcpResult(
      registry,
      'runtimes.read_account_usage',
      {},
      { identity: AGENT, mcpServer: 'in-session' }
    );
    expect(asked).toHaveBeenCalledWith(undefined, AGENT.agentPath);
    expect(payloadOf(result)).toMatchObject({ code: 'MARKED_TURN' });
  });

  it('refuses an in-session call with no session id and no verified agent', async () => {
    const registry = composeRegistry(DOMAINS, { logger: noopLogger, operatorDeps: deps() });
    for (const id of ['runtimes.read_account_usage', 'runtimes.probe_account_usage']) {
      const input = id === 'runtimes.probe_account_usage' ? { account: 'default' } : {};
      const result = await invokeCapabilityAsMcpResult(registry, id, input, {
        mcpServer: 'in-session',
      });
      expect(payloadOf(result)).toMatchObject({ code: 'MARKED_TURN' });
    }
  });

  it('refuses each with nothing wired to reach', async () => {
    const registry = composeRegistry(DOMAINS, { logger: noopLogger, operatorDeps: deps(false) });
    for (const [id, args, code] of [
      ['runtimes.read_account_usage', {}, 'ACCOUNTS_UNWIRED'],
      ['runtimes.probe_account_usage', { account: 'default' }, 'ACCOUNTS_UNWIRED'],
      ['agents.create_agent', { name: 'scout' }, 'CREATE_AGENT_UNWIRED'],
    ] as const) {
      const result = await invokeCapabilityAsMcpResult(registry, id, args, {});
      expect(payloadOf(result), id).toMatchObject({ code });
    }
  });

  it('are not offered to Codex, OpenCode or Doe: the loopback listener hides all three', () => {
    const read = (path: string) =>
      fs.readFileSync(new URL(`../../../../../startup/${path}`, import.meta.url), 'utf8');
    const hidden = read('agent-tool-reach/loopback-hidden-tools.ts');
    expect(hidden).toContain('...ACCOUNT_TOOL_NAMES,');
    expect(hidden).toContain('...CREATE_AGENT_TOOL_NAMES,');
    const source = read('steps/capabilities.ts');
    const factory = source.slice(source.indexOf('agentServerFactory'));
    expect(factory.indexOf('...LOOPBACK_HIDDEN_TOOL_NAMES')).toBeGreaterThan(-1);
    expect(factory.indexOf('...LOOPBACK_HIDDEN_TOOL_NAMES')).toBeLessThan(
      factory.indexOf('createAgentRuntimeMcpServer(')
    );
  });
});

describe('a stored old-name setting decides each tool as the hand gate did (term 2)', () => {
  let config: PermissionConfigInput;
  const create = vi.fn();

  beforeEach(() => {
    config = { preset: 'trusted', defaults: { areas: {}, actions: {} } };
    vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
    initCapabilityTierGate({ approvals: new ApprovalService(createTestDb()) });
    initPermissionGate({ readConfig: () => config });
    create.mockReset();
  });

  afterEach(() => {
    resetCapabilityTierGate();
    resetPermissionGate();
    vi.restoreAllMocks();
  });

  const registry = composeRegistry(DOMAINS, {
    logger: noopLogger,
    operatorDeps: {
      ...deps(),
      coreReach: {
        ...createCoreToolReach(),
        createAgentWorkspace: (...args: unknown[]) => create(...args),
        probeAccount: async () => ({ probe: 'ok' }),
      },
    } as never,
  });
  const ARGS: Record<string, Record<string, unknown>> = {
    accounts_probe: { account: 'default' },
    create_agent: { name: 'scout' },
  };
  const rows = ACCOUNT_AGENT_TOOL_NAMES.flatMap((tool) =>
    (['in-session', 'external'] as const).map((server) => [tool, server] as const)
  );
  const call = (tool: string, server: 'in-session' | 'external') =>
    invokeCapabilityAsMcpResult(registry, capabilityOf(tool).id, ARGS[tool] ?? {}, {
      identity: AGENT,
      sessionId: 'ses-a',
      mcpServer: server,
    });

  // The account tools have no area (`always on`): the tier decides, on the hand gate and the
  // registry alike, so a stored setting under the old name neither blocks nor asks them.
  it.each(rows)(
    '%s on %s: a stored Blocked blocks where an area holds it',
    async (tool, server) => {
      config.defaults.actions[tool] = 'blocked';
      const payload = payloadOf(await call(tool, server));
      if (capabilityOf(tool).area === null) {
        expect(payload.reason).not.toBe('permission_blocked');
        return;
      }
      expect(payload).toMatchObject({ capabilityId: tool, reason: 'permission_blocked' });
      expect(create).not.toHaveBeenCalled();
    }
  );

  it.each(rows)('%s on %s: a stored Ask asks where it can', async (tool, server) => {
    config.defaults.actions[tool] = 'ask';
    const capability = capabilityOf(tool);
    const payload = payloadOf(await call(tool, server));
    if (capability.area === null) {
      expect(payload.status).not.toBe('approval_required');
      return;
    }
    expect(payload).toMatchObject({
      status: 'approval_required',
      capabilityId: tool,
      capabilityTitle: capability.title,
    });
    expect(create).not.toHaveBeenCalled();
  });
});
