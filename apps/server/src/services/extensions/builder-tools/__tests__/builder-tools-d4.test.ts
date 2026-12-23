/**
 * Proof D4 for the six mini app builder tools (spec `computer-side-starts-alone`
 * §8, C9b): on the real in-session and external servers each keeps its name,
 * words, search hint, audit name, tier, area, card fields and annotations; the
 * `get_extension_api` stays tokenless and the other two reads need the local
 * token; its listed input gains nothing but
 * `approvalToken` where it can ask; an extra argument is still dropped;
 * `get_extension_api` still answers plain text; the loopback runtimes are not
 * offered them; they are listed with no extension manager and answer that the
 * system is not available; `create_extension` refuses with its deny helpers
 * unwired (S4), reads the turn's live facts only from the in-session server
 * (S2), and a marked turn never approves its own create. Then Security's term 2: a stored old-name setting decides each call as
 * the hand gate did, on both servers.
 *
 * @module services/extensions/builder-tools/__tests__/builder-tools-d4
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { createTestDb } from '@dorkos/test-utils/db';
import { noopLogger } from '@dorkos/shared/logger';
import type { PermissionConfigInput } from '@dorkos/shared/permissions';
import { composeDorkOsToolServer } from '../../../../startup/agent-tool-reach/in-session-tools.js';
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
import { noteRoomTurnWords } from '../../../core/turn-power/outside-words.js';
import { createBuilderToolReach } from '../../../../startup/agent-tool-reach/builder-tool-reach.js';
import { EXTENSION_API_REFERENCE } from '../extension-api-reference.js';
import { EXTENSION_BUILDER_TOOL_NAMES } from '../../../core/tool-names/tool-names.js';
import { extensionBuilderToolsDomain } from '../builder-tool-capabilities.js';

/** The hand table's rows, as they stood before C9b (the hand table, gone since C9b), and the presets. */
const HAND_ROWS = {
  get_extension_api: { tier: 'observe', area: null, title: 'Read the extension API reference' },
  list_extensions: { tier: 'observe', area: null, title: 'List extensions' },
  get_extension_errors: { tier: 'observe', area: null, title: 'Read extension errors' },
  create_extension: { tier: 'act', area: 'packages', title: 'Scaffold a new extension' },
  reload_extensions: { tier: 'act', area: 'packages', title: 'Reload extensions' },
  test_extension: { tier: 'act', area: 'packages', title: 'Compile and test an extension' },
} as const;
/** The cards name the extension as `extension` (the hand rows showed a bare `id`). */
const FIELDS: Record<string, readonly string[] | undefined> = {
  create_extension: ['name', 'scope'],
  reload_extensions: ['extension'],
  test_extension: ['extension'],
};
const INPUTS: Record<string, string[]> = {
  get_extension_api: [],
  list_extensions: [],
  get_extension_errors: [],
  create_extension: ['name', 'description', 'template', 'scope'],
  reload_extensions: ['id'],
  test_extension: ['id'],
};
/** The external presets: create is not idempotent, the rest are. */
const IDEMPOTENT = (name: string) => name !== 'create_extension';

const AGENT: AgentIdentity = {
  agentPath: '/made-up/agents/wren',
  displayName: 'Wren',
  createdAt: '2026-11-01T00:00:00.000Z',
};

const manager = {
  listPublic: vi.fn(() => []),
  listErrors: vi.fn(() => []),
  getServerHandler: vi.fn(() => undefined),
  createExtension: vi.fn(async () => ({ id: 'made-up-card', autoApproved: false })),
  reload: vi.fn(async () => []),
  reloadExtension: vi.fn(),
  testExtension: vi.fn(),
  testServerCompilation: vi.fn(),
};

/** Tool deps with an extension manager and the reach, or without either. */
function deps(opts: { manager?: boolean; reach?: boolean } = {}): AgentToolDeps {
  return {
    transcriptReader: { listSessions: async () => [] },
    defaultCwd: '/tmp/d4',
    dorkHome: '/tmp/d4-home',
    ...(opts.manager === false ? {} : { extensionManager: manager }),
    ...(opts.reach === false ? {} : { extensionsReach: createBuilderToolReach() }),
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
const textOf = (result: CallToolResult) => (result.content[0] as { text: string }).text;
const payloadOf = (result: CallToolResult) => JSON.parse(textOf(result)) as Record<string, unknown>;

const inSession = registered(composeDorkOsToolServer(deps()).instance);
const external = registered(createExternalMcpServer(deps()));
const capabilityOf = (name: string) =>
  extensionBuilderToolsDomain.capabilities.find((c) => c.gateActionId === name)!;

beforeEach(() => vi.clearAllMocks());

describe.each(EXTENSION_BUILDER_TOOL_NAMES)('%s (D4)', (name) => {
  const capability = capabilityOf(name);
  const row = HAND_ROWS[name];

  it('keeps its audit name, tier, area, card title and card fields', () => {
    expect(capability.auditAction).toBe(`mcp.${name}`);
    expect(capability.tier).toBe(row.tier);
    expect(capability.area).toBe(row.area);
    expect(capability.title).toBe(row.title);
    expect(capability.approvalDisplayFields).toEqual(FIELDS[name]);
  });

  it('lists the same input, plus approvalToken only where it can ask', () => {
    const canAsk = row.tier === 'act' && row.area !== null;
    for (const server of [inSession, external]) {
      const keys = Object.keys(server[name]!.inputSchema?.shape ?? {}).sort();
      expect(keys).toEqual([...INPUTS[name]!, ...(canAsk ? ['approvalToken'] : [])].sort());
    }
  });

  it('keeps its external annotations; get_extension_api is tokenless, the other reads guarded', () => {
    expect(external[name]!.annotations).toEqual({
      readOnlyHint: row.tier === 'observe',
      destructiveHint: false,
      idempotentHint: IDEMPOTENT(name),
      openWorldHint: false,
    });
    expect(readOnlyMcpToolNamesOf(extensionBuilderToolsDomain).has(name)).toBe(
      name === 'get_extension_api'
    );
    expect(GUARDED_READ_ONLY_TOOL_NAMES.has(name)).toBe(
      name === 'list_extensions' || name === 'get_extension_errors'
    );
  });
});

describe('the mini app builder tools beside one another (D4)', () => {
  it('get_extension_api still answers its reference as plain text, an extra argument dropped', async () => {
    for (const server of [inSession, external]) {
      const result = await server.get_extension_api!.handler({ bogus: 1 }, {});
      expect(textOf(result)).toBe(EXTENSION_API_REFERENCE);
    }
  });

  it('are listed with no extension manager, and answer that the system is not available', async () => {
    for (const server of [
      registered(composeDorkOsToolServer(deps({ manager: false })).instance),
      registered(createExternalMcpServer(deps({ manager: false }))),
    ]) {
      for (const name of EXTENSION_BUILDER_TOOL_NAMES) expect(server[name], name).toBeDefined();
      expect(payloadOf(await server.list_extensions!.handler({}, {}))).toEqual({
        error: 'Extension system is not available',
      });
    }
  });

  it('create_extension refuses, and creates nothing, with its deny helpers unwired (S4)', async () => {
    const registry = composeRegistry([extensionBuilderToolsDomain], {
      logger: noopLogger,
      operatorDeps: deps({ reach: false }),
    });
    const result = await invokeCapabilityAsMcpResult(
      registry,
      'extensions.create_extension',
      { name: 'made-up-card' },
      {}
    );
    expect(payloadOf(result)).toMatchObject({ code: 'CREATE_EXTENSION_UNWIRED' });
    expect(manager.createExtension).not.toHaveBeenCalled();
  });

  describe('who approves its own create (S2, and Security on C9b-7)', () => {
    // The reach reads a turn's marks; this one says `ses-marked` carries the outsider mark.
    const markedReach = {
      ...createBuilderToolReach(),
      turnReadOutsideWords: (sessionId: string | null | undefined, agentPath?: string) =>
        sessionId === 'ses-marked' ||
        createBuilderToolReach().turnReadOutsideWords(sessionId, agentPath),
    };
    const registry = composeRegistry([extensionBuilderToolsDomain], {
      logger: noopLogger,
      operatorDeps: { ...deps(), extensionsReach: markedReach } as never,
    });
    const atFull = Object.freeze({ chosenFull: true, ceilinged: false });
    /** One create, and whether the manager was asked to approve it as it was made. */
    const create = async (context: Record<string, unknown>) => {
      manager.createExtension.mockClear();
      await invokeCapabilityAsMcpResult(
        registry,
        'extensions.create_extension',
        { name: 'card' },
        context
      );
      return (
        manager.createExtension.mock.calls[0] as unknown as [
          { approveIfTrusted: boolean; agentHome?: string },
        ]
      )[0];
    };
    const inSession = (sessionId: string) => ({
      identity: AGENT,
      sessionId,
      mcpServer: 'in-session',
      sessionTurnFacts: atFull,
    });
    afterEach(() => noteRoomTurnWords('ses-words', false));

    it('approves it at Full, for an unmarked verified agent in its own session', async () => {
      expect(await create(inSession('ses-clean'))).toMatchObject({
        approveIfTrusted: true,
        agentHome: AGENT.agentPath,
      });
    });

    it('parks a marked turn at Full', async () => {
      expect((await create(inSession('ses-marked'))).approveIfTrusted).toBe(false);
    });

    it('keeps a turn whose only sign is the outside-words note out of its own folder (DOR-5023)', async () => {
      // Held the way the folder's file and shell rules hold it: nothing is made there to park.
      noteRoomTurnWords('ses-words', true);
      manager.createExtension.mockClear();
      const result = await invokeCapabilityAsMcpResult(
        registry,
        'extensions.create_extension',
        { name: 'card' },
        inSession('ses-words') as Record<string, unknown>
      );
      expect(manager.createExtension).not.toHaveBeenCalled();
      expect(
        JSON.parse((result as { content: Array<{ text: string }> }).content[0]!.text)
      ).toMatchObject({
        status: 'not_created',
        reason: 'own_folder_read_only',
      });
    });

    it('reads a verified agent with no session wide, and approves a clean one', async () => {
      const opts = await create({
        identity: AGENT,
        mcpServer: 'in-session',
        sessionTurnFacts: atFull,
      });
      expect(opts.approveIfTrusted).toBe(true);
    });

    it('parks a call with no session and no verified agent', async () => {
      const opts = await create({ mcpServer: 'in-session', sessionTurnFacts: atFull });
      expect(opts.approveIfTrusted).toBe(false);
    });

    it('creates nothing for an agent that was presented but not verified, even at Full', async () => {
      manager.createExtension.mockClear();
      const result = await invokeCapabilityAsMcpResult(
        registry,
        'extensions.create_extension',
        { name: 'card', scope: 'global' },
        {
          sessionId: 'ses-clean',
          agentIdentityPresented: true,
          mcpServer: 'in-session',
          sessionTurnFacts: atFull,
        }
      );
      expect(manager.createExtension).not.toHaveBeenCalled();
      expect(JSON.parse((result.content[0] as { text: string }).text)).toMatchObject({
        status: 'not_created',
        reason: 'agent_unverified',
      });
    });

    it('holds a native call, which carries no live facts, out of its own folder (C12k)', async () => {
      manager.createExtension.mockClear();
      // What the loopback listener hands in: the verified agent and chat, no live facts.
      const native = { identity: AGENT, sessionId: 'ses-clean', mcpServer: 'in-session' };
      const result = await invokeCapabilityAsMcpResult(
        registry,
        'extensions.create_extension',
        { name: 'card' },
        native as Record<string, unknown>
      );
      expect(manager.createExtension).not.toHaveBeenCalled();
      expect(JSON.parse((result.content[0] as { text: string }).text)).toMatchObject({
        status: 'not_created',
        reason: 'own_folder_read_only',
      });
    });

    it('never approves anything created over /mcp, which cannot carry the session facts', async () => {
      const opts = await create({ ...inSession('ses-clean'), mcpServer: 'external' });
      expect(opts.approveIfTrusted).toBe(false);
      expect(opts.agentHome).toBeUndefined();
    });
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

  const registry = composeRegistry([extensionBuilderToolsDomain], {
    logger: noopLogger,
    operatorDeps: deps(),
  });
  const ARGS: Record<string, Record<string, unknown>> = {
    create_extension: { name: 'made-up-card' },
    reload_extensions: { id: 'made-up-card' },
    test_extension: { id: 'made-up-card' },
  };
  const rows = EXTENSION_BUILDER_TOOL_NAMES.flatMap((tool) =>
    (['in-session', 'external'] as const).map((server) => [tool, server] as const)
  );
  const call = (tool: string, server: 'in-session' | 'external') =>
    invokeCapabilityAsMcpResult(registry, capabilityOf(tool).id, ARGS[tool] ?? {}, {
      identity: AGENT,
      sessionId: 'ses-a',
      mcpServer: server,
    });

  // The three reads have no area (`always on`): the tier decides, on the hand gate and the
  // registry alike, so a stored setting under the old name neither blocks nor asks them.
  it.each(rows)(
    '%s on %s: a stored Blocked blocks where an area holds it',
    async (tool, server) => {
      config.defaults.actions[tool] = 'blocked';
      const result = await call(tool, server);
      if (capabilityOf(tool).area === null) {
        expect(result.isError).toBeFalsy();
        return;
      }
      expect(payloadOf(result)).toMatchObject({ capabilityId: tool, reason: 'permission_blocked' });
      expect(manager.createExtension).not.toHaveBeenCalled();
      expect(manager.reload).not.toHaveBeenCalled();
      expect(manager.testExtension).not.toHaveBeenCalled();
    }
  );

  it.each(rows)('%s on %s: a stored Ask asks where an area holds it', async (tool, server) => {
    config.defaults.actions[tool] = 'ask';
    const capability = capabilityOf(tool);
    const result = await call(tool, server);
    if (capability.area === null) {
      expect(result.isError).toBeFalsy();
      return;
    }
    expect(payloadOf(result)).toMatchObject({
      status: 'approval_required',
      capabilityId: tool,
      capabilityTitle: capability.title,
    });
  });
});
