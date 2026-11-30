/**
 * What `GET /api/capabilities` answers for each runtime (`capabilities.get`,
 * `runtime-menu-capabilities.ts`): the schema the hand route's OpenAPI entry
 * declared, moved here with it, word for word.
 *
 * @module services/core/runtime-doors/runtime-capabilities-schema
 */
import { z } from 'zod';
import { RUNTIME_CREDITS_PROTOCOLS } from '@dorkos/shared/agent-runtime';

/** One permission mode a runtime offers. */
const PermissionModeDescriptorSchema = z.object({
  id: z.string().describe('Runtime-specific permission-mode identifier.'),
  label: z.string().describe('Display label for UI pickers.'),
  description: z
    .string()
    .optional()
    .describe('Optional helper copy shown beneath the label in rich pickers.'),
  stop: z
    .enum(['ask', 'act', 'autonomy'])
    .describe(
      'Which of the three fixed dial positions this mode belongs to: `ask` (stop before ' +
        'changing anything), `act` (work on, stop for the risky parts), `autonomy` (never stop). ' +
        'Clients render the position; they never invent a fourth or rename one.'
    ),
  promise: z
    .string()
    .describe(
      'One plain sentence about what happens under this mode, shown verbatim as the caption ' +
        'beneath the picker. Product copy — the consequence, not the mechanism.'
    ),
  asks: z
    .enum(['always', 'when-risky', 'never'])
    .describe(
      'How often this mode stops to ask the person, as the runtime measures its own behavior. ' +
        'Where it disagrees with `stop`’s canonical expectation (`ask`→always, `act`→when-risky, ' +
        '`autonomy`→never) the surface says so out loud rather than hiding the difference.'
    ),
  reach: z
    .enum(['read', 'edit', 'workspace', 'everything'])
    .describe(
      'How far this mode’s actions can reach, whether or not it asks first: `read` (nothing ' +
        'changes), `edit` (project files), `workspace` (files and commands inside the project), ' +
        '`everything` (no sandbox — the whole machine and the network). With `asks`, decides how ' +
        'loudly a client marks the mode: never-asking plus everything-reaching is the one ' +
        'combination that earns red.'
    ),
  axis: z
    .enum(['trust', 'working'])
    .optional()
    .describe(
      'Which question this mode answers: `trust` (how much the agent may do before it checks with you — ' +
        'the modes the three dial positions select between) or `working` (how it goes about the ' +
        'work, whatever the trust level, e.g. Claude’s `plan`). **Absent means `trust`**, so a ' +
        'runtime that says nothing gets the common answer and keeps its place on the dial. ' +
        'Declare `working` only for a mode that is not a point on the trust axis at all.'
    ),
  native: z
    .string()
    .optional()
    .describe(
      'The runtime’s own name for this mode when it differs from `id` — e.g. Codex’s ' +
        '`workspace-write`. Shown in detail views; absent when the id is the native name.'
    ),
});

/** One runtime's capabilities, as the runtime declares them. */
export const RuntimeCapabilitiesSchema = z.object({
  type: z.string().describe('Runtime identifier, e.g. claude-code'),
  supportsToolApproval: z.boolean(),
  supportsCostTracking: z.boolean(),
  supportsResume: z.boolean(),
  supportsMcp: z.boolean(),
  supportsManagedMcpServers: z
    .boolean()
    .describe(
      'Whether DorkOS can inject the agent’s own managed MCP servers into its sessions (distinct from the in-process DorkOS tool server, `supportsMcp`).'
    ),
  supportsQuestionPrompt: z.boolean(),
  supportsPlugins: z.boolean().describe('Whether this runtime can load plugins.'),
  supportsAccounts: z
    .boolean()
    .describe(
      'Whether this runtime can run sessions on more than one registered billing account. The account chip, dots and badge show only when this is true and two or more accounts are registered.'
    ),
  credits: z
    .object({
      protocol: z.enum(RUNTIME_CREDITS_PROTOCOLS),
      scope: z
        .enum(['conversation', 'runtime'])
        .describe(
          'What a change of the credits choice reaches: `conversation` — new conversations follow it and one already going stays on what it started on; `runtime` — the whole runtime moves, so a switch is refused while it is in the middle of a reply.'
        ),
      caveat: z
        .string()
        .optional()
        .describe(
          'What a person does not get on credits that they would on their own sign-in, as one sentence shown beside the choice. Absent when nothing is missing.'
        ),
    })
    .optional()
    .describe(
      'Whether this runtime can run a turn on DorkOS credits, the request format it speaks to the credits endpoint, and what a change of the choice reaches (ADRs 261001-000811, 261002-221210). Absent means no: the server hands a credits token only to a runtime that declares this, and offers it only while the endpoint serves its format.'
    ),
  permissionModes: z
    .object({
      supported: z.boolean(),
      default: z
        .string()
        .optional()
        .describe(
          'Mode id used when a session has no stored preference. Always one of `values[].id`. Absent when the runtime declares none.'
        ),
      values: z.array(PermissionModeDescriptorSchema),
    })
    .describe(
      'Structured permission-mode capability. `supported: false, values: []` means no picker is shown.'
    ),
  settings: z
    .object({
      configSection: z
        .string()
        .nullable()
        .describe(
          'Key of this runtime’s section under `runtimes.*` in user config (`claudeCode`, `codex`, `opencode`). `null` when the runtime has no config section, in which case it never appears in `executionDefaults.perRuntime`.'
        ),
      supportsEffort: z
        .boolean()
        .describe(
          'Whether this runtime takes a reasoning-effort setting at all. Per-model support is a separate, catalog-level fact on `ModelOption.supportsEffort`.'
        ),
      sections: z
        .array(z.object({ kind: z.string() }))
        .describe(
          'Ordered bespoke settings sections the runtime declares, by renderer kind (`claude-accounts`, `opencode-power-source`). Unknown kinds render nothing.'
        ),
    })
    .describe(
      'Static settings declaration: which config section holds this runtime’s defaults, whether it takes effort, and which bespoke sections its settings card renders.'
    ),
  features: z
    .record(z.string(), z.unknown())
    .describe('Runtime-specific extension point; see ADR 0256.'),
});
