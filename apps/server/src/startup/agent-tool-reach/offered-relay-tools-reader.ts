import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type {
  ConnectorRuntimePrincipalPort,
  ServerPrincipalProof,
} from '../../services/core/connections-lease/index.js';
import { RELAY_PROMPT_TOOL_NAMES } from '../../services/runtimes/shared/tools/relay-tool-guidance.js';
import type { ReadOfferedRelayTools } from '../../services/runtimes/connector-tools.js';

const LIST_DEADLINE_MS = 1_000;
const empty: ReadonlySet<string> = new Set();

/**
 * Read prompt tool names through the listener's current principal
 * resolver and projected MCP server. The linked client never sends HTTP.
 *
 * @param principals - The scoped principal resolver owned by this listener.
 * @param serverFor - The listener's exact agent tool server factory.
 */
export function offeredRelayToolsReader(
  principals: Pick<ConnectorRuntimePrincipalPort, 'resolve'>,
  serverFor: (principal: ServerPrincipalProof) => Promise<McpServer | null>
): ReadOfferedRelayTools {
  return async ({ bindingId, signal, ...turn }) => {
    if (signal.aborted) return empty;
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(LIST_DEADLINE_MS)]);
    let stop!: () => void;
    const cancelled = new Promise<ReadonlySet<string>>((resolve) => {
      stop = () => resolve(empty);
      bounded.addEventListener('abort', stop, { once: true });
    });
    async function read(): Promise<ReadonlySet<string>> {
      const resolved = await principals.resolve(turn);
      if (
        bounded.aborted ||
        resolved.status !== 'resolved' ||
        resolved.principal.claims.kind !== 'runtime' ||
        resolved.principal.claims.bindingId !== bindingId
      )
        return empty;

      const server = await serverFor(resolved.principal);
      if (!server) return empty;
      const client = new Client({ name: 'dorkos-turn-context', version: '1' });
      try {
        if (bounded.aborted) return empty;
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        const options = { signal: bounded };
        await Promise.all([
          server.connect(serverTransport),
          client.connect(clientTransport, options),
        ]);
        const { tools } = await client.listTools(undefined, options);
        const listed = new Set(tools.map(({ name }) => name));
        return new Set(RELAY_PROMPT_TOOL_NAMES.filter((name) => listed.has(name)));
      } finally {
        await Promise.allSettled([client.close(), server.close()]);
      }
    }
    try {
      return await Promise.race([read(), cancelled]);
    } catch {
      return empty;
    } finally {
      bounded.removeEventListener('abort', stop);
    }
  };
}
