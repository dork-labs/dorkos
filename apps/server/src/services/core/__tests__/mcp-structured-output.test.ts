/**
 * Runtime validation for the external MCP server's structured-output tools.
 *
 * The 7 tools that declare an `outputSchema` (`get_agent`, `tasks_list`,
 * `relay_get_metrics`, `mesh_list`, `mesh_status`, `mesh_inspect`,
 * `mesh_query_topology`) are driven through a REAL `McpServer` +
 * `Client` pair over `InMemoryTransport` — the same `tools/call` pipeline an
 * external MCP client exercises. The SDK validates `structuredContent`
 * against the declared `outputSchema` on every non-error result and converts
 * a mismatch into an `isError: true` response, so these tests fail the
 * moment a handler's return shape drifts from its schema. The registration
 * mocks in `mcp-server.test.ts` can't catch that class of bug — they never
 * run the SDK's output validation.
 *
 * Deps are stubbed at the service boundary (`taskStore`, `traceStore`,
 * `meshCore`) with fixtures shaped exactly like the shared Zod schemas;
 * `get_agent` reads a real `.dork/agent.json` written to a temp dir.
 *
 * @module services/core/__tests__/mcp-structured-output
 */
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type {
  AgentManifest,
  MeshStatus,
  MeshInspect,
  TopologyView,
} from '@dorkos/shared/mesh-schemas';
import type { Task } from '@dorkos/shared/schemas';
import type { DeliveryMetrics } from '@dorkos/shared/relay-schemas';
import { createTaskToolReach } from '../../../startup/agent-tool-reach/task-tool-reach.js';
import { createCoreToolReach } from '../../../startup/agent-tool-reach/core-tool-reach.js';
import { createMeshToolReach } from '../../../startup/agent-tool-reach/mesh-tool-reach.js';
import { createExternalMcpServer } from '../mcp-server.js';
import type { AgentToolDeps } from '../agent-tool-kit/agent-tool-kit.js';
import type { AgentIdentity } from '../agent-identity/agent-identity-service.js';
import {
  clearTestHomes,
  registerEveryFolderAsHome,
} from '../agent-identity/__tests__/agent-home-fixture.js';

// Every scratch folder counts as a registered home here, so this suite's
// mocked mesh decides who is an agent, as it did before homes (DOR-2355).
beforeEach(() => registerEveryFolderAsHome());
afterEach(() => clearTestHomes());

const NOW = new Date().toISOString();

/** Fully-materialized agent manifest fixture (all schema defaults applied). */
const MANIFEST: AgentManifest = {
  workspace: { mode: 'home' },
  // A real mesh ULID, so the listing's `ref` is a reference and not null.
  id: '01JX4MP1E0000000000000TEST',
  name: 'structured-output-bot',
  description: 'Fixture agent for structured-output tests',
  runtime: 'claude-code',
  capabilities: ['testing'],
  behavior: { responseMode: 'always' },
  registeredAt: NOW,
  registeredBy: 'test',
  personaEnabled: true,
  isSystem: false,
  mcpServers: [],
};

const MESH_STATUS: MeshStatus = {
  totalAgents: 1,
  activeCount: 1,
  inactiveCount: 0,
  staleCount: 0,
  unreachableCount: 0,
  byRuntime: { 'claude-code': 1 },
  byProject: { 'structured-output-bot': 1 },
};

const MESH_INSPECT: MeshInspect = {
  agent: MANIFEST,
  health: {
    agentId: MANIFEST.id,
    name: MANIFEST.name,
    status: 'active',
    lastSeenAt: NOW,
    lastSeenEvent: 'heartbeat',
    registeredAt: NOW,
    runtime: 'claude-code',
    capabilities: ['testing'],
  },
  relaySubject: null,
};

const TOPOLOGY: TopologyView = {
  callerNamespace: '*',
  namespaces: [],
  accessRules: [],
  openMesh: false,
};

const TASK: Task = {
  id: 'task-1',
  name: 'Nightly verify',
  displayName: null,
  description: null,
  sticky: false,
  prompt: 'Run the verification suite',
  cron: '0 2 * * *',
  timezone: null,
  defaultCron: '0 2 * * *',
  defaultTimezone: null,
  timingOverridden: false,
  packageOwned: null,
  approvalChanges: [],
  agentId: null,
  enabled: true,
  maxRuntime: null,
  permissionMode: 'default',
  runtime: null,
  model: null,
  effort: null,
  account: null,
  status: 'active',
  approvedAt: null,
  approvedBy: null,
  approvedVia: null,
  filePath: '',
  createdAt: NOW,
  updatedAt: NOW,
  reason: null,
  proposedBySessionId: null,
  proposedByAgentPath: null,
  proposedByName: null,
  origin: null,
  reasonSource: null,
  nextRuns: [],
};

const METRICS: DeliveryMetrics = {
  totalMessages: 10,
  deliveredCount: 9,
  failedCount: 1,
  noSubscriberCount: 0,
  deadLetteredCount: 0,
  avgDeliveryLatencyMs: 12.5,
  p50DeliveryLatencyMs: 10,
  p95DeliveryLatencyMs: 40,
  p99DeliveryLatencyMs: 48,
  activeEndpoints: 3,
  budgetRejections: { hopLimit: 0, ttlExpired: 0, cycleDetected: 0, budgetExhausted: 0 },
};

describe('external MCP structured-output tools (real tools/call pipeline)', () => {
  let agentDir: string;
  let client: Client;

  beforeAll(async () => {
    // Real manifest on disk so get_agent exercises its true read path.
    agentDir = await mkdtemp(path.join(tmpdir(), 'mcp-structured-'));
    await mkdir(path.join(agentDir, '.dork'), { recursive: true });
    await writeFile(path.join(agentDir, '.dork', 'agent.json'), JSON.stringify(MANIFEST), 'utf-8');

    const deps: AgentToolDeps = {
      transcriptReader: {
        listSessions: async () => [],
      } as unknown as AgentToolDeps['transcriptReader'],
      defaultCwd: agentDir,
      dorkHome: '/tmp/dorkos-test-home',
      taskStore: {
        getTasks: () => [TASK],
        runHistory: () => () => ({ lastRunAt: null }),
      } as unknown as AgentToolDeps['taskStore'],
      tasksReach: createTaskToolReach(),
      coreReach: createCoreToolReach(),
      meshReach: createMeshToolReach(),
      relayCore: {} as unknown as AgentToolDeps['relayCore'],
      traceStore: {
        getMetrics: () => METRICS,
      } as unknown as AgentToolDeps['traceStore'],
      meshCore: {
        list: () => [MANIFEST],
        getSubject: (agentId: string) => `relay.agent.demo.${agentId}`,
        getProjectPath: () => undefined,
        getStatus: () => MESH_STATUS,
        inspect: () => MESH_INSPECT,
        getTopology: () => TOPOLOGY,
      } as unknown as AgentToolDeps['meshCore'],
    };

    const server = createExternalMcpServer(deps);
    client = new Client({ name: 'structured-output-test', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  });

  afterAll(async () => {
    await client.close();
    await rm(agentDir, { recursive: true, force: true });
  });

  /**
   * Call a tool through the real MCP pipeline and assert the result is a
   * non-error with `structuredContent` present. Because every tool under
   * test declares an `outputSchema`, the SDK has already validated
   * `structuredContent` against it server-side by the time the result
   * reaches us — a schema mismatch surfaces here as `isError: true`.
   */
  async function callStructured(
    name: string,
    args: Record<string, unknown> = {}
  ): Promise<Record<string, unknown>> {
    const result = (await client.callTool({ name, arguments: args })) as CallToolResult;
    expect(
      result.isError,
      `${name} returned an error: ${JSON.stringify(result.content)}`
    ).toBeFalsy();
    expect(result.structuredContent, `${name} returned no structuredContent`).toBeDefined();
    return result.structuredContent as Record<string, unknown>;
  }

  it('get_agent returns schema-valid structuredContent from a real manifest on disk', async () => {
    const structured = await callStructured('get_agent', { cwd: agentDir });
    expect(structured.agent).toMatchObject({ id: MANIFEST.id, name: MANIFEST.name });
  });

  it('tasks_list returns schema-valid structuredContent', async () => {
    const structured = await callStructured('tasks_list');
    expect(structured).toMatchObject({ count: 1 });
    expect(structured.schedules).toEqual([{ ...TASK, lastRunAt: null }]);
  });

  it('relay_get_metrics returns schema-valid structuredContent', async () => {
    const structured = await callStructured('relay_get_metrics');
    expect(structured).toEqual(METRICS);
  });

  it('mesh_list returns schema-valid structuredContent', async () => {
    const structured = await callStructured('mesh_list');
    expect(structured).toMatchObject({ agents: [{ id: MANIFEST.id }], nextCursor: null });
    // The manifest plus the address to send to (DOR-1337). This assertion is
    // what proves the added field passes the tool's declared `outputSchema` —
    // the MCP SDK validates `structuredContent` against it and an unexpected
    // key would fail the call rather than reach here.
    expect(structured.agents).toEqual([
      {
        ...MANIFEST,
        ref: `dork:agent:${MANIFEST.id}`,
        relaySubject: `relay.agent.demo.${MANIFEST.id}`,
      },
    ]);
  });

  it('mesh_status returns schema-valid structuredContent', async () => {
    const structured = await callStructured('mesh_status');
    expect(structured).toEqual(MESH_STATUS);
  });

  it('mesh_inspect returns schema-valid structuredContent', async () => {
    const structured = await callStructured('mesh_inspect', { agentId: MANIFEST.id });
    expect(structured).toEqual({
      ...MESH_INSPECT,
      agent: { ...MESH_INSPECT.agent, ref: `dork:agent:${MANIFEST.id}` },
    });
  });

  it('mesh_query_topology returns schema-valid structuredContent', async () => {
    const structured = await callStructured('mesh_query_topology');
    expect(structured).toEqual(TOPOLOGY);
  });

  it('the SDK output-validation gate is live: a schema-drifted return comes back as isError', async () => {
    // Same real pipeline, but with a handler whose return violates its
    // outputSchema (count as a string). If this ever passes as a non-error,
    // the runtime validation these tests depend on has been silently lost.
    const badDeps: AgentToolDeps = {
      transcriptReader: {
        listSessions: async () => [],
      } as unknown as AgentToolDeps['transcriptReader'],
      defaultCwd: agentDir,
      dorkHome: '/tmp/dorkos-test-home',
      meshCore: {
        list: () => [MANIFEST],
        getStatus: () => ({ ...MESH_STATUS, totalAgents: 'drifted' }),
        inspect: () => MESH_INSPECT,
        getTopology: () => TOPOLOGY,
      } as unknown as AgentToolDeps['meshCore'],
    };
    const badServer = createExternalMcpServer(badDeps);
    const badClient = new Client({ name: 'drift-test', version: '1.0.0' });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await Promise.all([badServer.connect(st), badClient.connect(ct)]);
    try {
      const result = (await badClient.callTool({
        name: 'mesh_status',
        arguments: {},
      })) as CallToolResult;
      expect(result.isError).toBe(true);
    } finally {
      await badClient.close();
    }
  });
});

describe('mesh_list on /mcp seals its cursor to the request’s caller (DOR-5480)', () => {
  // Purpose: the /mcp door must hand each request's caller to mesh_list, or a
  // cursor an agent was given would go on for the person (and the reverse).
  const OLDER = {
    ...MANIFEST,
    id: '01JX4MP1E0000000000000OLDR',
    registeredAt: '2026-11-01T00:00:00.000Z',
  };
  const deps = {
    transcriptReader: {} as AgentToolDeps['transcriptReader'],
    defaultCwd: tmpdir(),
    dorkHome: '/tmp/dorkos-test-home',
    coreReach: createCoreToolReach(),
    meshReach: createMeshToolReach(),
    meshCore: {
      list: () => [MANIFEST, OLDER],
      listWithPaths: () => [],
      getSubject: () => null,
      getProjectPath: () => undefined,
    } as unknown as AgentToolDeps['meshCore'],
  } satisfies AgentToolDeps;

  async function callAs(identity: AgentIdentity | undefined, args: Record<string, unknown>) {
    const server = createExternalMcpServer(deps, undefined, undefined, identity);
    const client = new Client({ name: 'mesh-list-cursor-test', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      return (await client.callTool({ name: 'mesh_list', arguments: args })) as CallToolResult;
    } finally {
      await client.close();
    }
  }

  it('refuses an agent’s cursor to the person', async () => {
    const agent = {
      agentPath: tmpdir(),
      displayName: 'Scout',
      createdAt: NOW,
    } as AgentIdentity;
    const first = await callAs(agent, { limit: 1 });
    expect(first.isError).toBeFalsy();
    const cursor = (first.structuredContent as { nextCursor: string }).nextCursor;
    expect(cursor).toEqual(expect.any(String));

    const asAgent = await callAs(agent, { limit: 1, cursor });
    expect(asAgent.isError).toBeFalsy();
    expect((asAgent.structuredContent as { agents: { id: string }[] }).agents[0]?.id).toBe(
      OLDER.id
    );

    const asPerson = await callAs(undefined, { limit: 1, cursor });
    expect(asPerson.isError).toBe(true);
    const [block] = asPerson.content as { type: 'text'; text: string }[];
    expect(JSON.parse(block!.text)).toMatchObject({ code: 'INVALID_CURSOR' });
  });
});
