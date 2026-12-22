/**
 * The six mini app builder tools as capabilities (spec
 * `computer-side-starts-alone` §5.1, C9b): `get_extension_api`,
 * `list_extensions`, `get_extension_errors`, `create_extension`,
 * `reload_extensions` and `test_extension` left the hand gate and Claude Code's
 * folder, and the registry now gates them on both MCP servers.
 *
 * What a person or an agent sees does not change:
 *
 * - **Names, words and inputs.** Each keeps its MCP tool name, description and
 *   input; an unknown argument is still dropped, and the search hint still
 *   comes from the description. `get_extension_api` still answers its
 *   reference as plain text.
 * - **The gate.** Each is gated by its old tool name (`gateActionId`), so a
 *   stored setting, an approval, the card, `HUB_OWNED_ACTIONS`, the
 *   outside-words read, the Claude session's own allow lists and the audit
 *   name keep that id. Tiers, areas and card fields are the hand table's rows.
 * - **The local token.** `get_extension_api` still answers without it on the
 *   login-off `/mcp` server (`readOnlyCarveOut`); `list_extensions` and
 *   `get_extension_errors` need it (`GUARDED_READ_ONLY_TOOL_NAMES`).
 * - **Who creates what.** `create_extension` reads who is creating it from the
 *   call the registry verified: in a session, its agent and the turn's live
 *   facts (`sessionTurnFacts`, set only by the in-session server); anywhere
 *   else nobody, so nothing it creates there is approved without a person.
 * - **Where they run.** Everywhere: the extension system has no switch, so
 *   nothing is required. With no extension manager (a failed start) each answers
 *   that the extension system is not available, as the external copy did.
 * - **Who is offered them.** Claude Code's in-session server, the external
 *   `/mcp` server, and Codex, OpenCode and Doe through the loopback tools port
 *   (C12k). A native turn carries no live facts, so `create_extension` reads it
 *   as not Full and held: it never writes the agent's own folder there and
 *   answers with the personal marketplace route instead.
 *
 * @module services/extensions/builder-tools/builder-tool-capabilities
 */
import { z } from 'zod';
import {
  CapabilityTextResult,
  CapabilityToolError,
  defineCapability,
  unwrapMcpEnvelope,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/registry.js';
import {
  CREATE_EXTENSION_DESCRIPTION,
  CREATE_EXTENSION_INPUT,
  createGetExtensionApiHandler,
  createGetExtensionErrorsHandler,
  createListExtensionsHandler,
  createReloadExtensionsHandler,
  createTestExtensionHandler,
  GET_EXTENSION_API_DESCRIPTION,
  GET_EXTENSION_ERRORS_DESCRIPTION,
  LIST_EXTENSIONS_DESCRIPTION,
  RELOAD_EXTENSIONS_DESCRIPTION,
  RELOAD_EXTENSIONS_INPUT,
  TEST_EXTENSION_DESCRIPTION,
  TEST_EXTENSION_INPUT,
} from './builder-tools.js';
import {
  createCreateExtensionHandler,
  type ExtensionCreatorResolver,
} from './create-extension-tool.js';

import { EXTENSION_BUILDER_TOOL_NAMES } from '../../core/tool-names/tool-names.js';

/** The six tools' MCP names (kernel, C12k). */
export { EXTENSION_BUILDER_TOOL_NAMES };

type BuilderTool = (typeof EXTENSION_BUILDER_TOOL_NAMES)[number];

/** What a call answers when the registry was composed without the tool deps. */
const NOTHING_WIRED = 'The DorkOS tools are still starting on this server.';

/** Why the three reads have no area a person can switch off, as their hand rows said. */
const ALWAYS_ON = 'always on';

/**
 * Who is creating a mini app: on the in-session server, the session and its verified agent,
 * and the turn's live facts; on any other surface, nobody, so the create keeps every approval.
 * The turn's marks are read by the handler through the reach, the way the tasks tools read
 * them: by the session when there is one, wide by the verified agent when there is none; with
 * neither known the turn counts as an outsider's (Security on C9b-7).
 *
 * @param context - What the registry verified about this call.
 */
function creatorOf(context: CapabilityHandlerContext): ExtensionCreatorResolver | undefined {
  if (context.mcpServer !== 'in-session') return undefined;
  const { sessionId, identity, agentIdentityPresented, sessionTurnFacts } = context;
  return () => ({
    ...(sessionId ? { sessionId } : {}),
    ...(identity ? { agentPath: identity.agentPath } : {}),
    // Presented but not verified: never trusted with a folder, never approves (C9b-7).
    ...(agentIdentityPresented === true && !identity ? { unverified: true, outsider: true } : {}),
    // Absent facts read as not Full and held, never as more (Security S2).
    ...(sessionTurnFacts?.chosenFull === true ? { chosenFull: true } : {}),
    ...(sessionTurnFacts && !sessionTurnFacts.ceilinged ? {} : { ceilinged: true }),
    ...(sessionId || identity ? {} : { outsider: true }),
  });
}

/** Each tool's handler, built for one call. */
const HANDLERS: Record<
  BuilderTool,
  (
    deps: NonNullable<CapabilityDeps['operatorDeps']>,
    context: CapabilityHandlerContext
  ) => (input: never) => Promise<{ content: { type: 'text'; text: string }[]; isError?: boolean }>
> = {
  get_extension_api: (deps) => createGetExtensionApiHandler(deps),
  list_extensions: (deps) => createListExtensionsHandler(deps),
  get_extension_errors: (deps) => createGetExtensionErrorsHandler(deps),
  create_extension: (deps, context) => createCreateExtensionHandler(deps, creatorOf(context)),
  reload_extensions: (deps) => createReloadExtensionsHandler(deps),
  test_extension: (deps) => createTestExtensionHandler(deps),
};

/**
 * Run one tool's handler for one call and hand back its plain payload, or throw its
 * refusal as a {@link CapabilityToolError} so the wire envelope is the same.
 * `get_extension_api` answers plain text, kept as text.
 *
 * @param deps - The registry's dependency bag.
 * @param name - The tool's MCP name.
 * @param input - The parsed input.
 * @param context - Who the registry verified is calling.
 */
async function runTool(
  deps: CapabilityDeps,
  name: BuilderTool,
  input: unknown,
  context: CapabilityHandlerContext
): Promise<unknown> {
  const tools = deps.operatorDeps;
  if (!tools) throw new CapabilityToolError({ error: NOTHING_WIRED });
  const result = await HANDLERS[name](tools, context)(input as never);
  if (name === 'get_extension_api' && !result.isError) {
    return new CapabilityTextResult(result.content[0]!.text);
  }
  return unwrapMcpEnvelope(result);
}

/** The MCP surface every moved tool shares: its old name, both servers, its old input rules. */
function surfaceOf(
  toolName: BuilderTool,
  idempotentHint: boolean,
  extra: { readOnlyCarveOut?: true } = {}
) {
  return {
    toolName,
    servers: ['in-session' as const, 'external' as const],
    unknownArguments: 'drop' as const,
    searchHintFrom: 'description' as const,
    annotations: { idempotentHint },
    ...extra,
  };
}

/** The one read that stays tokenless on the login-off `/mcp` server, as the legacy list had it. */
const TOKENLESS = { readOnlyCarveOut: true } as const;

/** The mini app builder tools agents call, on the in-session and external MCP servers. */
export const extensionBuilderToolsDomain: CapabilityDomain = {
  name: 'extensions',
  capabilities: [
    defineCapability({
      id: 'extensions.get_extension_api',
      gateActionId: 'get_extension_api',
      title: 'Read the extension API reference',
      description: GET_EXTENSION_API_DESCRIPTION,
      tier: 'observe',
      area: null,
      areaNote: ALWAYS_ON,
      auditAction: 'mcp.get_extension_api',
      input: z.object({}),
      output: z.unknown(),
      surfaces: { mcp: surfaceOf('get_extension_api', true, TOKENLESS) },
      invoke: (deps, input, context) => runTool(deps, 'get_extension_api', input, context),
    }),
    defineCapability({
      id: 'extensions.list_extensions',
      gateActionId: 'list_extensions',
      title: 'List extensions',
      description: LIST_EXTENSIONS_DESCRIPTION,
      tier: 'observe',
      area: null,
      areaNote: ALWAYS_ON,
      auditAction: 'mcp.list_extensions',
      input: z.object({}),
      output: z.unknown(),
      // Needs the local token on the login-off `/mcp` server (`GUARDED_READ_ONLY_TOOL_NAMES`).
      surfaces: { mcp: surfaceOf('list_extensions', true) },
      invoke: (deps, input, context) => runTool(deps, 'list_extensions', input, context),
    }),
    defineCapability({
      id: 'extensions.get_extension_errors',
      gateActionId: 'get_extension_errors',
      title: 'Read extension errors',
      description: GET_EXTENSION_ERRORS_DESCRIPTION,
      tier: 'observe',
      area: null,
      areaNote: ALWAYS_ON,
      auditAction: 'mcp.get_extension_errors',
      input: z.object({}),
      output: z.unknown(),
      // Needs the local token on the login-off `/mcp` server (`GUARDED_READ_ONLY_TOOL_NAMES`).
      surfaces: { mcp: surfaceOf('get_extension_errors', true) },
      invoke: (deps, input, context) => runTool(deps, 'get_extension_errors', input, context),
    }),
    defineCapability({
      id: 'extensions.create_extension',
      gateActionId: 'create_extension',
      // Cannot clobber: the scaffolder throws when the directory already exists.
      title: 'Scaffold a new extension',
      description: CREATE_EXTENSION_DESCRIPTION,
      tier: 'act',
      area: 'packages',
      approvalDisplayFields: ['name', 'scope'],
      auditAction: 'mcp.create_extension',
      input: z.object(CREATE_EXTENSION_INPUT),
      output: z.unknown(),
      surfaces: { mcp: surfaceOf('create_extension', false) },
      invoke: (deps, input, context) => runTool(deps, 'create_extension', input, context),
    }),
    defineCapability({
      id: 'extensions.reload_extensions',
      gateActionId: 'reload_extensions',
      title: 'Reload extensions',
      description: RELOAD_EXTENSIONS_DESCRIPTION,
      tier: 'act',
      area: 'packages',
      // The card names the extension as `extension`, not a bare `id` (the capability conformance
      // rule for an opaque id; the hand row showed `id`), or says it reaches every one.
      approvalView: (input) => ({
        extension: (input as { id?: string }).id ?? 'every extension',
      }),
      approvalDisplayFields: ['extension'],
      auditAction: 'mcp.reload_extensions',
      input: z.object(RELOAD_EXTENSIONS_INPUT),
      output: z.unknown(),
      surfaces: { mcp: surfaceOf('reload_extensions', true) },
      invoke: (deps, input, context) => runTool(deps, 'reload_extensions', input, context),
    }),
    defineCapability({
      id: 'extensions.test_extension',
      gateActionId: 'test_extension',
      title: 'Compile and test an extension',
      description: TEST_EXTENSION_DESCRIPTION,
      tier: 'act',
      area: 'packages',
      approvalView: (input) => ({ extension: (input as { id?: string }).id }),
      approvalDisplayFields: ['extension'],
      auditAction: 'mcp.test_extension',
      input: z.object(TEST_EXTENSION_INPUT),
      output: z.unknown(),
      surfaces: { mcp: surfaceOf('test_extension', true) },
      invoke: (deps, input, context) => runTool(deps, 'test_extension', input, context),
    }),
  ],
};
