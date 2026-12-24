/**
 * Global MCP servers Transport method factory (DOR-3213).
 *
 * The app's side of `/api/mcp-servers`. These are plain calls: the window's `fetch` waits on
 * "Confirm it's you" for a held change, so a caller reads the change's own answer. Documented
 * calls go through the generated API client (DOR-5473).
 *
 * @module shared/lib/transport/global-mcp-methods
 */
import type {
  GlobalMcpArgsCheckResult,
  GlobalMcpServerInput,
  GlobalMcpServerList,
  GlobalMcpServerPatch,
  GlobalMcpServerView,
  GlobalMcpStandingAllowList,
  GlobalMcpToolsCheck,
} from '@dorkos/shared/global-mcp-schemas';
import { createTransportApiClient } from './api-client';

/**
 * Create the global MCP server methods bound to a base URL.
 *
 * @param baseUrl - Server base URL (already includes `/api`).
 */
export function createGlobalMcpMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  return {
    async listGlobalMcpServers(): Promise<GlobalMcpServerList> {
      // The document also lists the capability mount's 202 approval answer; the cast keeps today's type.
      return (await api.call('mcp.list_global_servers', {})) as GlobalMcpServerList;
    },

    async checkGlobalMcpArgs(args: readonly string[]): Promise<GlobalMcpArgsCheckResult> {
      const answer = await api.call('mcp.check_global_args', { body: { args: [...args] } });
      // The document also lists the capability mount's 202 approval answer, which
      // the window's `fetch` waits through; the cast keeps today's type.
      return answer as GlobalMcpArgsCheckResult;
    },

    async addGlobalMcpServer(input: GlobalMcpServerInput): Promise<GlobalMcpServerView> {
      const answer = await api.call('mcp.add_global_server', { body: input });
      return answer as GlobalMcpServerView;
    },

    async patchGlobalMcpServer(
      name: string,
      patch: GlobalMcpServerPatch
    ): Promise<GlobalMcpServerView> {
      const answer = await api.call('mcp.set_global_server_access', {
        path: { name },
        body: patch,
      });
      // The document also lists the capability mount's 202 approval answer; the cast keeps today's type.
      return answer as GlobalMcpServerView;
    },

    async removeGlobalMcpServer(name: string): Promise<void> {
      await api.call('mcp.remove_global_server', { path: { name } });
    },

    async checkGlobalMcpServerTools(name: string): Promise<GlobalMcpToolsCheck> {
      // A bodyless POST: it may start the server, so no cross-site GET can (DOR-4118).
      const answer = await api.call('mcp.check_global_tools', { path: { name } });
      return answer as GlobalMcpToolsCheck;
    },

    async listGlobalMcpStandingAllows(name: string): Promise<GlobalMcpStandingAllowList> {
      const answer = await api.call('mcp.list_global_allows', { path: { name } });
      return answer as GlobalMcpStandingAllowList;
    },

    async undoGlobalMcpStandingAllow(name: string, agentId: string, rule: string): Promise<void> {
      // A DELETE carries no body: the agent and the rule go in the query string.
      await api.call('mcp.undo_global_allow', { path: { name }, query: { agentId, rule } });
    },
  };
}
