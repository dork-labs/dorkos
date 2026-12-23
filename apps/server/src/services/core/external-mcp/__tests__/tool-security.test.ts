/**
 * Drift-guard for the read-only carve-out SSOT (DOR-278).
 *
 * READ_ONLY_MCP_TOOL_NAMES must stay in exact lock-step with the tools the live
 * server advertises as `readOnlyHint: true`. This test stands up the real
 * `createExternalMcpServer` (with marketplace + connector deps so all 31
 * read-only tools register), issues a `tools/list`, and asserts the constant
 * equals the live set in BOTH directions — so the carve-out can never silently
 * drift from the annotations it mirrors.
 *
 * @vitest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import request, { type Response } from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';

// Manifest reader used by the get_agent handler.
vi.mock('@dorkos/shared/manifest', () => ({
  readManifest: vi.fn().mockResolvedValue(null),
}));

import { createExternalMcpServer } from '../../mcp-server.js';
import { createApiApp } from '../../../../http/api-chain.js';
import { frontDoorListener } from '../../../../http/front-door.js';
import { createMcpRoutes } from '../../../../routes/mcp.js';
import { MainRequestAdmission } from '../../lifecycle/main-request-admission.js';
import { initConfigManager } from '../../config-manager.js';
import { rotateMcpLocalToken } from '../../auth/mcp-local-token.js';
import {
  GUARDED_READ_ONLY_TOOL_NAMES,
  bindReadOnlyMcpToolRegistry,
  readOnlyMcpToolNames,
  readOnlyMcpToolNamesOf,
} from '../tool-security.js';
import { readOnlyCarveOutToolNames } from '../../capabilities/index.js';
import { operatorDomain } from '../../operator/operator-capabilities.js';
import { marketplaceDomain } from '../../../marketplace-mcp/marketplace-capabilities.js';
import { connectorDomain } from '../../../connectors/connector-capabilities.js';
import type { ConnectorCapabilityDeps } from '../../../connectors/connector-capabilities.js';
import { mcpDomain } from '../../../mesh/mcp-capabilities.js';
import type { McpCapabilityDeps } from '../../../mesh/mcp-capability-deps.js';
import { roomsDomain } from '../../../rooms/room-capabilities.js';
import { capabilitiesDomain } from '../../self-description/capabilities-domain.js';
import { coreAgentToolsDomain } from '../../operator/agent-tools/core-agent-capabilities.js';
import { relaySettingsAgentToolsDomain } from '../../../relay/agent-tools/relay-settings-capabilities.js';
import { relayTraceAgentToolsDomain } from '../../../relay/agent-tools/trace-capabilities.js';
import { meshAgentToolsDomain } from '../../../mesh/agent-tools/mesh-agent-capabilities.js';
import {
  agentsCreateAgentToolsDomain,
  runtimesAccountToolsDomain,
} from '../../operator/agent-tools/account-agent-capabilities.js';
import { extensionBuilderToolsDomain } from '../../../extensions/builder-tools/builder-tool-capabilities.js';
import { relayMessageAgentToolsDomain } from '../../../relay/agent-tools/relay-message-capabilities.js';
import { uiDomain } from '../../self-description/dorkos-registry.js';
import { docChannelDomain } from '../../../canvas/doc-channel/grant-capabilities.js';
import { composeDorkOsCapabilityRegistry } from '../../self-description/dorkos-registry.js';
import type { AgentToolDeps } from '../../agent-tool-kit/agent-tool-kit.js';
import type { MarketplaceMcpDeps } from '../../../marketplace-mcp/marketplace-mcp-tools.js';

const requestTarget = swappableServer();

/** Minimal AgentToolDeps — only the fields registration touches are set. */
function createMinimalDeps(): AgentToolDeps {
  return {
    transcriptReader: {
      listSessions: vi.fn().mockResolvedValue([]),
    } as unknown as AgentToolDeps['transcriptReader'],
    defaultCwd: '/tmp/test',
    dorkHome: '/tmp/dorkos-test-home',
    // Relay and a chat-connection manager run, so their tools are live (C9b `requires`).
    adapterManager: { listAdapters: () => [] } as unknown as AgentToolDeps['adapterManager'],
    relayCore: {} as unknown as AgentToolDeps['relayCore'],
    traceStore: {
      getMetrics: () => ({ totalMessages: 0 }),
    } as unknown as AgentToolDeps['traceStore'],
  };
}

/**
 * Minimal MarketplaceMcpDeps. Registration only calls the `create*Handler(deps)`
 * factories (which return closures without dereferencing deps), so a stub bundle
 * is enough to register all five marketplace read-only tools — without these the
 * live count is 23, not 28. See `createExternalMcpServer`, which only joins the
 * marketplace capabilities to the registry when `marketplaceDeps` is present.
 */
function createMarketplaceDeps(): MarketplaceMcpDeps {
  return {
    dorkHome: '/tmp/test',
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  } as unknown as MarketplaceMcpDeps;
}

/**
 * The live server, composed with all three domain bundles (stubs are enough:
 * tools/list registers, never invokes), exactly as boot does — without
 * `connectorDeps` the live server would omit the connector tools while the
 * constant lists them.
 */
const liveDeps = createMinimalDeps();
const liveMarketplaceDeps = createMarketplaceDeps();
const liveRegistry = composeDorkOsCapabilityRegistry({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never,
  operatorDeps: liveDeps,
  marketplaceDeps: liveMarketplaceDeps,
  connectorDeps: {} as ConnectorCapabilityDeps,
  mcpDeps: {} as McpCapabilityDeps,
  // Composed in so the rooms tools are LIVE on the server this test reads
  // `tools/list` from. They contribute nothing to the carve-out, which is
  // exactly the claim worth guarding: without the domain here, a later
  // `readOnlyCarveOut: true` on a room read would widen the tokenless
  // surface and every assertion below would still pass.
  roomDeps: {} as never,
});

/** The carve-out, read from the same registry the live server lists from (C9b). */
const READ_ONLY_MCP_TOOL_NAMES = readOnlyMcpToolNamesOf(liveRegistry);

function createLiveServer() {
  return createExternalMcpServer(liveDeps, liveMarketplaceDeps, liveRegistry);
}

let dorkHome: string;
let localToken: string;

// The production `/mcp` mount: the `/api` chain, then the endpoint's own gates
// (origin, on/off switch, credential, rate limit) in front of a fresh server
// per POST.
beforeAll(() => {
  dorkHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-tool-security-'));
  initConfigManager(dorkHome);
  localToken = rotateMcpLocalToken(dorkHome);
  const app = createApiApp({ admission: new MainRequestAdmission() });
  app.route('/mcp', createMcpRoutes(createLiveServer));
  requestTarget.mount(frontDoorListener(app));
});

afterAll(() => {
  fs.rmSync(dorkHome, { recursive: true, force: true });
});

/** A tool entry as returned by tools/list, with its annotations. */
interface ToolListEntry {
  name: string;
  annotations?: { readOnlyHint?: boolean };
}

/** Fetch every tool from the live server's tools/list, with annotations. */
async function fetchLiveTools(): Promise<ToolListEntry[]> {
  const res = await request(requestTarget.server)
    .post('/mcp')
    .set('Authorization', `Bearer ${localToken}`)
    .set('Content-Type', 'application/json')
    .set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', method: 'tools/list', id: 1 });

  expect(res.status).toBe(200);
  const body = parseResponse(res);
  return (body.result?.tools ?? []) as ToolListEntry[];
}

describe('READ_ONLY_MCP_TOOL_NAMES drift guard', () => {
  it('has exactly 21 members (the audited read-only set)', () => {
    // A hard count anchors the constant against silent additions/removals.
    // 21 registry-derived carve-outs, and no hand list since C9b:
    // 5 operator, 5 marketplace, 2 connector, `mcp_list_server` from the
    // MCP-server-management domain, `list_capabilities` from the self-description
    // domain, the two tasks reads (C9a), three of the core reads, `relay_get_metrics` and
    // `get_extension_api` (C9b), which moved from the legacy list; `list_extensions` and
    // `get_extension_errors` need the local token; the four agent directory reads need the local token too; `get_agent`, `relay_list_adapters` and
    // `relay_get_trace` need the local token since C9b, and so do `relay_list_endpoints` and
    // `binding_list`. A carve-out only counts when its tool reaches the
    // `external` server, which is what `readOnlyCarveOutToolNames` checks.
    //
    // 31 -> 32 for `feedback_draft` (DOR-2056). It is tokenless on the login-off
    // external server deliberately: it discloses a strict SUBSET of `config_get`,
    // which is already in this set, and it sends nothing.
    expect(READ_ONLY_MCP_TOOL_NAMES.size).toBe(21);
  });

  it('every live tool with readOnlyHint === true is accounted for', async () => {
    // Direction A: a live read-only tool is either tokenless or DELIBERATELY
    // guarded — never merely absent. That is what keeps the two sets from
    // leaving a tool between them, now that read-only no longer implies
    // tokenless (the rooms history tools return other people's messages).
    const tools = await fetchLiveTools();
    const liveReadOnly = tools
      .filter((t) => t.annotations?.readOnlyHint === true)
      .map((t) => t.name);
    expect(liveReadOnly.length).toBeGreaterThan(0);
    for (const name of liveReadOnly) {
      expect(
        READ_ONLY_MCP_TOOL_NAMES.has(name) || GUARDED_READ_ONLY_TOOL_NAMES.has(name),
        `${name} is read-only but neither in the carve-out nor deliberately guarded`
      ).toBe(true);
    }
  });

  it('never projects private connector inventory, connect flows, or access mutations', async () => {
    const names = (await fetchLiveTools()).map((tool) => tool.name);
    expect(names).not.toEqual(
      expect.arrayContaining([
        'connector_list_accounts',
        'connector_start_connect',
        'connector_poll_connect',
        'connector_attach_account',
        'connector_detach_account',
      ])
    );
  });

  it('names a deliberately guarded tool only when that tool is live and read-only', async () => {
    // The exclusion list is not a place to park a name. Every entry has to be a
    // real read-only tool on this server, or it is documenting a decision about
    // something that does not exist.
    const tools = await fetchLiveTools();
    const liveReadOnly = new Set(
      tools.filter((t) => t.annotations?.readOnlyHint === true).map((t) => t.name)
    );
    for (const name of GUARDED_READ_ONLY_TOOL_NAMES) {
      expect(liveReadOnly.has(name), `${name} is not a live read-only tool`).toBe(true);
    }
    // And the two sets are disjoint — a tool cannot be both tokenless and held back.
    for (const name of GUARDED_READ_ONLY_TOOL_NAMES) {
      expect(READ_ONLY_MCP_TOOL_NAMES.has(name), `${name} is in both sets`).toBe(false);
    }
  });

  it('keeps every rooms read out of the tokenless surface', async () => {
    // Named rather than left to the general rule, because this is the security
    // decision the general rule exists to protect: an unauthenticated local
    // caller may run a health check, and may not read somebody's conversations
    // — nor find out which rooms they have (DOR-1532), who is in them, or which
    // of them hold a named person (DOR-1610).
    const wanted = [
      'find_room',
      'get_room',
      'list_member_rooms',
      'read_room_history',
      'search_member_rooms',
      'search_room_history',
    ];
    const tools = await fetchLiveTools();
    const roomReads = tools
      .filter((t) => wanted.includes(t.name))
      .map((t) => t.name)
      .sort();

    expect(roomReads, 'all six reads are live on the external server').toEqual(wanted);
    for (const name of roomReads) {
      expect(READ_ONLY_MCP_TOOL_NAMES.has(name)).toBe(false);
    }
  });

  it('every name in the constant is a live tool with readOnlyHint === true', async () => {
    // Direction B: the carve-out may not name a tool that is not live read-only.
    const tools = await fetchLiveTools();
    const liveReadOnly = new Set(
      tools.filter((t) => t.annotations?.readOnlyHint === true).map((t) => t.name)
    );
    for (const name of READ_ONLY_MCP_TOOL_NAMES) {
      expect(liveReadOnly.has(name)).toBe(true);
    }
  });

  it('the two sets together equal the live read-only set exactly', async () => {
    // The single equality that catches any drift the directions above might
    // individually pass — same membership, same size, across both sets. It is a
    // union rather than the carve-out alone because a read-only tool may be
    // deliberately guarded; what may never happen is a read-only tool belonging
    // to neither, or either set naming something that is not live.
    const tools = await fetchLiveTools();
    const liveReadOnly = tools
      .filter((t) => t.annotations?.readOnlyHint === true)
      .map((t) => t.name)
      .sort();
    const accounted = [...READ_ONLY_MCP_TOOL_NAMES, ...GUARDED_READ_ONLY_TOOL_NAMES].sort();
    expect(liveReadOnly).toEqual(accounted);
  });

  it("the migrated tools' carve-out is a registry derivation, not a hand list", async () => {
    // The operator + marketplace carve-out is DERIVED from each capability's
    // `readOnlyCarveOut` flag — there is no second place to keep in sync. Assert
    // the derivation equals exactly the live read-only tools among the migrated
    // set (so a flag flip on either side is caught).
    const migratedCapabilities = [
      ...operatorDomain.capabilities,
      ...marketplaceDomain.capabilities,
      ...connectorDomain.capabilities,
      ...mcpDomain.capabilities,
      ...roomsDomain.capabilities,
      ...capabilitiesDomain.capabilities,
      // The core reads: three tokenless by their own declaration since C9b, `get_agent` guarded.
      ...coreAgentToolsDomain.capabilities,
      // The chat-connection tools: none tokenless; `relay_list_adapters` is guarded (C9b).
      ...relaySettingsAgentToolsDomain.capabilities,
      // The trace tools: `relay_get_metrics` tokenless by its own declaration, `relay_get_trace` guarded (C9b).
      ...relayTraceAgentToolsDomain.capabilities,
      // The agent directory tools: none tokenless; the four reads need the local token (C9b).
      ...meshAgentToolsDomain.capabilities,
      // The account tools and create_agent: none tokenless; accounts_usage is guarded (C9b).
      ...runtimesAccountToolsDomain.capabilities,
      ...agentsCreateAgentToolsDomain.capabilities,
      // The mini app builder tools: `get_extension_api` tokenless by its own declaration (C9b).
      ...extensionBuilderToolsDomain.capabilities,
      // The relay messaging and chat route tools: none tokenless; the two lists need the local token (C9b).
      ...relayMessageAgentToolsDomain.capabilities,
    ];
    const derived = readOnlyCarveOutToolNames(migratedCapabilities);
    const migratedToolNames = new Set(
      migratedCapabilities
        .map((c) => c.surfaces.mcp?.toolName)
        .filter((n): n is string => n !== undefined)
    );

    const tools = await fetchLiveTools();
    const liveMigratedReadOnly = tools
      .filter(
        (t) =>
          t.annotations?.readOnlyHint === true &&
          migratedToolNames.has(t.name) &&
          // A read-only tool a domain deliberately kept out of the carve-out is
          // not a derivation failure — it is the derivation working. The set of
          // such tools is itself pinned, two tests above.
          !GUARDED_READ_ONLY_TOOL_NAMES.has(t.name)
      )
      .map((t) => t.name)
      .sort();

    expect([...derived].sort()).toEqual(liveMigratedReadOnly);
    // And every derived name is admitted to the exported carve-out constant.
    for (const name of derived) {
      expect(READ_ONLY_MCP_TOOL_NAMES.has(name)).toBe(true);
    }
  });
});

describe('tokenless reads come from the registry boot hands in (C9b)', () => {
  afterAll(() => bindReadOnlyMcpToolRegistry(undefined));

  it('are none before boot binds a registry, and that registry’s marks after', () => {
    bindReadOnlyMcpToolRegistry(undefined);
    expect(readOnlyMcpToolNames().size).toBe(0);
    bindReadOnlyMcpToolRegistry(liveRegistry);
    expect([...readOnlyMcpToolNames()].sort()).toEqual([...READ_ONLY_MCP_TOOL_NAMES].sort());
  });

  /** A tokenless `tools/call` to the live `/mcp` server. */
  const tokenless = (name: string) =>
    request(requestTarget.server)
      .post('/mcp')
      .set('Content-Type', 'application/json')
      .set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', method: 'tools/call', id: 2, params: { name, arguments: {} } });

  it('turns a tokenless read away until boot binds the registry', async () => {
    bindReadOnlyMcpToolRegistry(undefined);
    expect((await tokenless('ping')).status).toBe(401);
    bindReadOnlyMcpToolRegistry(liveRegistry);
    expect((await tokenless('ping')).status).toBe(200);
  });

  it('asks for the local token before get_agent, which reads like agent.current (C9b)', async () => {
    bindReadOnlyMcpToolRegistry(liveRegistry);
    expect(GUARDED_READ_ONLY_TOOL_NAMES.has('get_agent')).toBe(true);
    expect((await tokenless('get_agent')).status).toBe(401);
  });

  it('asks for the local token before relay_list_adapters (C9b)', async () => {
    bindReadOnlyMcpToolRegistry(liveRegistry);
    expect(GUARDED_READ_ONLY_TOOL_NAMES.has('relay_list_adapters')).toBe(true);
    expect((await tokenless('relay_list_adapters')).status).toBe(401);
  });

  it('asks for the local token before relay_get_trace, and not before relay_get_metrics (C9b)', async () => {
    bindReadOnlyMcpToolRegistry(liveRegistry);
    expect(GUARDED_READ_ONLY_TOOL_NAMES.has('relay_get_trace')).toBe(true);
    expect((await tokenless('relay_get_trace')).status).toBe(401);
    expect((await tokenless('relay_get_metrics')).status).toBe(200);
  });

  it.each(['list_extensions', 'get_extension_errors'])(
    'asks for the local token before %s, and not before get_extension_api (C9b)',
    async (name) => {
      bindReadOnlyMcpToolRegistry(liveRegistry);
      expect(GUARDED_READ_ONLY_TOOL_NAMES.has(name)).toBe(true);
      expect((await tokenless(name)).status).toBe(401);
      expect((await tokenless('get_extension_api')).status).toBe(200);
    }
  );

  it.each(['mesh_list', 'mesh_inspect', 'mesh_query_topology', 'mesh_status'])(
    'asks for the local token before %s (C9b)',
    async (name) => {
      bindReadOnlyMcpToolRegistry(liveRegistry);
      expect(GUARDED_READ_ONLY_TOOL_NAMES.has(name)).toBe(true);
      expect((await tokenless(name)).status).toBe(401);
    }
  );

  it.each(['relay_list_endpoints', 'binding_list'])(
    'asks for the local token before %s (C9b)',
    async (name) => {
      bindReadOnlyMcpToolRegistry(liveRegistry);
      expect(GUARDED_READ_ONLY_TOOL_NAMES.has(name)).toBe(true);
      expect((await tokenless(name)).status).toBe(401);
    }
  );

  it('imports no domain and not the composition root', () => {
    const source = fs.readFileSync(new URL('../tool-security.ts', import.meta.url), 'utf8');
    const specifiers = [...source.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
    expect(specifiers).toEqual(['../capabilities/index.js']);
  });
});

// ── Response parsing (JSON or SSE) ───────────────────────────────────────────

interface JsonRpcMessage {
  jsonrpc: string;
  id?: number;
  result?: { tools?: ToolListEntry[]; [key: string]: unknown };
  error?: { code: number; message: string };
}

function parseResponse(res: Response): JsonRpcMessage {
  const contentType = (res.headers['content-type'] as string) ?? '';
  if (contentType.includes('application/json')) {
    return res.body as JsonRpcMessage;
  }
  if (contentType.includes('text/event-stream')) {
    const messages = parseSseMessages(res.text);
    return messages[0];
  }
  return res.body as JsonRpcMessage;
}

function parseSseMessages(text: string): JsonRpcMessage[] {
  const messages: JsonRpcMessage[] = [];
  for (const line of text.split('\n')) {
    if (line.startsWith('data: ')) {
      try {
        messages.push(JSON.parse(line.slice(6)) as JsonRpcMessage);
      } catch {
        // Skip non-JSON data lines (e.g. SSE comments).
      }
    }
  }
  return messages;
}

/** Session-window tools stay private; exact document mutations use verified external authority. */
describe('the ui domain exposes only document mutations on external /mcp', () => {
  const external = new Map([
    ['ui.send_canvas_event', 'canvas_send'],
    ['ui.patch_canvas_state', 'canvas_patch_state'],
  ]);
  it('exposes exactly the two document tools and no session-window tool', async () => {
    const live = new Set((await fetchLiveTools()).map((tool) => tool.name));
    const exposed: string[] = [];
    for (const capability of [...uiDomain.capabilities, ...docChannelDomain.capabilities]) {
      const name = capability.surfaces.mcp!.toolName;
      expect(live.has(name), capability.id).toBe(external.has(capability.id));
      if (live.has(name)) exposed.push(name);
    }
    expect(exposed.sort()).toEqual([...external.values()].sort());
  });
  it('declares external access only for the exact document mutation whitelist', () => {
    for (const capability of [...uiDomain.capabilities, ...docChannelDomain.capabilities]) {
      expect(capability.surfaces.mcp?.servers, capability.id).toEqual(
        external.has(capability.id) ? ['in-session', 'external'] : ['in-session']
      );
      if (external.has(capability.id)) {
        expect(capability.surfaces.mcp?.toolName).toBe(external.get(capability.id));
      }
    }
  });
});
