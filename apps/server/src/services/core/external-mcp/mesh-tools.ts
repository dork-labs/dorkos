/**
 * Puts the `mesh_*` tools on the external `/mcp` server.
 *
 * The names, descriptions, and input schemas are NOT written here: they come from
 * `meshToolDefinitions`, the same definitions the in-session server uses, via
 * {@link registerFromDefinitions}. Only the external-only additions live here —
 * see that module for why (DOR-499).
 *
 * @module services/core/external-mcp/mesh-tools
 */
import { z } from 'zod';
import { nextCursorOutput } from '@dorkos/shared/paging';
import {
  MeshStatusSchema,
  MeshInspectSchema,
  TopologyViewSchema,
  AgentManifestSchema,
} from '@dorkos/shared/mesh-schemas';
import type { ToolRegistrar } from '../mcp-tool-gate.js';
import type { PageCaller } from '../../../lib/paging/caller-reader-key.js';
import type { AgentToolDeps } from '../agent-tool-kit/agent-tool-kit.js';
import { meshToolDefinitions } from '../../runtimes/claude-code/mcp-tools/mesh/mesh-tool-definitions.js';
import { ToolAnnotationPresets } from '../mcp-tool-metadata.js';
import { registerFromDefinitions, type ExternalToolConfigs } from './register-from-definitions.js';

const A = ToolAnnotationPresets;

/**
 * What `mesh_list` and `mesh_inspect` add to every agent's manifest: its
 * `dork:agent:` reference, the target of a `[Name](/r/<ref>)` link (DOR-5046).
 */
const ListedAgentSchema = AgentManifestSchema.partial({ mcpServers: true, workspace: true }).extend(
  {
    ref: z
      .string()
      .nullable()
      .describe('The agent reference, e.g. dork:agent:{agentId}. Link it as [Name](/r/{ref}).'),
  }
);

/**
 * `outputSchema` for `mesh_list`.
 *
 * The listed agent plus the one field only the listing adds: `relaySubject`, the
 * agent's canonical endpoint address (DOR-1337). Optional because the handler
 * omits it rather than guessing when an id resolves to nothing.
 */
const meshListOutputSchema = {
  agents: z.array(
    ListedAgentSchema.extend({
      relaySubject: z
        .string()
        .optional()
        .describe('Canonical relay endpoint, e.g. relay.agent.{namespace}.{agentId}'),
    })
  ),
  nextCursor: nextCursorOutput,
};

/** `outputSchema` for `mesh_inspect`: the inspection, its agent with its reference. */
const meshInspectOutputSchema = MeshInspectSchema.extend({ agent: ListedAgentSchema });

/** The external-only additions for each `mesh_*` tool. */
const MESH_EXTERNAL_CONFIGS: ExternalToolConfigs = {
  // Auto-imports any `.dork/agent.json` found during the walk, upserting the
  // registry as a scan side effect — not a pure read.
  mesh_discover: { annotations: A.mutateUpdateLocal },
  // Creates an agent for a directory that has none — but a directory that
  // already holds a `.dork/agent.json` is adopted, so the SECOND call on any
  // path (including one the first call wrote) converges on the same agent
  // rather than minting another ULID over it (DOR-1019). Idempotent, which is
  // why this is the update preset and not the create one.
  mesh_register: { annotations: A.mutateUpdateLocal },
  mesh_list: { annotations: A.readOnlyLocal, outputSchema: meshListOutputSchema },
  mesh_deny: { annotations: A.mutateUpdateLocal },
  mesh_unregister: { annotations: A.mutateDeleteLocal },
  mesh_status: { annotations: A.readOnlyLocal, outputSchema: MeshStatusSchema },
  mesh_inspect: { annotations: A.readOnlyLocal, outputSchema: meshInspectOutputSchema },
  mesh_query_topology: { annotations: A.readOnlyLocal, outputSchema: TopologyViewSchema },
};

/**
 * Register every `mesh_*` tool (8 total) against `registrar`.
 *
 * @param registrar - The gated tool registrar from `mcp-server.ts`, which runs each
 *   tool's permission tier before its handler.
 * @param deps - Shared MCP tool dependencies.
 * @param caller - Who this request is from, for `mesh_list`'s cursor seal (DOR-5480).
 */
export function registerMeshTools(
  registrar: ToolRegistrar,
  deps: AgentToolDeps,
  caller: PageCaller = {}
): void {
  const definitions = meshToolDefinitions(deps, () => caller);
  registerFromDefinitions(registrar, definitions, MESH_EXTERNAL_CONFIGS);
}
