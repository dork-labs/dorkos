/** Real SDK registration and MCP transport for capability adapter tests. */
import { afterEach } from 'vitest';
import { createSdkMcpServer } from '@anthropic-ai/claude-agent-sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServerId } from '@dorkos/shared/capabilities';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { CapabilityRegistry } from '../../../../core/capabilities/index.js';
import {
  inSessionCapabilityTools,
  type InSessionCallFacts,
  type InSessionCapabilityHold,
} from '../../../../../startup/agent-tool-reach/in-session-tools.js';
import { registerInSessionTools } from '../index.js';

const clients = new Set<Client>();
afterEach(async () => {
  await Promise.all([...clients].map((client) => client.close()));
  clients.clear();
});

/**
 * Connect a real client to the in-session server's registration of a registry's
 * tools, the way a launch registers them. Returned tools come from tools/list;
 * invoking their handler crosses tools/call validation.
 *
 * @param registry - The composed capability registry.
 * @param transport - Which server's tool list to project (the in-session one by default).
 * @param facts - The caller facts each call carries.
 * @param hold - The in-session hold.
 * @param alwaysLoaded - The eager-loading set.
 * @param hidden - Tools left out of the list.
 */
export async function createCapabilityMcpClient(
  registry: CapabilityRegistry,
  transport?: McpServerId,
  facts?: InSessionCallFacts,
  hold?: InSessionCapabilityHold,
  alwaysLoaded?: ReadonlySet<string>,
  hidden?: ReadonlySet<string>
) {
  const server = createSdkMcpServer({ name: 'capability-test', version: '1.0.0', tools: [] });
  registerInSessionTools(
    server.instance,
    inSessionCapabilityTools(registry, {
      ...(transport ? { transport } : {}),
      ...(facts ? { facts } : {}),
      ...(hold ? { hold } : {}),
      ...(hidden ? { hidden } : {}),
    }),
    alwaysLoaded
  );
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'capability-test', version: '1.0.0' });
  clients.add(client);
  await Promise.all([server.instance.connect(serverTransport), client.connect(clientTransport)]);
  const listed = await client.listTools();
  const tools = listed.tools.map((entry) => ({
    ...entry,
    handler: async (input: unknown, extra?: { signal?: AbortSignal }): Promise<CallToolResult> =>
      client.callTool(
        { name: entry.name, arguments: input as Record<string, unknown> },
        undefined,
        extra?.signal ? { signal: extra.signal } : undefined
      ) as Promise<CallToolResult>,
  }));
  return { client, tools };
}
