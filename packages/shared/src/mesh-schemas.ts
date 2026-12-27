/**
 * Zod schemas for the Mesh agent discovery and registry.
 *
 * Defines schemas for agent manifests, discovery candidates, hints,
 * and denial records. All schemas include `.openapi()` metadata
 * for OpenAPI generation.
 *
 * @module shared/mesh-schemas
 */
import { z } from 'zod';
import { extendZodWithOpenApiOnce } from './zod-openapi.js';
import { AGENT_NAME_REGEX } from './validation.js';
import { EFFORT_LEVELS } from './constants.js';
import {
  SOUL_MAX_CHARS,
  NOPE_MAX_CHARS,
  MEMORY_MAX_CHARS,
  HEARTBEAT_MAX_CHARS,
} from './convention-files.js';
import { HeartbeatTemplateIdSchema } from './heartbeat-schemas.js';
import { WorkspaceProviderTypeSchema } from './workspace.js';
import {
  AgentPermissionsSchema,
  PERMISSION_AREA_IDS,
  renameRetiredActionIds,
  type PermissionAreaId,
} from './permissions/permission-schemas.js';
import { AuditActorSchema } from './audit-schemas.js';
import { AGENT_ID_PATTERN, DORK_ID_PATTERN } from './dork-ref.js';
import { foldManifestIdentity } from './agent-id-fold.js';

extendZodWithOpenApiOnce();

// === Enums ===

/**
 * The known agent harnesses. This enum serves a DUAL purpose — do not fork it:
 *
 * - **Discovery** (`detectedRuntime`): which harness created an agent directory
 *   on disk (e.g. a `.cursor/` folder marks a `cursor` agent). Most values here
 *   exist only for this use.
 * - **Execution**: which backend DorkOS runs the agent with. Only the values
 *   that have a registered `AgentRuntime` implementation ('claude-code',
 *   'codex', 'opencode') are valid execution runtimes.
 */
export const AgentRuntimeSchema = z
  .enum([
    'claude-code',
    'cursor',
    'codex',
    'opencode',
    'doe',
    'windsurf',
    'gemini',
    'cline',
    'roo-code',
    'copilot',
    'amazon-q',
    'continue',
    'augment',
    'jetbrains-ai',
    'kilo-code',
    'trae',
    'other',
  ])
  .openapi('AgentRuntime');

export type AgentRuntime = z.infer<typeof AgentRuntimeSchema>;

/** Health status enum — computed from last_seen_at timestamp, or explicitly set to 'unreachable'. */
export const AgentHealthStatusSchema = z
  .enum(['active', 'inactive', 'stale', 'unreachable'])
  .openapi('AgentHealthStatus');

export type AgentHealthStatus = z.infer<typeof AgentHealthStatusSchema>;

// === Agent Configuration ===

/**
 * When an agent answers without being asked directly.
 *
 * The single declaration of this enum. It reaches a second scope in
 * `room-schemas.ts`, where a room membership carries a per-room override and
 * this manifest value is only the default (ADR 260726-170125) — that module
 * imports this schema rather than re-declaring the values, so the two scopes
 * can never drift.
 *
 * Deliberately unnamed for OpenAPI: it stays inlined into
 * {@link AgentBehaviorSchema}'s generated component so extracting it changed no
 * byte of `docs/api/openapi.json`.
 *
 * The five values are the four turn-allocation rules of Sacks/Schegloff/Jefferson
 * 1974 plus "no participation", which is why there is no sixth:
 *
 * - `always` — rule 1(b), self-selection. Answers everything, and in a room with
 *   a participant that cannot lose the race for the floor that is dominance by
 *   construction rather than by accident.
 * - `engaged` — rule 1(c), the current speaker may continue, and the rules
 *   re-apply at each transition-relevance place. Answers when addressed, and for
 *   a bounded window afterwards; the window is a derived predicate over the room
 *   log (`services/rooms/engagement.ts`), never stored state.
 * - `direct-only` — `mention-only` plus "a direct message addresses everyone in
 *   it". A room-kind rule rather than a turn-allocation one.
 * - `mention-only` — rule 1(a), the current speaker selects the next.
 * - `silent` — no participation. A true off switch: the agent never runs.
 */
export const ResponseModeSchema = z.enum([
  'always',
  'engaged',
  'direct-only',
  'mention-only',
  'silent',
]);

export type ResponseMode = z.infer<typeof ResponseModeSchema>;

export const AgentBehaviorSchema = z
  .object({
    responseMode: ResponseModeSchema.default('always'),
    escalationThreshold: z.number().optional(),
  })
  .openapi('AgentBehavior');

export type AgentBehavior = z.infer<typeof AgentBehaviorSchema>;

// === Managed MCP Servers ===

/**
 * Connection details for a managed MCP server, as a discriminated union over
 * `transport`. This is the on-manifest mirror of the runtime-neutral
 * `McpAppServerConnection` shape (`agent-runtime.ts`) — same three transports
 * (`stdio`/`http`/`sse`), same field names — so the claude-code adapter's
 * `toSdkMcpServerConfig` can convert an enabled entry directly, with no
 * remapping. `args`/`env`/`headers` default to empty so a converted entry is
 * always fully populated. **Server-only in practice**: a stdio `command`/`env`
 * must never reach the browser client (see `McpAppServerConnection`).
 */
/**
 * How a remote (http/sse) managed server authenticates. `'oauth2'` marks a
 * server whose tokens DorkOS obtains and refreshes for the operator (the
 * managed-MCP OAuth flow, DOR-938): the access token is injected as an
 * `Authorization: Bearer` header at session-injection time and never written to
 * the manifest. Absent means the server needs no DorkOS-held token (either open,
 * or authenticated by a static header the operator already set). Non-secret — it
 * is only a hint that a sign-in is expected, so it is safe on disk and on the
 * wire; the token itself lives in the encrypted `mcp-oauth` store.
 */
export const McpServerAuthKindSchema = z.literal('oauth2');

export type McpServerAuthKind = z.infer<typeof McpServerAuthKindSchema>;

// `env`/`headers` below are `z.object({}).catchall(z.string())` rather than the
// `z.record(z.string(), z.string())` they read as. This schema is the input of the
// `mcp_add_server` / `mcp_update_server` agent tools, and a record anywhere in an
// in-session tool's schema crashes the WHOLE `tools/list` answer on
// claude-agent-sdk 0.3.257+ with zod 4.5.3+ — the model is then handed no DorkOS
// tools at all, with no other symptom. `catchall` accepts exactly the same values.
// Full story in `apps/server/.../claude-code/mcp-tools/tool-exposure.ts`.
export const McpServerTransportSchema = z.discriminatedUnion('transport', [
  z.object({
    transport: z.literal('stdio'),
    command: z.string().min(1),
    args: z.array(z.string()).default([]),
    env: z.object({}).catchall(z.string()).default({}),
  }),
  z.object({
    transport: z.literal('http'),
    url: z.string().url(),
    headers: z.object({}).catchall(z.string()).default({}),
    authKind: McpServerAuthKindSchema.optional(),
  }),
  z.object({
    transport: z.literal('sse'),
    url: z.string().url(),
    headers: z.object({}).catchall(z.string()).default({}),
    authKind: McpServerAuthKindSchema.optional(),
  }),
]);

export type McpServerTransport = z.infer<typeof McpServerTransportSchema>;

/**
 * One DorkOS-managed MCP server declared on an agent's manifest.
 *
 * Introducing a server is a capability grant — a stdio entry runs an arbitrary
 * command in the agent's environment — so the security model (ADR 260803-233420)
 * anchors on two safe defaults here: `enabled` defaults to `false` (absence
 * withholds; injection fires only for `enabled === true`) and there is no
 * `.catch()` on the surrounding array, so a malformed entry fails the whole
 * manifest parse loudly rather than degrading a security-relevant list to `[]`.
 * `addedBy` records who approved it for audit.
 */
export const ManagedMcpServerSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-zA-Z0-9_-]+$/, 'Must be alphanumeric with dashes/underscores'),
    enabled: z.boolean().default(false),
    connection: McpServerTransportSchema,
    addedAt: z.string().datetime(),
    addedBy: z.string().min(1),
  })
  .openapi('ManagedMcpServer');

export type ManagedMcpServer = z.infer<typeof ManagedMcpServerSchema>;

/**
 * Whether a remote managed server currently has a usable DorkOS-held sign-in.
 *
 * `'connected'` means a live access token exists right now; `'needs-auth'` means
 * the server is known to want an OAuth sign-in and none is held. Absent means
 * DorkOS has no opinion (a local stdio server, or a remote one that has never
 * shown it wants a sign-in).
 */
export const McpServerAuthStatusSchema = z.enum(['connected', 'needs-auth']);

/** See {@link McpServerAuthStatusSchema}. */
export type McpServerAuthStatus = z.infer<typeof McpServerAuthStatusSchema>;

/**
 * Where the OAuth client identity DorkOS signs in with came from (DOR-982).
 *
 * `'dcr'` — DorkOS registered itself with the provider automatically (RFC 7591
 * dynamic client registration), which is what happens for most servers.
 * `'manual'` — the operator pasted app credentials they got from the provider,
 * because that provider does not allow automatic registration.
 *
 * It is reported so a card can say WHICH of the two is in play; it changes
 * nothing about how the sign-in itself works.
 */
export const McpClientOriginSchema = z.enum(['dcr', 'manual']);

/** See {@link McpClientOriginSchema}. */
export type McpClientOrigin = z.infer<typeof McpClientOriginSchema>;

/**
 * A managed server as the LISTING reports it: the stored entry plus
 * {@link McpServerAuthStatusSchema}, derived per request from the live token
 * cache and the entry's `authKind` hint.
 *
 * `authStatus` is response-layer decoration and is deliberately absent from
 * {@link ManagedMcpServerSchema}: it describes a moment (is a token live?), not
 * configuration, so it is never written to `.dork/agent.json`. It exists so a
 * freshly-started server can tell an operator that a server needs signing in
 * without waiting for an agent turn to populate the runtime's status cache.
 *
 * `authClientOrigin` is decoration for the same reason: it is read from the
 * encrypted OAuth store, never from the manifest, and it names only WHICH client
 * identity DorkOS holds — never the credential itself.
 */
export const ManagedMcpServerViewSchema = ManagedMcpServerSchema.extend({
  authStatus: McpServerAuthStatusSchema.optional(),
  authClientOrigin: McpClientOriginSchema.optional(),
  /**
   * Set when DorkOS leaves this server out of every session: `'own-browser-only'` is a browser
   * started with options the agent-browser guard refuses (a custom browser path, a shared
   * profile, its own config). Absent for every server that runs.
   */
  leftOut: z.enum(['own-browser-only']).optional(),
}).openapi('ManagedMcpServerView');

/** See {@link ManagedMcpServerViewSchema}. */
export type ManagedMcpServerView = z.infer<typeof ManagedMcpServerViewSchema>;

// === Agent Personality ===

/** Personality trait levels (1-5 scale, default 3 = Balanced) */
export const TraitsSchema = z
  .object({
    verbosity: z.number().int().min(1).max(5).default(3),
    autonomy: z.number().int().min(1).max(5).default(3),
    chaos: z.number().int().min(1).max(5).default(3),
    creativity: z.number().int().min(1).max(5).default(3),
    humor: z.number().int().min(1).max(5).default(3),
    spice: z.number().int().min(1).max(5).default(3),
  })
  .openapi('Traits');

export type Traits = z.infer<typeof TraitsSchema>;

/** Convention file injection toggles */
export const ConventionsSchema = z
  .object({
    soul: z.boolean().default(true),
    nope: z.boolean().default(true),
    /**
     * Whether the agent's own saved notes (`MEMORY.md`) are injected.
     *
     * Defaults ON, like the other two: an agent that keeps notes and is never
     * shown them is the DOR-632 defect with extra steps. Turning it off stops
     * the injection only — the file keeps its contents, so this is a mute
     * rather than a delete.
     */
    memory: z.boolean().default(true),
    dorkosKnowledge: z.boolean().default(true),
  })
  .openapi('Conventions');

export type Conventions = z.infer<typeof ConventionsSchema>;

// === Agent Manifest ===

/**
 * The model this agent's new sessions start on, or absent to inherit the
 * server's default for whichever runtime it uses.
 *
 * Read inside the agent's own `runtime` — a model id only means something to the
 * runtime that offers it (`opus` to Claude Code, `gpt-5.3-codex` to Codex,
 * `provider/model` to OpenCode), which is why the server's defaults are
 * per-runtime and an agent's is not: the agent already names its runtime.
 *
 * **Deliberately unvalidated against any catalog.** Catalogs are remote and move
 * under us, and an agent can be edited while its runtime is disconnected. A value
 * the runtime cannot honor is accepted at write and surfaced afterwards as a
 * warning (design `execution-defaults` §3.4) — never a refused save, which would
 * make a settings screen fail for reasons a person cannot see or fix.
 */
const AgentModelSchema = z.string().min(1).optional().openapi({
  description:
    "Model new sessions for this agent start on, in its own runtime's id space. Absent = inherit the server default.",
  example: 'opus',
});

/**
 * The reasoning effort this agent's new sessions start at, or absent to inherit
 * the server's per-runtime default.
 *
 * The shared {@link EFFORT_LEVELS} ladder, never a per-runtime fork. An effort
 * set on an agent whose runtime or model cannot honor it (OpenCode accepts no
 * effort at all) is kept and reported, on the same accepted-at-write rule as
 * {@link AgentModelSchema}.
 */
const AgentEffortSchema = z.enum(EFFORT_LEVELS).optional().openapi({
  description:
    'Reasoning effort new sessions for this agent start at. Absent = inherit the server default.',
  example: 'high',
});

/**
 * Where an agent works — the standing preference that answers "which directory
 * does a turn for this agent run in?" when the caller does not say.
 *
 * Three modes, as a discriminated union rather than three loose optional fields
 * because `source` is meaningless without `managed`:
 *
 * - `home` — the agent works in its own directory (its `projectPath`, the folder
 *   holding this very manifest). Nothing is provisioned. This is the default,
 *   and an absent `workspace` field reads as exactly this.
 * - `managed` — the server ensures a {@link WorkspaceSchema | Workspace} from
 *   `source` and the agent works in that checkout. The mode that gives N agents
 *   on one repo N trees.
 * - `none` — no binding; the resolver falls through to the server's default
 *   working directory. Sayable on purpose, so "share the default folder" is a
 *   choice rather than the accident of an unset field.
 *
 * **A coordination default, not a containment boundary.** The binding lives in
 * `agent.json`, which an agent can rewrite — and that is acceptable only because
 * every resolved path is boundary-validated at resolution time, so no binding
 * can widen what the agent could already reach. Containment stays
 * `DORKOS_BOUNDARY` plus the capability tier gate (spec `agent-workspace-binding`
 * §3.1).
 */
export const AgentWorkspaceBindingSchema = z
  .discriminatedUnion('mode', [
    z.object({ mode: z.literal('home') }),
    z.object({
      mode: z.literal('managed'),
      /** Repository or directory the managed checkout is made from. */
      source: z.string().min(1),
      /** Provisioning strategy; the server's configured default when absent. */
      provider: WorkspaceProviderTypeSchema.optional(),
    }),
    z.object({ mode: z.literal('none') }),
  ])
  .openapi('AgentWorkspaceBinding');

/** Where an agent works — see {@link AgentWorkspaceBindingSchema}. */
export type AgentWorkspaceBinding = z.infer<typeof AgentWorkspaceBindingSchema>;

/**
 * OpenAPI metadata for the manifest field, spelled out because the generator
 * cannot see through a `ZodCatch` (it throws "Unknown zod object type" and takes
 * the whole document with it).
 *
 * So the union is described by hand here, flattened into one object rather than
 * a `oneOf` — the same trade the `model` field makes two hundred lines below,
 * where an enum is documented as a bare string for the same reason. The
 * authoritative shape stays {@link AgentWorkspaceBindingSchema}; this is the
 * doc's copy of it, and the two are kept together deliberately.
 */
const WORKSPACE_BINDING_OPENAPI = {
  type: 'object' as const,
  description:
    "Where this agent works. Absent, or unreadable, means its own folder. 'managed' gives it a private checkout of a repository; 'none' means it uses whatever folder the session is opened in.",
  properties: {
    mode: { type: 'string' as const, enum: ['home', 'managed', 'none'] },
    source: {
      type: 'string' as const,
      description: "Repository or directory the checkout is made from ('managed' only).",
    },
    provider: { type: 'string' as const, enum: ['worktree', 'clone'] },
  },
  required: ['mode'],
  example: { mode: 'home' },
};

/**
 * What an unreadable `workspace` binding is read as.
 *
 * A STATIC value, and it has to be: zod's JSON Schema generation refuses a
 * function catch outright ("Dynamic catch values are not supported in JSON
 * Schema"), and every MCP tool whose input schema embeds the manifest goes
 * through that generation — a function here took `tools/list` down on both MCP
 * servers, which is to say every external MCP caller lost every tool.
 *
 * So the degradation cannot announce itself from inside the schema. It is
 * announced by {@link readManifest} instead, which has a logger and is the one
 * path that reads these files off disk.
 */
const UNREADABLE_BINDING_FALLBACK: AgentWorkspaceBinding = { mode: 'home' };

export const AgentManifestSchema = z
  .object({
    id: z.string().regex(AGENT_ID_PATTERN).describe('ULID assigned at registration (DOR-5604)'),
    localNames: z
      .array(z.string().regex(DORK_ID_PATTERN))
      .max(1)
      .optional()
      .describe('The id this agent had before DorkOS gave it a ULID. Only DorkOS writes it.'),
    name: z.string().min(1),
    displayName: z.string().max(100).optional().openapi({
      description: 'Human-readable display name. Falls back to name (slug) when absent.',
      example: 'My Cool Agent',
    }),
    description: z.string().default(''),
    runtime: AgentRuntimeSchema,
    capabilities: z.array(z.string()).default([]),
    behavior: AgentBehaviorSchema.default({ responseMode: 'always' }),
    namespace: z.string().max(64).optional(),
    registeredAt: z.string().datetime(),
    registeredBy: z.string().min(1),
    persona: z.string().max(4000).optional().openapi({
      description: 'System prompt persona text injected into Claude sessions',
      example: 'You are backend-bot, an expert in REST API design...',
    }),
    personaEnabled: z.boolean().default(true).openapi({
      description: 'Whether persona text is injected into system prompt',
    }),
    traits: TraitsSchema.optional(),
    conventions: ConventionsSchema.optional(),
    color: z.string().optional().openapi({
      description: 'CSS color override for visual identity (e.g., "#6366f1")',
      example: '#6366f1',
    }),
    icon: z.string().optional().openapi({
      description: 'Emoji override for visual identity',
      example: '🤖',
    }),
    // Names the agent's Block Buddy, and the buddy is drawn from it (DOR-3065).
    // Machine-written, once: at creation, or the first time a face is needed
    // (`@dorkos/mesh` `agent-nicknames`). `UpdateAgentRequestSchema` does not pick
    // it, so no PATCH can move it. `.catch(undefined)` like `model` below: a bad
    // value costs the agent its face, never its place in the fleet.
    nickname: z.string().trim().min(1).max(100).optional().catch(undefined).openapi({
      type: 'string',
      description:
        'Name of the agent’s Block Buddy, and what its face is drawn from. Written once by the server; absent until then.',
      example: 'Sample Buddy II',
    }),
    isSystem: z.boolean().default(false).optional().openapi({
      description: 'System agents are auto-managed and cannot be deleted',
    }),
    // The `.openapi(...)` metadata is repeated on the OUTSIDE of `.catch()` and
    // that is load-bearing, not duplication: the generator cannot see through a
    // `ZodCatch` and throws "Unknown zod object type" for the whole document,
    // which takes `/api/docs` and every consumer of `openapi.json` with it.
    //
    // `.catch(undefined)` on the manifest copies ONLY: a hand-edited
    // `agent.json` with `"effort": "ludicrous"` degrades that one field to
    // "inherit" instead of failing the whole parse, which would make
    // `readManifest` return null and the agent vanish from the fleet over a
    // typo in a setting. The write surfaces below stay strict — an API caller
    // sending a bad rung is told so, because there is somebody there to tell.
    // Same reasoning as the stored-effort parse in `agent-registry.ts`.
    model: AgentModelSchema.catch(undefined).openapi({
      type: 'string',
      description:
        "Model new sessions for this agent start on, in its own runtime's id space. Absent = inherit the server default.",
      example: 'opus',
    }),
    effort: AgentEffortSchema.catch(undefined).openapi({
      type: 'string',
      enum: [...EFFORT_LEVELS],
      description:
        'Reasoning effort new sessions for this agent start at. Absent = inherit the server default.',
      example: 'high',
    }),
    // Same `.catch(undefined)` degradation as `model`/`effort` above, and the
    // same reason: a hand-edited `agent.json` naming an account that no longer
    // exists must cost this agent its billing override, never its place in the
    // fleet. The `.openapi(...)` metadata is repeated outside the `.catch()` for
    // the generator's sake (see the note above `model`).
    account: z.string().min(1).optional().catch(undefined).openapi({
      type: 'string',
      description:
        'Claude Code account new sessions for this agent run and bill on, as a registry id (runtimes.claudeCode.accounts[].id). Absent = inherit the server default. Operator-only: agents cannot set this on themselves or on each other.',
      example: 'acme-corp',
    }),
    // What this agent may do, where it differs from everyone else (spec
    // `agent-permissions` D4). Absent = inherit every area from the defaults.
    //
    // Deliberately NOT `.catch(undefined)`, on the `mcpServers` reasoning
    // below: an unparseable security control must be loud. Forward
    // compatibility comes from its string keys instead: an area a newer build
    // knows still parses here, and the resolver ignores it.
    //
    // Never writable through the generic agent PATCH: `UpdateAgentRequestSchema`
    // does not pick it, and the permission routes are the one way in.
    permissions: AgentPermissionsSchema.optional(),
    // DorkOS-managed MCP servers for this agent. Deliberately NOT `.catch([])`
    // (unlike `model`/`effort` above): a malformed entry must fail the manifest
    // parse loudly rather than silently degrade a security-relevant list to
    // empty — a dropped server is invisible, a failed parse is not. Defaults to
    // `[]` (absence withholds); each entry's `enabled` defaults to `false`.
    // Mutated only through the gated `mcp.*` capabilities, never the agent
    // PATCH surface — which is why it is absent from `AgentManifestUpdate`.
    mcpServers: z.array(ManagedMcpServerSchema).default([]),
    // Absent reads as `{ mode: 'home' }` — every manifest written before this
    // field existed keeps working, and keeps meaning what it already meant: the
    // agent works in its own directory.
    //
    // `.catch()`-degraded on exactly the `model`/`effort` precedent above, and
    // the `.openapi(...)` outside the `.catch()` is load-bearing for the same
    // reason (the generator cannot see through a `ZodCatch`).
    //
    // Strictness was tried here first and bought nothing. On the axis that
    // matters — which directory a turn runs in — an unreadable manifest and a
    // `home` binding reach the SAME place: `resolveSessionCwd` degrades an
    // unreadable manifest to the agent's own folder, which is what `home` means.
    // So refusing the parse changed no cwd; it only cost the agent its entire
    // presence in the fleet (`readManifest` returns null, and every list, roster
    // and router stops seeing it) over one typo. Worse, it bricked forward
    // compatibility: a newer build writing a mode this one has not learned yet
    // would make the agent vanish on downgrade, rather than fall back to its own
    // folder and carry on.
    //
    // The degradation is not silent — {@link warnUnreadableBinding} says so on
    // the way past.
    workspace: AgentWorkspaceBindingSchema.default({ mode: 'home' })
      .catch(UNREADABLE_BINDING_FALLBACK)
      .openapi(WORKSPACE_BINDING_OPENAPI),
    // Who this agent reports to (spec `heartbeats` §4.1, canon P4): an account
    // id, which is a mesh ULID for an agent and an account id for a person.
    // Absent or `null` means "not set", and the default chain decides
    // (`services/heartbeats/reports-to.ts`: whoever created it, then the owner).
    //
    // Optional rather than defaulted to `null` so every manifest literal and
    // every file written before this field existed keeps its exact shape; the
    // readers treat absent and `null` as the same answer. `.catch(null)` on the
    // `model`/`effort` precedent above: a hand-edited value of the wrong type
    // costs the agent its manager, never its place in the fleet. The
    // `.openapi(...)` outside the `.catch()` is load-bearing for the generator.
    reportsTo: z.string().min(1).nullable().optional().catch(null).openapi({
      type: 'string',
      description:
        'Account id this agent reports to: a mesh agent id, or a person’s account id. Absent or null = whoever created it, then the owner.',
      example: '01HZY8Q0V6S3W1A2B3C4D5E6F7',
    }),
    // Set true when this agent reads mail, web pages or another app's text (DOR-3969). Every
    // turn it runs is then treated as one that read outside words. Anyone may set it; only a
    // person sets it back to false. DorkOS keeps its own record beside this file
    // (`turn-power/declared-readers.ts`), so editing the file back to false cannot clear it.
    readsOutsideText: z.boolean().optional().catch(undefined).openapi({
      type: 'boolean',
      description:
        'Set true when this agent reads mail, web pages or another app’s text. Every turn it runs is then treated as having read outside words. Only a person can set it back to false.',
      example: true,
    }),
    // The ACCOUNT that created this agent, written once at creation and never
    // changed after (spec `heartbeats` §4.1). Not to be confused with
    // `registeredBy`, which names the SURFACE that registered it
    // (`'dorkos-ui'`, `'mcp-tool'`): this is who, that is how. An agent made by
    // another agent carries that agent's mesh id, which is what lets the
    // reports-to chain default to its creator (canon §9.2, rule 5).
    //
    // Machine-written: `UpdateAgentRequestSchema` does not pick it, so no PATCH
    // can move it. Absent on every agent created before the field existed.
    createdBy: z.string().min(1).nullable().optional().catch(null).openapi({
      type: 'string',
      description:
        'Account that created this agent (a person’s account id, or the creating agent’s mesh id). Written once at creation; null when unknown.',
      example: 'install:9f1c2d3e',
    }),
  })
  .openapi('AgentManifest');

export type AgentManifest = z.infer<typeof AgentManifestSchema>;

/** True for a plain JSON object (not an array, not null). */
function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The area each retired `enabledToolGroups` key folds into (spec
 * `agent-permissions` D13): the Rooms grant, and the four switches that only
 * ever left tool docs out of the agent's context.
 */
const LEGACY_GROUP_AREAS: Readonly<Record<string, PermissionAreaId>> = {
  roomsManage: 'rooms',
  tasks: 'tasks',
  relay: 'messages',
  mesh: 'agents',
  adapter: 'connections',
};

/**
 * Move every per-action setting stored under a renamed action id to its current id
 * (`RENAMED_PERMISSION_ACTIONS`, `permissions/permission-ids.ts`), so a person's Blocked or Allowed keeps applying to the
 * same action after the rename (DOR-3933). Anything not shaped like a manifest with a
 * `permissions.actions` object is returned untouched.
 *
 * @param raw - A manifest as parsed from JSON, before schema validation.
 */
export function foldRenamedPermissionActions(raw: unknown): unknown {
  if (!isJsonObject(raw) || !isJsonObject(raw.permissions)) return raw;
  const actions = raw.permissions.actions;
  if (!isJsonObject(actions)) return raw;
  const renamed = renameRetiredActionIds(actions);
  if (!renamed) return raw;
  return { ...raw, permissions: { ...raw.permissions, actions: renamed } };
}

/**
 * Fold the retired per-agent permission fields of a raw manifest into its
 * `permissions` object, then drop them. Permanent: marketplace packages and
 * copied or restored `.dork/agent.json` files carry the old fields for as long
 * as they exist, and a manifest read is the one seam every one of them passes
 * (spec `agent-permissions` D13).
 *
 * Folds PER KEY, never gated on `permissions` being absent, and an area that is
 * already set always wins. The order is the order of strength:
 *
 * 1. An explicit `permissions` value (a person set it through DorkOS).
 * 2. `tierCeiling: 'observe'`: every state area Blocked. It was the one legacy
 *    key that really limited what the agent could do, so it outranks the
 *    switches below: a capped agent whose Messaging switch was on stays capped.
 *    `'act'` folds to nothing (destructive actions ask by the permission
 *    model's own rule), and `'destructive'` never limited anything.
 * 3. `enabledToolGroups`: `true` becomes that area Allowed and `false` Blocked
 *    (the agent Tools tab spread the whole object, so an explicit value is a
 *    person's decision); absent leaves the area to inherit.
 *
 * A value of the wrong type was never valid and is dropped as absent.
 *
 * Known and accepted (spec Open Question 2): blocking every area does not stop
 * the verbs that have no area, like posting and reacting in a conversation.
 *
 * @param raw - A manifest as parsed from JSON, before schema validation.
 * @returns The same value with the legacy keys folded and removed; anything
 *   that is not a manifest-shaped object is returned untouched for the schema
 *   to reject.
 */
export function foldLegacyPermissionFields(raw: unknown): unknown {
  raw = foldRenamedPermissionActions(raw);
  if (!isJsonObject(raw)) return raw;
  const hasGroups = Object.prototype.hasOwnProperty.call(raw, 'enabledToolGroups');
  const hasCeiling = Object.prototype.hasOwnProperty.call(raw, 'tierCeiling');
  if (!hasGroups && !hasCeiling) return raw;
  const {
    enabledToolGroups: groups,
    tierCeiling: ceiling,
    ...out
  } = raw as Record<string, unknown>;

  // A `permissions` value that is not an object is left for the schema to
  // reject loudly rather than being replaced.
  if (out.permissions !== undefined && !isJsonObject(out.permissions)) return out;
  const permissions = (out.permissions as Record<string, unknown> | undefined) ?? {};
  if (permissions.areas !== undefined && !isJsonObject(permissions.areas)) return out;
  const areas: Record<string, unknown> = {
    ...((permissions.areas as Record<string, unknown> | undefined) ?? {}),
  };
  const fill = (area: string, state: 'allowed' | 'blocked') => {
    if (!Object.prototype.hasOwnProperty.call(areas, area)) areas[area] = state;
  };

  if (ceiling === 'observe') {
    for (const area of PERMISSION_AREA_IDS) fill(area, 'blocked');
  }
  if (isJsonObject(groups)) {
    for (const [key, area] of Object.entries(LEGACY_GROUP_AREAS)) {
      const value = groups[key];
      if (typeof value === 'boolean') fill(area, value ? 'allowed' : 'blocked');
    }
  }

  if (Object.keys(areas).length === 0 && out.permissions === undefined) return out;
  out.permissions = { ...permissions, areas };
  return out;
}

/**
 * {@link AgentManifestSchema} as it applies to a manifest read from a FILE: a non-ULID id
 * and the retired permission fields are folded first ({@link foldManifestIdentity}).
 *
 * A separate schema rather than a preprocess on `AgentManifestSchema` itself,
 * because that schema is embedded in MCP tool schemas and extended, picked and
 * made partial elsewhere: a preprocess has none of those methods, and JSON
 * Schema generation cannot represent a transform (the `workspace` catch note
 * above is the same hazard). Every file read goes through this one.
 */
export const AgentManifestFileSchema = z.preprocess(
  (raw) => foldLegacyPermissionFields(foldManifestIdentity(raw)),
  AgentManifestSchema
);

/**
 * What a manifest PATCH may carry.
 *
 * Every manifest field is optional, and `model`/`effort` additionally accept
 * `null` — which is not "unset the field" in the vague sense but a named
 * outcome: go back to inheriting the server's default. `undefined` cannot say
 * that, because JSON strips it, so the wire needs a value for the absence and
 * `null` is it ({@link UpdateAgentRequestSchema} accepts exactly this). Typed
 * here rather than at each caller so the chip's one action — "use server
 * default" — is expressible without a cast.
 */
// `mcpServers` is deliberately excluded: managed MCP servers are mutated ONLY
// through the gated `mcp.*` capabilities (add/update are destructive, with a
// command-diff approval), never a blanket manifest PATCH. The runtime gate is
// `UpdateAgentRequestSchema`'s `.pick()` allowlist, which omits it; the type
// must say the same so a future caller cannot trust it as a legal write path
// (ADR 260803-233420, guarantee 2).
//
// `createdBy` is excluded for the same reason: the server writes it once, at
// creation, and nothing may move it after (spec `heartbeats` §4.1). So is
// `nickname`: a face that has been drawn never moves (DOR-3065).
export type AgentManifestUpdate = Omit<
  Partial<AgentManifest>,
  'model' | 'effort' | 'account' | 'mcpServers' | 'createdBy' | 'nickname'
> & {
  model?: string | null;
  effort?: (typeof EFFORT_LEVELS)[number] | null;
  /**
   * Account id to bill this agent's new sessions to; `null` returns it to
   * inheriting the server default, on the same convention as `model`/`effort`.
   * Writable only from the operator surface — see {@link UpdateAgentRequestSchema}.
   */
  account?: string | null;
};

// === Lightweight Path Entry ===

/** Minimal agent data with projectPath for onboarding/scheduling. */
export const AgentPathEntrySchema = z
  .object({
    id: z.string(),
    name: z.string(),
    displayName: z.string().optional(),
    projectPath: z.string(),
    icon: z.string().optional(),
    color: z.string().optional(),
    nickname: z.string().optional(),
  })
  .openapi('AgentPathEntry');

export type AgentPathEntry = z.infer<typeof AgentPathEntrySchema>;

// === Discovery ===

export const AgentHintsSchema = z
  .object({
    suggestedName: z.string(),
    detectedRuntime: AgentRuntimeSchema,
    inferredCapabilities: z.array(z.string()).optional(),
    description: z.string().optional(),
  })
  .openapi('AgentHints');

export type AgentHints = z.infer<typeof AgentHintsSchema>;

export const DiscoveryCandidateSchema = z
  .object({
    path: z.string().min(1),
    strategy: z.string().min(1),
    hints: AgentHintsSchema,
    discoveredAt: z.string().datetime(),
  })
  .openapi('DiscoveryCandidate');

export type DiscoveryCandidate = z.infer<typeof DiscoveryCandidateSchema>;

// === Denial ===

export const DenialRecordSchema = z
  .object({
    path: z.string().min(1),
    reason: z.string().optional(),
    deniedBy: z.string().min(1),
    deniedAt: z.string().datetime(),
  })
  .openapi('DenialRecord');

export type DenialRecord = z.infer<typeof DenialRecordSchema>;

// === Pausing an agent (spec `audit-trail` PR5) ===

/**
 * The code a turn, a message or a run is refused with while its agent is
 * paused. The app reads it to offer Resume instead of Retry.
 */
export const AGENT_PAUSED_CODE = 'AGENT_PAUSED';

/** The code an agent gets when it tries to lift its own pause. */
export const CANNOT_RESUME_SELF_CODE = 'CANNOT_RESUME_SELF';

/** The longest reason a pause or a resume keeps. */
export const AGENT_PAUSE_REASON_MAX = 500;

/** One paused agent: who paused it, when, and why. */
export const AgentPauseSchema = z
  .object({
    /** The paused agent's mesh id. */
    agentId: z.string().min(1),
    /** Who paused it, by stable account id and the name they had then. */
    pausedBy: AuditActorSchema,
    /** When. ISO 8601 UTC. */
    pausedAt: z.string(),
    /** Why, when they said. */
    reason: z.string().optional(),
  })
  .openapi('AgentPause');

/** One paused agent. */
export type AgentPause = z.infer<typeof AgentPauseSchema>;

/**
 * Every agent paused right now, every page read (what the transport hands the
 * app). The API answers it a page at a time, with `nextCursor`.
 */
export const AgentPauseListSchema = z.object({ pauses: z.array(AgentPauseSchema) });

/** Every agent paused right now. */
export type AgentPauseList = z.infer<typeof AgentPauseListSchema>;

/** What pausing or resuming an agent takes. */
export const AgentPauseRequestSchema = z
  .object({
    agentId: z.string().min(1).describe('The mesh id of the agent to pause or resume.'),
    reason: z
      .string()
      .max(AGENT_PAUSE_REASON_MAX)
      .optional()
      .describe('Why, in a sentence. Kept in the audit log with who did it.'),
  })
  .openapi('AgentPauseRequest');

/** What pausing or resuming an agent takes. */
export type AgentPauseRequest = z.infer<typeof AgentPauseRequestSchema>;

/** What pausing or resuming an agent answers. */
export const AgentPauseResultSchema = z
  .object({
    /** The agent acted on. */
    agentId: z.string(),
    /** Whether it is paused now. */
    paused: z.boolean(),
    /** Whether this call changed anything (false when it already was so). */
    changed: z.boolean(),
    /** The pause now in force, when there is one. */
    pause: AgentPauseSchema.optional(),
    /** How many of its turns were stopped (pause only). */
    stoppedTurns: z.number().int().optional(),
    /** How many of its scheduled runs were stopped (pause only). */
    stoppedRuns: z.number().int().optional(),
  })
  .openapi('AgentPauseResult');

/** What pausing or resuming an agent answers. */
export type AgentPauseResult = z.infer<typeof AgentPauseResultSchema>;

// === Topology ===

/** Agent manifest enriched with runtime health and relay context for topology views. */
export const TopologyAgentSchema = AgentManifestSchema.extend({
  projectPath: z.string().optional(),
  effectiveRuntimeId: z.string().min(1).max(128).optional(),
  healthStatus: AgentHealthStatusSchema.default('stale'),
  relayAdapters: z.array(z.string()).default([]),
  relaySubject: z.string().nullable().default(null),
  taskCount: z.number().int().default(0),
  lastSeenAt: z.string().nullable().default(null),
  lastSeenEvent: z.string().nullable().default(null),
}).openapi('TopologyAgent');

export type TopologyAgent = z.infer<typeof TopologyAgentSchema>;

export const NamespaceInfoSchema = z
  .object({
    namespace: z.string(),
    agentCount: z.number().int(),
    agents: z.array(TopologyAgentSchema),
  })
  .openapi('NamespaceInfo');

export type NamespaceInfo = z.infer<typeof NamespaceInfoSchema>;

/**
 * The wildcard namespace. On BOTH sides of a cross-namespace access rule it is
 * the mesh-wide "Let all my agents talk to each other" switch; as a rule's
 * `targetNamespace` alone it is also the sentinel the bridge-written catch-all
 * deny uses for "every namespace". A user-writable rule may never use it on one
 * side only — see {@link UpdateAccessRuleRequestSchema}.
 */
export const OPEN_MESH_NAMESPACE = '*';

export const CrossNamespaceRuleSchema = z
  .object({
    sourceNamespace: z.string(),
    targetNamespace: z.string(),
    action: z.enum(['allow', 'deny']),
    /**
     * Where the rule came from: a user-configured grant via `PUT /topology/access`
     * ('explicit'), or a rule the Relay bridge writes automatically for every
     * namespace with a registered agent ('default' — same-namespace allow, and a
     * catch-all cross-namespace deny using the `targetNamespace: '*'` sentinel).
     * Defaults appear so the topology view reflects the rules actually enforced,
     * not just the ones a user added on top of them.
     *
     * One explicit rule uses `'*'` on BOTH sides: the mesh-wide switch (see
     * {@link TopologyViewSchema}'s `openMesh`).
     */
    origin: z.enum(['default', 'explicit']).default('explicit'),
  })
  .openapi('CrossNamespaceRule');

export type CrossNamespaceRule = z.infer<typeof CrossNamespaceRuleSchema>;

export const TopologyViewSchema = z
  .object({
    callerNamespace: z.string(),
    namespaces: z.array(NamespaceInfoSchema),
    accessRules: z.array(CrossNamespaceRuleSchema),
    /**
     * Whether the mesh-wide `* -> *` allow rule is on — the "Let all my agents
     * talk to each other" switch. True means every agent may message every
     * other agent on this machine regardless of namespace; false means the
     * default applies (same namespace allowed, cross-namespace denied unless a
     * pair rule allows it).
     */
    openMesh: z.boolean().default(false),
  })
  .openapi('TopologyView');

export type TopologyView = z.infer<typeof TopologyViewSchema>;

// === HTTP Request/Response Schemas ===

/** Request body for POST /api/mesh/agents */
export const RegisterAgentRequestSchema = z
  .object({
    path: z.string().min(1),
    overrides: AgentManifestSchema.partial().optional(),
    approver: z.string().optional(),
    /**
     * Scan root the agent was discovered under. Its first path segment relative
     * to this root becomes the agent's namespace (ADR-0032). Must be an ancestor
     * of `path` and inside the server boundary — validated server-side. When
     * omitted, the server falls back to its default scan root (homedir), so the
     * namespace collapses to the first directory under `$HOME`.
     *
     * Ignored for an agent under the managed agents home dir
     * (`{dorkHome}/agents`): those always take their namespace from that
     * directory, so it stays the same when the reconciler next walks it
     * (DOR-1342).
     */
    scanRoot: z.string().min(1).optional(),
  })
  .openapi('RegisterAgentRequest');

export type RegisterAgentRequest = z.infer<typeof RegisterAgentRequestSchema>;

/** Request body for POST /api/mesh/denied */
export const DenyRequestSchema = z
  .object({
    path: z.string().min(1),
    reason: z.string().optional(),
    denier: z.string().optional(),
  })
  .openapi('DenyRequest');

export type DenyRequest = z.infer<typeof DenyRequestSchema>;

/** Request body for PATCH /api/mesh/agents/:id — derived from AgentManifestSchema for single source of truth. */
export const UpdateAgentRequestSchema = AgentManifestSchema.pick({
  name: true,
  displayName: true,
  description: true,
  runtime: true,
  capabilities: true,
  behavior: true,
  namespace: true,
  persona: true,
  personaEnabled: true,
  traits: true,
  conventions: true,
  color: true,
  icon: true,
  model: true,
  effort: true,
  account: true,
  reportsTo: true,
  readsOutsideText: true,
  // `createdBy` is deliberately NOT picked: it is written once, at creation,
  // by the server (spec `heartbeats` §4.1). A PATCH naming it is stripped.
  // `permissions` is deliberately NOT picked: the generic agent PATCH can never
  // write a permission. The permission routes are the one way in, and the
  // retired `enabledToolGroups` and `tierCeiling` are refused by name.
})
  .partial()
  .extend({
    // Null signals "clear this field" — needed because undefined is stripped from JSON
    color: z.string().nullable().optional(),
    icon: z.string().nullable().optional(),
    // For model and effort, "clear" has a name: go back to inheriting the
    // server's default. That is what the chip's one action does (design §3.1),
    // so the wire needs a way to say it — `null`, on the same convention.
    model: z.string().min(1).nullable().optional(),
    effort: z.enum(EFFORT_LEVELS).nullable().optional(),
    // Same `null`-restores-inheritance convention. This schema is the OPERATOR's
    // write surface (`PATCH /api/mesh/agents/:id`, reached from the cockpit);
    // billing is operator-only, so the agent-reachable self-edit path refuses
    // this key outright — see `services/core/operator/agent-updater.ts`.
    account: z.string().min(1).nullable().optional(),
    // Strict on the write surface, unlike the manifest's `.catch(null)`: a
    // caller sending a bad value is told so. `null` clears it, back to the
    // default chain. Cycles are refused server-side (`REPORTS_TO_CYCLE`).
    reportsTo: z.string().min(1).nullable().optional(),
    // Strict here too: an agent may send only `true`, and `false` is a person's
    // (`agent-updater.ts` and the mesh route decide who is asking).
    readsOutsideText: z.boolean().optional(),
  })
  .openapi('UpdateAgentRequest');

export type UpdateAgentRequest = z.infer<typeof UpdateAgentRequestSchema>;

/**
 * Request body for PATCH /api/mesh/agents/:id/conventions — update convention
 * file content and personality toggles.
 *
 * The budgets are {@link SOUL_MAX_CHARS}, {@link NOPE_MAX_CHARS} and
 * {@link MEMORY_MAX_CHARS} rather than literals, because this schema is what
 * ENFORCES them and three other places describe them: the editor's counter, the
 * Save gate, and the sentence the server refuses with. A literal here let those
 * drift from the rule.
 *
 * `memoryContent` is capped here for a reason worth stating: the `memory_write`
 * tool refuses a write past the cap, so tool writes keep `block == file`. This
 * is the OTHER writable path into the same file, and a wire without the cap
 * would let the in-app editor produce a file the injector has to truncate — the
 * degradation that is supposed to be reachable only by editing the file on
 * disk, where DorkOS genuinely cannot intervene.
 */
export const UpdateAgentConventionsSchema = z
  .object({
    soulContent: z.string().max(SOUL_MAX_CHARS).optional(),
    nopeContent: z.string().max(NOPE_MAX_CHARS).optional(),
    memoryContent: z.string().max(MEMORY_MAX_CHARS).optional(),
    // HEARTBEAT.md (spec `heartbeats` §2): read by beats only, never injected.
    heartbeatContent: z.string().max(HEARTBEAT_MAX_CHARS).optional(),
    traits: TraitsSchema.optional(),
    conventions: ConventionsSchema.optional(),
  })
  .openapi('UpdateAgentConventions');

export type UpdateAgentConventions = z.infer<typeof UpdateAgentConventionsSchema>;

/** Message for a rule with the `'*'` wildcard on only one side. */
export const WILDCARD_NAMESPACE_BOTH_SIDES_MESSAGE =
  'Use "*" on both sides (the mesh-wide switch) or on neither (a namespace pair).';

/**
 * Request body for PUT /api/mesh/topology/access.
 *
 * `'*'` on BOTH sides is the mesh-wide "Let all my agents talk to each other"
 * switch (`allow` turns it on, `deny` turns it off). Any other pair is a
 * directional grant between two concrete namespaces. A wildcard on one side
 * only is rejected — it would open far more traffic than the caller asked for.
 */
export const UpdateAccessRuleRequestSchema = z
  .object({
    sourceNamespace: z.string().min(1),
    targetNamespace: z.string().min(1),
    action: z.enum(['allow', 'deny']),
  })
  .refine(
    (r) =>
      (r.sourceNamespace === OPEN_MESH_NAMESPACE) === (r.targetNamespace === OPEN_MESH_NAMESPACE),
    {
      message: WILDCARD_NAMESPACE_BOTH_SIDES_MESSAGE,
      path: ['targetNamespace'],
    }
  )
  .openapi('UpdateAccessRuleRequest');

export type UpdateAccessRuleRequest = z.infer<typeof UpdateAccessRuleRequestSchema>;

/** Request body for POST /api/agents/lookups */
export const ResolveAgentsRequestSchema = z
  .object({
    paths: z.array(z.string().min(1)).min(1).max(100),
  })
  .openapi('ResolveAgentsRequest');

export type ResolveAgentsRequest = z.infer<typeof ResolveAgentsRequestSchema>;

/** Response body for POST /api/agents/lookups */
export const ResolveAgentsResponseSchema = z
  .object({
    agents: z.record(z.string(), AgentManifestSchema.nullable()),
  })
  .openapi('ResolveAgentsResponse');

export type ResolveAgentsResponse = z.infer<typeof ResolveAgentsResponseSchema>;

/** Options for programmatic agent creation — used by CLI, client, and server creation pipeline. */
export const CreateAgentOptionsSchema = z
  .object({
    name: z.string().regex(AGENT_NAME_REGEX, 'Kebab-case required'),
    displayName: z.string().max(100).optional(),
    directory: z.string().optional(),
    template: z.string().optional(),
    description: z.string().optional(),
    runtime: AgentRuntimeSchema.optional(),
    /**
     * Seed prose written into the agent's `SOUL.md` at creation (its custom
     * section, below the auto-generated traits — same convention the legacy
     * persona→SOUL.md migration uses). Bounded to match the manifest's persona
     * limit (`SOUL_MAX_CHARS`, 4000). Omitted → the default SOUL template.
     */
    persona: z.string().max(4000).optional(),
    /**
     * Capability namespaces recorded on the agent manifest. Passed straight
     * through to `agent.json`; omitted → an empty list. Bounded to keep the
     * creation payload sane.
     */
    capabilities: z.array(z.string().min(1).max(200)).max(64).optional(),
    /**
     * Emoji face and colour for the agent's visual identity, recorded on the
     * manifest `icon` and `color` fields. A face a person chose in the naming
     * step (M3), or one a marketplace package shipped. Omitted → the creator
     * seeds one from the curated sets (`@dorkos/shared/agent-face`), so an
     * agent always has a face (DOR-949); what a caller sends is never
     * overwritten.
     *
     * `.min(1)` is the reason an agent cannot be created faceless: without it
     * `{"icon": ""}` is a present-but-empty field, which reads as a choice and
     * suppresses the seed. Clearing a face is an UPDATE concern and spells
     * itself `null` (see {@link UpdateAgentRequestSchema}), never `""`.
     */
    icon: z.string().min(1).max(64).optional(),
    color: z.string().min(1).max(64).optional(),
    traits: TraitsSchema.optional(),
    conventions: ConventionsSchema.optional(),
    /**
     * Model and effort the agent's sessions start with, recorded on the manifest.
     * Omitted → the agent inherits the server's per-runtime defaults, which is
     * what every agent created before these fields existed keeps doing.
     */
    model: AgentModelSchema,
    effort: AgentEffortSchema,
    /**
     * Internal flag for the marketplace install pipeline. When true, the
     * agent-creator skips its own directory creation and template download
     * steps and treats `directory` as an existing, pre-populated workspace
     * that only needs the `.dork/agent.json` + SOUL.md + NOPE.md scaffold.
     * Not part of the public CLI/API surface — set only by the marketplace
     * install flow after copying a package onto disk.
     */
    skipTemplateDownload: z.boolean().optional(),
    /**
     * Which `HEARTBEAT.md` template the agent starts with: its type (spec
     * `heartbeats` §2). Omitted → chosen by runtime: a Doe agent gets `lead`,
     * every other runtime gets no file and wakes on events only, because a
     * timed beat on a person's own plan spends that plan.
     */
    heartbeatTemplate: HeartbeatTemplateIdSchema.optional(),
  })
  .openapi('CreateAgentOptions');

export type CreateAgentOptions = z.infer<typeof CreateAgentOptionsSchema>;

/**
 * What `POST /api/agents` accepts on top of {@link CreateAgentOptions}
 * (DOR-2325): the route reads these itself and never passes them to the
 * creator.
 *
 * - `package`: create the agent a marketplace package brings, through the
 *   marketplace installer, held to the disclosure and content hash the person
 *   was shown (the preview's `disclosed` and `contentHash`). A person only.
 * - `approvedTemplateHash`: the template content hash a person was shown on a
 *   `needs_review` answer, to create from that template knowingly.
 * - `confirmationToken`: an agent's retry after a person approved the card a
 *   template raised.
 *
 * `skipTemplateDownload` is not part of it: the route drops it.
 */
export interface CreateAgentRequestBody extends Omit<CreateAgentOptions, 'skipTemplateDownload'> {
  package?: {
    name: string;
    marketplace?: string;
    /** The preview's `disclosed`, sent back untouched. */
    approvedDisclosure: unknown;
    /** The preview's `contentHash`, sent back untouched. */
    approvedContentHash: string;
  };
  approvedTemplateHash?: string;
  confirmationToken?: string;
}

/** Query params for GET /api/mesh/agents */
export const AgentListQuerySchema = z
  .object({
    runtime: AgentRuntimeSchema.optional(),
    capability: z.string().optional(),
    callerNamespace: z.string().optional(),
  })
  .openapi('AgentListQuery');

export type AgentListQuery = z.infer<typeof AgentListQuerySchema>;

// === Health & Observability Schemas ===

/** Agent health detail — extends manifest with health tracking fields. */
export const AgentHealthSchema = z
  .object({
    agentId: z.string(),
    name: z.string(),
    status: AgentHealthStatusSchema,
    lastSeenAt: z.string().nullable(),
    lastSeenEvent: z.string().nullable(),
    registeredAt: z.string(),
    runtime: AgentRuntimeSchema,
    capabilities: z.array(z.string()),
  })
  .openapi('AgentHealth');

export type AgentHealth = z.infer<typeof AgentHealthSchema>;

/** Aggregate mesh status — counts by health status plus groupings. */
export const MeshStatusSchema = z
  .object({
    totalAgents: z.number(),
    activeCount: z.number(),
    inactiveCount: z.number(),
    staleCount: z.number(),
    unreachableCount: z.number(),
    byRuntime: z.record(z.string(), z.number()),
    byProject: z.record(z.string(), z.number()),
  })
  .openapi('MeshStatus');

export type MeshStatus = z.infer<typeof MeshStatusSchema>;

/** Detailed agent inspection — full manifest + health + relay info. */
export const MeshInspectSchema = z
  .object({
    agent: AgentManifestSchema,
    health: AgentHealthSchema,
    relaySubject: z.string().nullable(),
  })
  .openapi('MeshInspect');

export type MeshInspect = z.infer<typeof MeshInspectSchema>;

/** Lifecycle event — emitted as Relay signals on registration, unregistration, health change. */
export const MeshLifecycleEventSchema = z
  .object({
    agentId: z.string(),
    agentName: z.string(),
    event: z.enum(['registered', 'unregistered', 'health_changed']),
    previousStatus: AgentHealthStatusSchema.optional(),
    currentStatus: AgentHealthStatusSchema.optional(),
    timestamp: z.string(),
  })
  .openapi('MeshLifecycleEvent');

export type MeshLifecycleEvent = z.infer<typeof MeshLifecycleEventSchema>;

/** Request body for POST /api/mesh/agents/:id/heartbeat */
export const HeartbeatRequestSchema = z
  .object({
    event: z.string().optional().default('heartbeat'),
  })
  .openapi('HeartbeatRequest');

export type HeartbeatRequest = z.infer<typeof HeartbeatRequestSchema>;

// === Transport-Level Discovery Types ===

/**
 * Progress counters emitted during a discovery scan.
 * Shared between the server-side scanner and transport-level events.
 */
export const ScanProgressSchema = z
  .object({
    scannedDirs: z.number().int().min(0),
    foundAgents: z.number().int().min(0),
  })
  .openapi('ScanProgress');

export type ScanProgress = z.infer<typeof ScanProgressSchema>;

/**
 * Lightweight representation of an agent that was auto-imported from an
 * existing `.dork/agent.json` during a discovery scan. Sent to the client
 * so the onboarding flow can show already-configured agents.
 */
export interface ExistingAgent {
  /** Absolute path to the agent's project directory. */
  path: string;
  /** Agent name from the manifest. */
  name: string;
  /** Agent runtime from the manifest. */
  runtime: AgentRuntime;
  /** Agent description from the manifest (may be empty). */
  description: string;
}

/**
 * Transport-level discovery scan event — discriminated union of all event types
 * surfaced to the client.
 */
export type TransportScanEvent =
  | { type: 'candidate'; data: DiscoveryCandidate }
  | { type: 'existing-agent'; data: ExistingAgent }
  | { type: 'progress'; data: ScanProgress }
  | { type: 'complete'; data: ScanProgress & { timedOut: boolean } }
  | { type: 'error'; data: { error: string } };

/** Options for a discovery scan request. */
export interface TransportScanOptions {
  /** Root directories to scan. Empty array defaults to boundary (home dir) on the server. */
  roots: string[];
  /** Maximum BFS depth (default: 5). */
  maxDepth?: number;
  /** Scan timeout in ms (default: 30000). */
  timeout?: number;
}
