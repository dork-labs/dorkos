/**
 * The MCP servers a Doe turn connected, recorded as that turn's MCP endpoints
 * (`shared/mcp-endpoints/mcp-endpoint-capture.ts`, spec `fewer-asks` §7.2). Doe connects
 * only the servers DorkOS hands it, so each counts as one DorkOS added. Its tool names do not
 * spell their server, so each tool is recorded with the server it calls.
 *
 * @module services/runtimes/doe/mcp-endpoint-capture
 */
import type { McpAppServerConnection } from '@dorkos/shared/agent-runtime';
import type {
  CapturedMcpServer,
  McpCaptureHandle,
} from '../shared/mcp-endpoints/mcp-endpoint-capture.js';

/** What a connected Doe host says about its MCP servers. */
interface DoeMcpHostFacts {
  /** Server name → the config it was connected with. */
  mcpServerConfigs: Readonly<Record<string, McpAppServerConnection>>;
  /** `managed:<server>:<tool>` → the tool's name as the model calls it. */
  mcpNames: ReadonlyMap<string, string>;
}

/**
 * Record a Doe turn's connected MCP servers into its open capture.
 *
 * @param capture - The turn's capture, from when the turn started; nothing is recorded without one.
 * @param host - The connected host.
 */
export function recordDoeMcpEndpoints(
  capture: McpCaptureHandle | undefined,
  host: DoeMcpHostFacts
): void {
  if (!capture) return;
  const servers: CapturedMcpServer[] = Object.entries(host.mcpServerConfigs).map(
    ([name, connection]) => ({
      name,
      origin: 'injected',
      config:
        connection.transport === 'stdio'
          ? {
              transport: 'stdio',
              command: connection.command,
              args: connection.args,
              env: connection.env,
            }
          : { transport: connection.transport, url: connection.url },
    })
  );
  const tools = new Map<string, string>();
  for (const [key, toolName] of host.mcpNames) {
    // A tool whose key two server names could start is left out: it names no server for sure.
    const fits = servers.filter((server) => key.startsWith(`managed:${server.name}:`));
    if (fits.length === 1) tools.set(toolName, fits[0]!.name);
  }
  // Doe starts a stdio server in this process's own folder.
  capture.record('doe', servers, process.cwd(), tools);
}
