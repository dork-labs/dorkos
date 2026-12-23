/**
 * The loopback listener through the tools port (spec
 * `computer-side-starts-alone` §5.1, C10-4): proof D1 (the same list as the
 * direct projection), Security's S2 rows (each hidden group stays hidden; the
 * run rule answers through the listener) and the answer the agent reads.
 * The identity-absent row is `listener.test.ts`'s "returns the same
 * unauthorized shape when an agent identity cannot be established": the
 * factory answers before the port is reached, unchanged.
 */
import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { TOOLS_PORT_REFUSALS } from '@dorkos/shared/tools-port';
import type { AgentIdentity } from '../../../core/agent-identity/index.js';
import { createServerPrincipal } from '../../../connectors/principal/server-principal.js';
import { registerCapabilitiesAsMcpTools } from '../../../core/external-mcp/capability-mcp-tools.js';
import { composeCapabilityRegistryForDocs } from '../../../core/self-description/dorkos-registry.js';
import { LOOPBACK_HIDDEN_TOOL_NAMES } from '../../../../startup/agent-tool-reach/loopback-hidden-tools.js';
import { agentRuntimeCallerFacts, mcpResultOf } from '../agent-runtime-server.js';
import { agentToolsTestServer } from './agent-tools-test-server.js';

const principal = createServerPrincipal({
  kind: 'runtime',
  owner: { kind: 'local_install', installationId: 'install-a' },
  bindingId: 'binding-a',
  runtime: 'codex',
  canonicalSessionId: 'session-a',
  agentId: '01HZY8X3K7Q4M2N6P9R5T1V0WB',
  agentPath: '/agents/a',
  canonicalCwd: '/work/a',
});

const identity = {
  agentPath: '/agents/a',
  displayName: 'Agent A',
  createdAt: '2026-09-08T00:00:00.000Z',
} as unknown as AgentIdentity;

const hidden = new Set(LOOPBACK_HIDDEN_TOOL_NAMES);

async function connect(server: McpServer) {
  const client = new Client({ name: 'agent-runtime-port-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  return client;
}

describe('the list through the port is the list the direct projection made (D1)', () => {
  it('has the same names, descriptions, schemas and hints, in the same order', async () => {
    const registry = composeCapabilityRegistryForDocs();
    const direct = new McpServer({ name: 'dorkos', version: 'test' });
    registerCapabilitiesAsMcpTools(
      direct,
      registry,
      'in-session',
      {
        ...agentRuntimeCallerFacts(principal, identity),
        cwd: '/agents/a',
        serverPrincipal: principal,
      },
      hidden
    );
    const before = await (await connect(direct)).listTools();
    const after = await (
      await connect(await agentToolsTestServer(registry, principal, identity, hidden))
    ).listTools();
    expect(after.tools.length).toBeGreaterThan(0);
    expect(after.tools).toEqual(before.tools);
  });
});

describe('every hidden group stays hidden, and calling one by name finds nothing (S2, M3)', () => {
  const registry = composeCapabilityRegistryForDocs();
  const listed = new Set(
    registry.capabilities.flatMap((capability) =>
      capability.surfaces.mcp?.servers?.includes('in-session')
        ? [capability.surfaces.mcp.toolName]
        : []
    )
  );
  // One tool of each group the loopback listener does not show yet.
  const groups = [...hidden].filter((name) => listed.has(name));

  it.each(groups)('%s', async (name) => {
    const client = await connect(await agentToolsTestServer(registry, principal, identity, hidden));
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).not.toContain(name);
    const answer = await client.callTool({ name, arguments: {} });
    expect(answer.isError).toBe(true);
  });
});

describe('the run rule answers through the listener', () => {
  it('refuses a call whose binding has no run, with the port’s one sentence', async () => {
    const registry = composeCapabilityRegistryForDocs();
    const server = await agentToolsTestServer(registry, principal, identity, hidden, {
      runOfBinding: () => undefined,
      liveRunOf: () => undefined,
      agentPaused: () => false,
    });
    const client = await connect(server);
    const [first] = (await client.listTools()).tools;
    const answer = await client.callTool({ name: first!.name, arguments: {} });
    expect(answer).toEqual({
      content: [{ type: 'text', text: TOOLS_PORT_REFUSALS.not_your_run }],
      isError: true,
    });
  });
});

describe('the answer the agent reads', () => {
  it('is the output text, pictures first, with structured content when the tool lists its output', () => {
    expect(mcpResultOf({ ok: true, output: { n: 1 } }, true)).toEqual({
      content: [{ type: 'text', text: '{\n  "n": 1\n}' }],
      structuredContent: { n: 1 },
    });
    expect(
      mcpResultOf(
        {
          ok: true,
          output: 'a picture',
          images: [{ mimeType: 'image/png', data: 'iVBORw0KGgo=' }],
        },
        false
      )
    ).toEqual({
      content: [
        { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' },
        { type: 'text', text: 'a picture' },
      ],
    });
  });

  it('hands a failed answer on as its text, unparsed', () => {
    const message = '{\n  "code": "GIT_STATUS_FAILED",\n  "error": "Git could not run."\n}';
    expect(mcpResultOf({ ok: false, code: 'GIT_STATUS_FAILED', message }, false)).toEqual({
      content: [{ type: 'text', text: message }],
      isError: true,
    });
  });
});
