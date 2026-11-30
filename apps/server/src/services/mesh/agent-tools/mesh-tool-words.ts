/**
 * The eight `mesh_*` tools' descriptions, inputs and listed results, which the
 * model reads, kept byte for byte as the hand tools had them (spec
 * `computer-side-starts-alone` §5.1, C9b). The capabilities in
 * `./mesh-agent-capabilities.ts` declare them.
 *
 * @module services/mesh/agent-tools/mesh-tool-words
 */
import { z } from 'zod';
import {
  PAGE_LIMIT_DEFAULT,
  PAGE_LIMIT_MAX,
  nextCursorOutput,
  pageCursorInput,
} from '@dorkos/shared/paging';
import {
  AgentManifestSchema,
  MeshInspectSchema,
  MeshStatusSchema,
  TopologyViewSchema,
} from '@dorkos/shared/mesh-schemas';

/** `mesh_discover`'s description. */
export const DISCOVER_DESCRIPTION =
  'Scan directories for agent candidates. By default returns only unregistered agents (candidates). Set includeRegistered to also see already-registered agents found during the scan.';
/** `mesh_register`'s description. */
export const REGISTER_DESCRIPTION =
  'Register an agent from a filesystem path, and add it to the registry. A directory that ' +
  'already has a .dork/agent.json is ADOPTED, not overwritten: that file is left untouched ' +
  'and the agent it describes is what gets registered, so the returned agent — not the name ' +
  'you passed — is authoritative, and its id may differ from anything you expected. Only a ' +
  'directory with no manifest gets a new one written, and only that case needs name and ' +
  'runtime.';
/** `mesh_list`'s description. */
export const LIST_DESCRIPTION =
  'List registered agents with optional filters, newest registered first, a page at a ' +
  'time: pass nextCursor back as cursor until it is null, or you see only the first ' +
  'page. To message an agent, pass its id as "to" to the chat send tool. The ' +
  'relaySubject field is only for message-bus and A2A integrations.';
/** `mesh_deny`'s description. */
export const DENY_DESCRIPTION = 'Deny a candidate path from future discovery scans.';
/** `mesh_unregister`'s description. */
export const UNREGISTER_DESCRIPTION = 'Unregister an agent by ID, removing it from the registry.';
/** `mesh_status`'s description. */
export const STATUS_DESCRIPTION =
  'Get aggregate mesh health status — total agents, active/inactive/stale counts, by runtime, by project.';
/** `mesh_inspect`'s description. */
export const INSPECT_DESCRIPTION =
  'Inspect a specific agent — manifest and health status. Its id is what the chat send ' +
  'tool takes as "to"; the relay endpoint is only for message-bus and A2A integrations.';
/** `mesh_query_topology`'s description. */
export const QUERY_TOPOLOGY_DESCRIPTION =
  'Query the agent network topology visible to a given namespace. Returns namespaces, agents, and access rules.';

/** `mesh_discover`'s input. */
export const DISCOVER_INPUT = {
  roots: z.array(z.string()).describe('Root directories to scan for agents'),
  maxDepth: z.number().int().min(1).optional().describe('Maximum directory depth (default: 5)'),
  includeRegistered: z
    .boolean()
    .optional()
    .describe(
      'Include already-registered agents in results (default: false — unregistered candidates only)'
    ),
};

/** `mesh_register`'s input. */
export const REGISTER_INPUT = {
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
};

/** `mesh_list`'s input. */
export const LIST_INPUT = {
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
    .describe(`How many this page holds, 1 to ${PAGE_LIMIT_MAX} (default ${PAGE_LIMIT_DEFAULT}).`),
};

/** `mesh_deny`'s input. */
export const DENY_INPUT = {
  path: z.string().describe('Path to deny'),
  reason: z.string().optional().describe('Reason for denial'),
};

/** `mesh_unregister`'s input. */
export const UNREGISTER_INPUT = { agentId: z.string().describe('Agent ID to unregister') };

/** `mesh_inspect`'s input. */
export const INSPECT_INPUT = { agentId: z.string().describe('The agent ULID to inspect') };

/** `mesh_query_topology`'s input. */
export const QUERY_TOPOLOGY_INPUT = {
  namespace: z.string().optional().describe('Caller namespace (omit for admin view)'),
};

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
 * `mesh_list`'s listed result: the listed agent plus the one field only the
 * listing adds, `relaySubject`, the agent's canonical endpoint address
 * (DOR-1337). Optional because the handler omits it rather than guessing when
 * an id resolves to nothing.
 */
export const LIST_OUTPUT = z.object({
  agents: z.array(
    ListedAgentSchema.extend({
      relaySubject: z
        .string()
        .optional()
        .describe('Canonical relay endpoint, e.g. relay.agent.{namespace}.{agentId}'),
    })
  ),
  nextCursor: nextCursorOutput,
});

/** `mesh_inspect`'s listed result: the inspection, its agent with its reference. */
export const INSPECT_OUTPUT = MeshInspectSchema.extend({ agent: ListedAgentSchema });

/** `mesh_status`'s listed result. */
export const STATUS_OUTPUT = MeshStatusSchema;

/** `mesh_query_topology`'s listed result. */
export const QUERY_TOPOLOGY_OUTPUT = TopologyViewSchema;
