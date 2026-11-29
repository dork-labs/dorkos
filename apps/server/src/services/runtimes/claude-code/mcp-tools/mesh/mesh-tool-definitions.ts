/**
 * The `mesh_*` tool definitions, on both MCP servers: each tool's name,
 * description, input schema and handler (`../mesh-tools.ts`).
 *
 * @module services/runtimes/claude-code/mcp-tools/mesh/mesh-tool-definitions
 */
import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { PAGE_LIMIT_DEFAULT, PAGE_LIMIT_MAX, pageCursorInput } from '@dorkos/shared/paging';
import type { PageCaller } from '../../../../../lib/paging/caller-reader-key.js';
import type { AgentToolDeps } from '../../../../core/agent-tool-kit/agent-tool-kit.js';
import {
  createMeshDenyHandler,
  createMeshDiscoverHandler,
  createMeshInspectHandler,
  createMeshListHandler,
  createMeshQueryTopologyHandler,
  createMeshRegisterHandler,
  createMeshStatusHandler,
  createMeshUnregisterHandler,
} from '../mesh-tools.js';

/**
 * The mesh tool definitions: name, description, input schema, and handler.
 *
 * The single source for all of that on BOTH MCP servers. The external `/mcp`
 * server projects these through `registerFromDefinitions` rather than typing them
 * out again, which is what stopped the two surfaces describing `mesh_discover`
 * differently (DOR-499). Unguarded on purpose — see {@link getMeshTools} for the
 * in-session guard and `mcp-server.ts` for why the external server registers
 * every tool regardless of feature flags.
 *
 * @param deps - Shared MCP tool dependencies.
 * @param reader - Who is asking, for `mesh_list`'s cursor seal and every read's filter: fixed when this tool set is
 *   built (once per session in session, once per request on `/mcp`); the person when absent.
 */
export function meshToolDefinitions(deps: AgentToolDeps, reader?: () => PageCaller) {
  return [
    tool(
      'mesh_discover',
      'Scan directories for agent candidates. By default returns only unregistered agents (candidates). Set includeRegistered to also see already-registered agents found during the scan.',
      {
        roots: z.array(z.string()).describe('Root directories to scan for agents'),
        maxDepth: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe('Maximum directory depth (default: 5)'),
        includeRegistered: z
          .boolean()
          .optional()
          .describe(
            'Include already-registered agents in results (default: false — unregistered candidates only)'
          ),
      },
      createMeshDiscoverHandler(deps, reader)
    ),
    tool(
      'mesh_register',
      'Register an agent from a filesystem path, and add it to the registry. A directory that ' +
        'already has a .dork/agent.json is ADOPTED, not overwritten: that file is left untouched ' +
        'and the agent it describes is what gets registered, so the returned agent — not the name ' +
        'you passed — is authoritative, and its id may differ from anything you expected. Only a ' +
        'directory with no manifest gets a new one written, and only that case needs name and ' +
        'runtime.',
      {
        path: z.string().describe('Filesystem path to the agent directory'),
        name: z
          .string()
          .optional()
          .describe(
            'The agent address: immutable, and what its @handle in a room is derived ' +
              'from. Not a label — a name with a SPACE in it is read as one, slugified ' +
              '("DorkOS Cloud" becomes "dorkos-cloud") and kept as the displayName. A name ' +
              'with no whitespace is stored exactly as you send it. Defaults to the ' +
              'directory name.'
          ),
        displayName: z
          .string()
          .optional()
          .describe('Human-readable name shown in the app, e.g. "DorkOS Cloud"'),
        description: z.string().optional().describe('Agent description'),
        runtime: z.string().optional().describe('Runtime: claude-code, cursor, codex, or other'),
        capabilities: z.array(z.string()).optional().describe('Agent capabilities'),
        icon: z
          .string()
          .optional()
          .describe('Exactly one emoji for the agent avatar. Omit to have one picked.'),
        color: z
          .string()
          .optional()
          .describe('Hex colour for the agent avatar, e.g. "#ec4899". Omit to have one picked.'),
      },
      createMeshRegisterHandler(deps, reader)
    ),
    tool(
      'mesh_list',
      'List registered agents with optional filters, newest registered first, a page at a ' +
        'time: pass nextCursor back as cursor until it is null, or you see only the first ' +
        'page. To message an agent, pass its id as "to" to the chat send tool. The ' +
        'relaySubject field is only for message-bus and A2A integrations.',
      {
        runtime: z.string().optional().describe('Filter by runtime'),
        capability: z.string().optional().describe('Filter by capability'),
        callerNamespace: z.string().optional().describe('Filter by namespace visibility'),
        cursor: pageCursorInput,
        limit: z
          .number()
          .int()
          .min(1)
          .max(PAGE_LIMIT_MAX)
          .optional()
          .describe(
            `How many this page holds, 1 to ${PAGE_LIMIT_MAX} (default ${PAGE_LIMIT_DEFAULT}).`
          ),
      },
      createMeshListHandler(deps, reader)
    ),
    tool(
      'mesh_deny',
      'Deny a candidate path from future discovery scans.',
      {
        path: z.string().describe('Path to deny'),
        reason: z.string().optional().describe('Reason for denial'),
      },
      createMeshDenyHandler(deps)
    ),
    tool(
      'mesh_unregister',
      'Unregister an agent by ID, removing it from the registry.',
      {
        agentId: z.string().describe('Agent ID to unregister'),
      },
      createMeshUnregisterHandler(deps)
    ),
    tool(
      'mesh_status',
      'Get aggregate mesh health status — total agents, active/inactive/stale counts, by runtime, by project.',
      {},
      createMeshStatusHandler(deps, reader)
    ),
    tool(
      'mesh_inspect',
      'Inspect a specific agent — manifest and health status. Its id is what the chat send ' +
        'tool takes as "to"; the relay endpoint is only for message-bus and A2A integrations.',
      {
        agentId: z.string().describe('The agent ULID to inspect'),
      },
      createMeshInspectHandler(deps, reader)
    ),
    tool(
      'mesh_query_topology',
      'Query the agent network topology visible to a given namespace. Returns namespaces, agents, and access rules.',
      {
        namespace: z.string().optional().describe('Caller namespace (omit for admin view)'),
      },
      createMeshQueryTopologyHandler(deps, reader)
    ),
  ];
}

/**
 * The mesh tools for the in-session server — only when meshCore is provided.
 *
 * @param deps - Shared MCP tool dependencies.
 * @param reader - Who is asking, for `mesh_list`'s cursor seal and every read's filter: fixed when this tool set is
 *   built (once per session in session, once per request on `/mcp`); the person when absent.
 */
export function getMeshTools(deps: AgentToolDeps, reader?: () => PageCaller) {
  if (!deps.meshCore) return [];
  return meshToolDefinitions(deps, reader);
}
