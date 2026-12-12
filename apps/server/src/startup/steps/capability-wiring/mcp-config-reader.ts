/**
 * The computer side of `mcp.config` (`services/core/runtime-doors/mcp-config-capability.ts`):
 * one folder's MCP servers, as the runtime asked about reports them live, or
 * from the folder's `.mcp.json` for Claude Code.
 *
 * @module startup/steps/capability-wiring/mcp-config-reader
 */
import { validateBoundary } from '../../../lib/boundary.js';
import { runtimeRegistry } from '../../../services/core/runtime-registry.js';
import { boundaryToolError } from '../../../services/core/directory/path-refusal.js';
import type { McpConfigDeps } from '../../../services/core/runtime-doors/mcp-config-capability.js';
import { readMcpJsonServers, summarizeMcpJsonServers } from '../../../services/mesh/mcp-json.js';

/** The MCP config read on this computer's runtime registry. */
export const mcpConfigReader: McpConfigDeps = {
  hasRuntime: (runtime) => runtimeRegistry.has(runtime),
  read: async (path, runtimeName) => {
    const validatedPath = await validateBoundary(path);
    // Resolve the SPECIFIC runtime the caller asked about — never the first
    // runtime that happens to have a cache for this cwd. A Codex session and a
    // Claude session can share a working directory; answering Claude's cached
    // servers for a Codex request mislabels the Agent Profile.
    const runtime = runtimeName ? runtimeRegistry.get(runtimeName) : runtimeRegistry.getDefault();
    const liveStatus = runtime.getMcpStatus?.(validatedPath);
    if (liveStatus) return { servers: liveStatus };
    // The `.mcp.json` fallback is a Claude Code artifact: its format is
    // Claude-specific. Any other runtime with no live status honestly reports none.
    if (runtime.type !== 'claude-code') return { servers: [] };
    return { servers: summarizeMcpJsonServers(await readMcpJsonServers(validatedPath)) };
  },
  pathRefusal: boundaryToolError,
};
