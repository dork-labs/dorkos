/** @vitest-environment node */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { capabilitiesDomain } from '../../../core/self-description/capabilities-domain.js';
import {
  listCapabilitiesInputSchema,
  listCapabilitiesResultSchema,
} from '../../../core/self-description/catalog-projection.js';
import { LOOPBACK_HIDDEN_TOOL_NAMES } from '../../../../startup/agent-tool-reach/loopback-hidden-tools.js';
import { createDorkOsToolServer } from '../../claude-code/mcp-tools/index.js';
import { TranscriptReader } from '../../claude-code/sessions/transcript-reader.js';
import { resolveCodexLaunchTools } from '../../codex/mcp-server-config.js';
import { buildLoadOverrides } from '../../codex/policy/load-overrides.js';
import { assembleDoeMcp } from '../../doe/mcp.js';
import { scriptedSidecar } from '../../opencode/__tests__/tool-turn/sidecar.js';
import { OpenCodeMcpManager } from '../../opencode/mcp/mcp-manager.js';
import { nativeToolsWitness, type NativeToolsWitness } from './native-tools-witness.fixture.js';

const CLIENT_ID = { name: 'runtime-tools-witness', version: '1' };
const CATALOG_INPUT = { domain: 'capabilities', detail: 'full' };
const CATALOG_INPUT_SCHEMA = z.toJSONSchema(listCapabilitiesInputSchema.strict(), {
  target: 'draft-7',
  io: 'input',
});
const httpEntrySchema = z.object({
  url: z.string(),
  headers: z.record(z.string(), z.string()),
});

/** Reuse the actual catalog result for transport-independent assertions. */
function expectCatalog(result: unknown) {
  const answer = z
    .object({
      isError: z.boolean().optional(),
      content: z.array(z.object({ type: z.string(), text: z.string() })),
    })
    .parse(result);
  expect(answer.isError).not.toBe(true);
  const text = answer.content.find((part) => part.type === 'text')?.text;
  expect(text).toBeDefined();
  const catalog = listCapabilitiesResultSchema.parse(JSON.parse(text!));
  expect(catalog.detail).toBe('full');
  expect(catalog.capabilities.map((capability) => capability.id)).toEqual([
    'capabilities.get',
    'capabilities.list',
  ]);
}

interface ListedTool {
  name: string;
  description?: string;
  inputSchema: unknown;
}

/** Check the common catalog contract and the groups still hidden on loopback. */
function expectExposure(tools: readonly ListedTool[], audience: 'claude' | 'loopback') {
  const names = tools.map(({ name }) => name);
  expect(new Set(names).size).toBe(names.length);
  expect(names).toContain('list_capabilities');
  const definition = capabilitiesDomain.capabilities.find(({ id }) => id === 'capabilities.list');
  expect(definition).toBeDefined();
  const catalog = tools.find(({ name }) => name === 'list_capabilities');
  expect(catalog?.description).toBe(definition?.description);
  expect(catalog?.inputSchema).toEqual(CATALOG_INPUT_SCHEMA);
  if (audience === 'claude') {
    // A positive reference for the loopback boundary, on the same registry.
    expect(names).toContain('session_start');
    expect(names).toContain('tasks_list');
    expect(names).toContain('mesh_list');
  } else {
    expect(LOOPBACK_HIDDEN_TOOL_NAMES.length).toBeGreaterThan(0);
    expect(names.filter((name) => LOOPBACK_HIDDEN_TOOL_NAMES.includes(name))).toEqual([]);
  }
}

/** Read the actual Codex JSON-RPC thread-load config and its bound thread key. */
async function codexEntry(fixture: NativeToolsWitness) {
  const tools = await resolveCodexLaunchTools(
    fixture.home,
    fixture.home,
    false,
    undefined,
    fixture.mesh,
    fixture.injection,
    [],
    'app-server'
  );
  const { config } = buildLoadOverrides(
    {
      sessionId: fixture.chatId,
      cwd: fixture.home,
      settings: { permissionMode: 'default' },
      tools,
    },
    { threadKey: fixture.threadKey, trust: 'trusted', realCwd: fixture.home }
  );
  const servers = z.record(z.string(), z.unknown()).parse(config?.mcp_servers);
  const entry = z
    .object({ url: z.string(), http_headers: z.record(z.string(), z.string()) })
    .parse(servers.dorkos);
  return { url: entry.url, headers: entry.http_headers };
}

/** Read the actual OpenCode MCP registration at the scripted SDK edge. */
async function openCodeEntry(fixture: NativeToolsWitness) {
  const sidecar = scriptedSidecar(fixture.home);
  const manager = new OpenCodeMcpManager({
    peekClient: () => sidecar.sdk,
    getClient: async () => sidecar.sdk,
  });
  manager.setMeshCore(fixture.mesh);
  try {
    const result = await manager.ensureManaged(sidecar.sdk, fixture.home, fixture.injection);
    expect(result.dorkosApplied).toBe(true);
    const added = sidecar.client.mcp.add.mock.calls.find(([call]) => call.body.name === 'dorkos');
    return z.object({ config: httpEntrySchema }).parse(added?.[0].body).config;
  } finally {
    sidecar.end();
  }
}

describe('the available DorkOS tool surface through the four runtime adapters', () => {
  it('Claude Code lists and calls through the in-process SDK MCP server', async () => {
    const fixture = await nativeToolsWitness('claude-code');
    const client = new Client(CLIENT_ID);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createDorkOsToolServer(
      {
        dorkHome: fixture.home,
        defaultCwd: fixture.home,
        transcriptReader: new TranscriptReader(),
        approvals: fixture.approvals,
      },
      fixture.session,
      fixture.chatId,
      undefined,
      fixture.registry
    );
    try {
      await Promise.all([
        server.instance.connect(serverTransport),
        client.connect(clientTransport),
      ]);
      expectExposure((await client.listTools()).tools, 'claude');
      expectCatalog(await client.callTool({ name: 'list_capabilities', arguments: CATALOG_INPUT }));
    } finally {
      await Promise.allSettled([client.close(), server.instance.close()]);
      await fixture.dispose();
    }
  });

  it.each([
    ['codex', codexEntry],
    ['opencode', openCodeEntry],
  ] as const)('%s lists and calls using its generated MCP entry', async (runtime, entryOf) => {
    const fixture = await nativeToolsWitness(runtime);
    const client = new Client(CLIENT_ID);
    try {
      const { url, headers } = await entryOf(fixture);
      await client.connect(
        new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } })
      );
      expectExposure((await client.listTools()).tools, 'loopback');
      expectCatalog(await client.callTool({ name: 'list_capabilities', arguments: CATALOG_INPUT }));
      expect((await client.callTool({ name: 'session_start', arguments: {} })).isError).toBe(true);
      // Same client and binding, now without a live run to authorize the call.
      fixture.endRun();
      expect(
        (await client.callTool({ name: 'list_capabilities', arguments: CATALOG_INPUT })).isError
      ).toBe(true);
    } finally {
      try {
        await client.close();
      } finally {
        await fixture.dispose();
      }
    }
  });

  it('Doe discovers and executes the real host tool over the listener', async () => {
    const fixture = await nativeToolsWitness('doe');
    try {
      const assembly = await assembleDoeMcp({
        agentPath: fixture.home,
        connectorInjection: fixture.injection,
        signal: fixture.signal,
      });
      try {
        expect(assembly.hostConnected).toBe(true);
        expectExposure(
          assembly.tools.map(({ name, description, schema }) => ({
            name,
            description,
            inputSchema: schema,
          })),
          'loopback'
        );
        const catalog = assembly.tools.find((tool) => tool.name === 'list_capabilities');
        expect(catalog).toBeDefined();
        const context = {
          sessionId: fixture.chatId,
          workingDirectory: fixture.home,
          signal: fixture.signal,
          scope: 'main' as const,
          emit: () => {},
        };
        expectCatalog(await catalog!.execute(CATALOG_INPUT, context));
        fixture.endRun();
        expect((await catalog!.execute(CATALOG_INPUT, context)).isError).toBe(true);
      } finally {
        await assembly.dispose();
      }
    } finally {
      await fixture.dispose();
    }
  });
});
