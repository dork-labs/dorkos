/** @vitest-environment node */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { expect, it } from 'vitest';
import { dorkosToolNameFor } from '../../../core/tool-names/tool-names.js';
import { testHome } from '../../../core/agent-identity/__tests__/agent-home-fixture.js';
import { assembleDoeHost } from '../../doe/tools.js';
import { expectRoster, PEER_AGENT_ID } from './agent-directory-witness.fixture.js';
import { openCodeEntry } from './native-tools-entry.fixture.js';
import { nativeToolsWitness } from './native-tools-witness.fixture.js';
import { toolAnswer } from './relay-tool-answers.fixture.js';

// Codex already exercises this stored action in native-tools-witness.test.ts.
// These subjects use the other two production hand-offs, not runtime labels
// around a shared server factory. Every call reaches the real local registry.
it.each([
  ['opencode', 'running'],
  ['opencode', 'actions-blocked'],
  ['doe', 'running'],
  ['doe', 'actions-blocked'],
] as const)('%s keeps the ordinary Mesh read decision when %s', async (runtime, state) => {
  const fixture = await nativeToolsWitness(runtime, state);
  const client = new Client({ name: 'mesh-permission-parity', version: '1' });
  let assembly: Awaited<ReturnType<typeof assembleDoeHost>> | undefined;
  try {
    const run = fixture.readRun();
    expect(run).toMatchObject({ status: 'running', runtime, ending: null });
    const blocked = state === 'actions-blocked';
    let names: readonly string[];
    let prompt: string;
    let call: (name: string, args: Record<string, string>) => Promise<unknown>;
    if (runtime === 'opencode') {
      const entry = await openCodeEntry(fixture);
      await client.connect(
        new StreamableHTTPClientTransport(new URL(entry.url), {
          requestInit: { headers: entry.headers },
        })
      );
      names = (await client.listTools()).tools.map(({ name }) => name);
      prompt = entry.prompt;
      call = (name, args) => client.callTool({ name, arguments: args });
    } else {
      assembly = await assembleDoeHost({
        cwd: fixture.home,
        sessionId: fixture.chatId,
        agentPath: testHome(fixture.home),
        mesh: fixture.mesh,
        connectorInjection: fixture.injection,
        signal: fixture.signal,
      });
      names = [...assembly.trustedHostToolNames];
      prompt = await assembly.resources.load();
      const host = assembly;
      call = async (name, args) => {
        const tool = host.registry.search(name).find((row) => row.name === name);
        expect(tool).toBeDefined();
        return tool!.execute(args, {
          sessionId: fixture.chatId,
          workingDirectory: fixture.home,
          signal: fixture.signal,
          scope: 'main',
          emit: () => {},
        });
      };
      // Doe must not discover a blocked host tool. An explicit ordinary MCP
      // call on the same live binding must also refuse, rather than just hiding it.
      const url = fixture.injection.agentToolsUrl;
      if (!url) throw new Error('Missing witness tool listener');
      await client.connect(
        new StreamableHTTPClientTransport(new URL(url), {
          requestInit: { headers: fixture.injection.headers },
        })
      );
    }
    expect(names).toContain('mesh_inspect');
    expect(names.includes('mesh_list')).toBe(!blocked);
    expect(prompt.includes(dorkosToolNameFor(runtime, 'mesh_list'))).toBe(!blocked);
    expect(prompt).toContain(dorkosToolNameFor(runtime, 'mesh_inspect'));
    if (blocked) {
      const refused = await client.callTool({ name: 'mesh_list', arguments: {} });
      expect(refused.isError).toBe(true);
    } else {
      const roster = toolAnswer(await call('mesh_list', {}));
      expect(roster.isError).not.toBe(true);
      expectRoster(roster.payload);
    }
    // A live, permitted sibling names the peer and still applies its privacy
    // rule: the negative above cannot pass because the entire server is dead.
    const inspection = toolAnswer(await call('mesh_inspect', { agentId: PEER_AGENT_ID }));
    expect(inspection.isError).not.toBe(true);
    expect(inspection.payload).toMatchObject({ agent: { id: PEER_AGENT_ID, name: 'ranger' } });
    expect(inspection.payload).toHaveProperty('agent');
    expect((inspection.payload as { agent: unknown }).agent).not.toHaveProperty('persona');
    expect(fixture.readRun()).toEqual(run);
    fixture.endRun();
    expect(fixture.readRun()).toMatchObject({
      id: run!.id,
      status: 'ended',
      ending: 'completed',
      endedAt: expect.any(String),
    });
    expect(fixture.deliveries).toEqual([]);
    expect(fixture.connectionChanges).toEqual([]);
  } finally {
    try {
      await assembly?.dispose();
    } finally {
      try {
        await client.close();
      } finally {
        await fixture.dispose();
      }
    }
  }
});
