/** @vitest-environment node */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  DeliveryMetricsSchema,
  RELAY_MESSAGE_TOOL_NAMES,
  RELAY_TRACE_TOOL_NAMES,
} from '@dorkos/shared/relay-schemas';
import { capabilitiesDomain } from '../../../core/self-description/capabilities-domain.js';
import {
  listCapabilitiesInputSchema,
  listCapabilitiesResultSchema,
} from '../../../core/self-description/catalog-projection.js';
import { loopbackHiddenToolNames } from '../../../../startup/agent-tool-reach/loopback-hidden-tools.js';
import {
  BINDING_TOOL_NAMES,
  dorkosToolNameFor,
  MESH_AGENT_TOOL_NAMES,
  RELAY_SETTINGS_TOOL_NAMES,
  TASKS_AGENT_TOOL_NAMES,
} from '../../../core/tool-names/tool-names.js';
import { testHome } from '../../../core/agent-identity/__tests__/agent-home-fixture.js';
import { buildCodexAgentContext } from '../../codex/agent-context.js';
import { AccountsAccessContext } from '../../shared/accounts-access-context.js';
import { OPENCODE_OWN_PLAN } from '../../opencode/credits-sidecar.js';
import { OpenCodeContextWindows } from '../../opencode/providers/context-windows.js';
import { dispatchOpenCodePrompt } from '../../opencode/tool-turn/prompt.js';
import { createDorkOsToolServer } from '../../claude-code/mcp-tools/index.js';
import { TranscriptReader } from '../../claude-code/sessions/transcript-reader.js';
import { resolveCodexLaunchTools } from '../../codex/mcp-server-config.js';
import { buildLoadOverrides } from '../../codex/policy/load-overrides.js';
import { assembleDoeHost } from '../../doe/tools.js';
import { scriptedSidecar } from '../../opencode/__tests__/tool-turn/sidecar.js';
import { OpenCodeMcpManager } from '../../opencode/mcp/mcp-manager.js';
import {
  nativeToolsWitness,
  WITNESS_DELIVERY,
  type NativeToolsWitness,
} from './native-tools-witness.fixture.js';
import {
  expectConnectionSettings,
  expectEndedSettings,
  expectMarkedSettings,
  type SettingsCall,
  expectEndpoints,
  expectNote,
  expectedNoteDelivery,
  toolAnswer,
} from './relay-tool-answers.fixture.js';
import { WITNESS_RELAY_MESSAGE } from './relay-messaging-witness.fixture.js';
import { expectRoster } from './agent-directory-witness.fixture.js';

const CLIENT_ID = { name: 'runtime-tools-witness', version: '1' };
const [listEndpoints, notifyUser] = RELAY_MESSAGE_TOOL_NAMES;
const chatConnectionNames = [...RELAY_SETTINGS_TOOL_NAMES, ...BINDING_TOOL_NAMES];
const relayNames = [...RELAY_TRACE_TOOL_NAMES, ...RELAY_MESSAGE_TOOL_NAMES, ...chatConnectionNames];
const sharedNames = [...TASKS_AGENT_TOOL_NAMES, ...MESH_AGENT_TOOL_NAMES];
const promptedNames = [...relayNames, ...sharedNames];
const note = { message: WITNESS_RELAY_MESSAGE.text };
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

/** Check the same catalog definition across the native runtime tool transports. */
function expectCatalogTool(tools: readonly ListedTool[]) {
  const definition = capabilitiesDomain.capabilities.find(({ id }) => id === 'capabilities.list');
  expect(definition).toBeDefined();
  const catalog = tools.find(({ name }) => name === 'list_capabilities');
  expect(catalog?.description).toBe(definition?.description);
  expect(catalog?.inputSchema).toEqual(CATALOG_INPUT_SCHEMA);
}

/** Check the catalog and the groups whose loopback exposure is pending. */
function expectExposure(
  names: string[],
  audience: 'claude' | 'codex' | 'opencode' | 'doe',
  withRelay = true
) {
  expect(new Set(names).size).toBe(names.length);
  expect(names).toContain('list_capabilities');
  for (const name of sharedNames) expect(names).toContain(name);
  if (audience === 'claude') {
    // A positive reference for the loopback boundary, on the same registry.
    expect(names).toContain('session_start');
  } else {
    expect(names.filter((name) => loopbackHiddenToolNames(audience).includes(name))).toEqual([]);
    expect(names.filter((name) => relayNames.some((relay) => relay === name)).sort()).toEqual(
      withRelay ? [...relayNames].sort() : []
    );
  }
}

function expectTrace(result: unknown) {
  const answer = z
    .object({
      isError: z.boolean().optional(),
      content: z.array(z.object({ text: z.string() })),
    })
    .parse(result);
  expect(answer.isError).not.toBe(true);
  expect(JSON.parse(answer.content[0]!.text)).toMatchObject({
    traceId: WITNESS_DELIVERY.traceId,
    spans: [{ messageId: WITNESS_DELIVERY.messageId, subject: 'relay.agent.fixture-only-subject' }],
  });
}

function expectMetrics(result: unknown) {
  const answer = z
    .object({ isError: z.boolean().optional(), structuredContent: DeliveryMetricsSchema.strict() })
    .parse(result);
  expect(answer.isError).not.toBe(true);
  expect(answer.structuredContent.failedCount).toBe(1);
}

function codexPrompt(fixture: NativeToolsWitness) {
  const injection = {
    url: fixture.injection.agentToolsUrl,
    headers: fixture.injection.headers,
    offeredAgentTools: fixture.injection.offeredAgentTools,
  };
  return buildCodexAgentContext('', injection, testHome(fixture.home));
}

interface WitnessEntry {
  url: string;
  headers: Record<string, string>;
  prompt?: string;
}

/** Read the actual Codex JSON-RPC thread-load config and its bound thread key. */
async function codexEntry(fixture: NativeToolsWitness): Promise<WitnessEntry> {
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
  const { config } = await buildLoadOverrides(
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
async function openCodeEntry(fixture: NativeToolsWitness): Promise<WitnessEntry> {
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
    const config = z.object({ config: httpEntrySchema }).parse(added?.[0].body).config;
    const { data: session } = await sidecar.client.session.create();
    await dispatchOpenCodePrompt(
      {
        sessionId: fixture.chatId,
        content: 'Check a fixture delivery.',
        cwd: fixture.home,
        forAgent: undefined,
        settings: { permissionMode: 'default' },
        opts: undefined,
      },
      {
        client: sidecar.sdk,
        ocSessionId: session.id,
        managed: result,
        offeredAgentTools: fixture.injection.offeredAgentTools,
        plan: OPENCODE_OWN_PLAN,
        publishToolTurn: () => {},
      },
      {
        directoryByOcId: new Map([[session.id, fixture.home]]),
        contextWindows: new OpenCodeContextWindows(),
        accountsAccess: new AccountsAccessContext(),
        getMeshCore: () => fixture.mesh,
        getConnectorRuntimeTools: () => undefined,
      }
    );
    const sent: unknown[] | undefined = sidecar.client.session.promptAsync.mock.calls.at(-1);
    const prompt = z.object({ body: z.object({ system: z.string() }) }).parse(sent?.[0])
      .body.system;
    return { ...config, prompt };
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
      const { tools } = await client.listTools();
      expectExposure(
        tools.map(({ name }) => name),
        'claude'
      );
      expectCatalogTool(tools);
      expectCatalog(await client.callTool({ name: 'list_capabilities', arguments: CATALOG_INPUT }));
      expectRoster(toolAnswer(await client.callTool({ name: 'mesh_list', arguments: {} })).payload);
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
      const http = vi.spyOn(globalThis, 'fetch');
      const entry = await (async () => {
        try {
          const built = await entryOf(fixture);
          const prompt = runtime === 'codex' ? await codexPrompt(fixture) : built.prompt;
          expect(http).not.toHaveBeenCalled();
          return { ...built, prompt };
        } finally {
          http.mockRestore();
        }
      })();
      const { url, headers, prompt } = entry;
      for (const name of promptedNames) expect(prompt).toContain(dorkosToolNameFor(runtime, name));
      if (runtime === 'codex') expect(fixture.threadListed()).toBe(false);
      await client.connect(
        new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } })
      );
      const { tools } = await client.listTools();
      expectExposure(
        tools.map(({ name }) => name),
        runtime
      );
      expectCatalogTool(tools);
      expectCatalog(await client.callTool({ name: 'list_capabilities', arguments: CATALOG_INPUT }));
      const settings: SettingsCall = (name, args) => client.callTool({ name, arguments: args });
      expectRoster(toolAnswer(await client.callTool({ name: 'mesh_list', arguments: {} })).payload);
      expect(
        toolAnswer(await client.callTool({ name: 'tasks_list', arguments: {} })).payload
      ).toMatchObject({ count: 0 });
      await expectConnectionSettings(fixture, settings);
      const readTrace = async () =>
        expectTrace(
          await client.callTool({
            name: 'relay_get_trace',
            arguments: { messageId: WITNESS_DELIVERY.messageId },
          })
        );
      if (runtime === 'codex') await expectMarkedSettings(fixture, settings, readTrace);
      else await readTrace();
      expectMetrics(await client.callTool({ name: 'relay_get_metrics', arguments: {} }));
      expectEndpoints(await client.callTool({ name: listEndpoints, arguments: {} }));
      expectNote(await client.callTool({ name: notifyUser, arguments: note }), fixture);
      expect((await client.callTool({ name: 'session_start', arguments: {} })).isError).toBe(true);
      // Same client and binding, now without a live run to authorize the call.
      fixture.endRun();
      await expectEndedSettings(fixture, settings);
      expect(
        (await client.callTool({ name: 'list_capabilities', arguments: CATALOG_INPUT })).isError
      ).toBe(true);
      expect((await client.callTool({ name: 'relay_get_metrics', arguments: {} })).isError).toBe(
        true
      );
      expect((await client.callTool({ name: notifyUser, arguments: note })).isError).toBe(true);
      expect(fixture.deliveries).toEqual([expectedNoteDelivery]);
    } finally {
      try {
        await client.close();
      } finally {
        await fixture.dispose();
      }
    }
  });

  it.each([
    { state: 'off', schedules: true },
    { state: 'trace-blocked', schedules: false },
  ] as const)(
    'matches the tool list with Relay $state and Schedules enabled=$schedules',
    async ({ state, schedules }) => {
      const fixture = await nativeToolsWitness('codex', state, { schedules });
      const client = new Client(CLIENT_ID);
      try {
        const prompt = await codexPrompt(fixture);
        const { url, headers } = await codexEntry(fixture);
        await client.connect(
          new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } })
        );
        const { tools } = await client.listTools();
        if (state === 'off')
          expectExposure(
            tools.map(({ name }) => name),
            'codex',
            false
          );
        expect(tools.some(({ name }) => name === 'relay_get_trace')).toBe(false);
        expect(prompt).not.toContain('mcp__dorkos__relay_get_trace');
        for (const name of TASKS_AGENT_TOOL_NAMES) {
          expect(tools.some((tool) => tool.name === name)).toBe(schedules);
          expect(prompt.includes(dorkosToolNameFor('codex', name))).toBe(schedules);
        }
        if (!schedules)
          expect((await client.callTool({ name: 'tasks_list', arguments: {} })).isError).toBe(true);
        if (state === 'off') {
          for (const name of RELAY_MESSAGE_TOOL_NAMES)
            expect(prompt).not.toContain(dorkosToolNameFor('codex', name));
        }
        expect(tools.some(({ name }) => name === 'relay_get_metrics')).toBe(
          state === 'trace-blocked'
        );
        expect(prompt.includes('mcp__dorkos__relay_get_metrics')).toBe(state === 'trace-blocked');
        expect(
          (
            await client.callTool({
              name: 'relay_get_trace',
              arguments: { messageId: WITNESS_DELIVERY.messageId },
            })
          ).isError
        ).toBe(true);
      } finally {
        try {
          await client.close();
        } finally {
          await fixture.dispose();
        }
      }
    }
  );

  it.each(['chat-off', 'actions-blocked', 'initiation-refused'] as const)(
    'keeps the chat connection and notification decisions when %s',
    async (state) => {
      const fixture = await nativeToolsWitness('codex', state);
      const client = new Client(CLIENT_ID);
      try {
        const prompt = await codexPrompt(fixture);
        const { url, headers } = await codexEntry(fixture);
        await client.connect(
          new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } })
        );
        const { tools } = await client.listTools();
        expect(tools.map(({ name }) => name)).toContain(listEndpoints);
        expect(prompt).toContain(dorkosToolNameFor('codex', listEndpoints));
        const names = new Set(tools.map(({ name }) => name));
        expect(names.has('tasks_delete')).toBe(state !== 'actions-blocked');
        expect(prompt.includes('mcp__dorkos__tasks_delete')).toBe(state !== 'actions-blocked');
        expect(prompt).toContain('mcp__dorkos__tasks_list');
        expect(names.has('mesh_list')).toBe(state !== 'actions-blocked');
        expect(prompt.includes('mesh_list')).toBe(state !== 'actions-blocked');
        expect(prompt).toContain('mcp__dorkos__mesh_inspect');
        const [, , disable] = RELAY_SETTINGS_TOOL_NAMES;
        const [, createRoute] = BINDING_TOOL_NAMES;
        const blocked = new Set<string>([disable, createRoute]);
        for (const name of chatConnectionNames) {
          const listed =
            state !== 'chat-off' && !(state === 'actions-blocked' && blocked.has(name));
          expect(names.has(name)).toBe(listed);
          expect(prompt.includes(dorkosToolNameFor('codex', name))).toBe(listed);
        }
        if (state === 'actions-blocked' || state === 'chat-off') {
          const refused = await client.callTool({
            name: disable,
            arguments: { id: WITNESS_RELAY_MESSAGE.adapterId },
          });
          expect(refused.isError).toBe(true);
          expect(fixture.connectionChanges).toEqual([]);
        }
        const notificationListed = state === 'initiation-refused';
        expect(tools.some(({ name }) => name === notifyUser)).toBe(notificationListed);
        expect(prompt.includes(dorkosToolNameFor('codex', notifyUser))).toBe(notificationListed);
        const result = await client.callTool({ name: notifyUser, arguments: note });
        expect(result.isError).toBe(true);
        if (notificationListed)
          expect(toolAnswer(result).payload).toMatchObject({ code: 'INITIATE_NOT_ALLOWED' });
        expect(fixture.deliveries).toEqual([]);
      } finally {
        try {
          await client.close();
        } finally {
          await fixture.dispose();
        }
      }
    }
  );

  it('Doe discovers and executes the real host tool over the listener', async () => {
    const fixture = await nativeToolsWitness('doe');
    try {
      const assembly = await assembleDoeHost({
        cwd: fixture.home,
        sessionId: fixture.chatId,
        agentPath: testHome(fixture.home),
        mesh: fixture.mesh,
        connectorInjection: fixture.injection,
        signal: fixture.signal,
      });
      try {
        expect(assembly.roomToolsPosture).toBe(true);
        expectExposure([...assembly.trustedHostToolNames], 'doe');
        const prompt = await assembly.resources.load();
        for (const name of promptedNames) expect(prompt).toContain(dorkosToolNameFor('doe', name));
        const catalog = assembly.registry
          .search('list_capabilities')
          .find((tool) => tool.name === 'list_capabilities');
        expect(catalog).toBeDefined();
        expectCatalogTool([
          { name: catalog!.name, description: catalog!.description, inputSchema: catalog!.schema },
        ]);
        const context = {
          sessionId: fixture.chatId,
          workingDirectory: fixture.home,
          signal: fixture.signal,
          scope: 'main' as const,
          emit: () => {},
        };
        expectCatalog(await catalog!.execute(CATALOG_INPUT, context));
        const settings = (name: string, args: Record<string, string>) => {
          const tool = assembly.registry.search(name).find((row) => row.name === name);
          expect(tool).toBeDefined();
          return tool!.execute(args, context);
        };
        expect(toolAnswer(await settings('tasks_list', {})).payload).toMatchObject({ count: 0 });
        expectRoster(toolAnswer(await settings('mesh_list', {})).payload);
        await expectConnectionSettings(fixture, settings);
        const trace = assembly.registry
          .search('relay_get_trace')
          .find((tool) => tool.name === 'relay_get_trace');
        const metrics = assembly.registry
          .search('relay_get_metrics')
          .find((tool) => tool.name === 'relay_get_metrics');
        expectTrace(await trace!.execute({ messageId: WITNESS_DELIVERY.messageId }, context));
        expectMetrics(await metrics!.execute({}, context));
        const endpoints = assembly.registry
          .search(listEndpoints)
          .find(({ name }) => name === listEndpoints);
        const notify = assembly.registry.search(notifyUser).find(({ name }) => name === notifyUser);
        expectEndpoints(await endpoints!.execute({}, context));
        expectNote(await notify!.execute(note, context), fixture);
        fixture.endRun();
        await expectEndedSettings(fixture, settings);
        expect((await catalog!.execute(CATALOG_INPUT, context)).isError).toBe(true);
        expect((await notify!.execute(note, context)).isError).toBe(true);
        expect(fixture.deliveries).toEqual([expectedNoteDelivery]);
      } finally {
        await assembly.dispose();
      }
    } finally {
      await fixture.dispose();
    }
  });
});
