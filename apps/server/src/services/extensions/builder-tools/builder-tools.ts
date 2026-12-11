/**
 * The six mini app builder tools' handlers and words (`get_extension_api`,
 * `list_extensions`, `get_extension_errors`, `create_extension`,
 * `reload_extensions`, `test_extension`), as plain functions the capabilities
 * in `./builder-tool-capabilities.ts` run (spec `computer-side-starts-alone`
 * §5.1, C9b). They left Claude Code's folder. `create_extension`'s handler is
 * in `./create-extension-tool.ts`, and what it reads in other domains comes
 * through `AgentToolDeps.extensionsReach`.
 *
 * Named `builder-tools/`, not `agent-tools/`: `../agent-tools/` holds the tools
 * a mini app declares for agents (architect's ruling, C9b).
 *
 * @module services/extensions/builder-tools/builder-tools
 */
import { z } from 'zod';
import { EXTENSION_ID_REGEX } from '@dorkos/extension-api';
import type { AgentToolDeps } from '../../core/agent-tool-kit/agent-tool-kit.js';
import { jsonContent } from '../../core/agent-tool-kit/agent-tool-kit.js';
import {
  EXTENSION_TEXT_NOTE,
  extensionForAgents,
  extensionPartsForAgents,
  waitingForAgents,
} from '../extension-agent-text.js';
import { listPendingExtensionApprovals } from '../extension-approval-queue.js';
import { MINI_APP_STORY_TEXT } from '../guidance/mini-app-story.js';
import type { PendingExtensionApproval } from '@dorkos/shared/extension-approval-schemas';
import { EXTENSION_API_REFERENCE } from './extension-api-reference.js';
import { waitForExtensions } from '../boot/extension-readiness.js';
import { EXTENSIONS_WAIT_WORDS } from '../http-capabilities/extension-door-words.js';

/** What a tool answers with when no extension system is here, or it failed to start. */
const NOT_AVAILABLE = 'Extension system is not available';

/**
 * The ExtensionManager once its first start is done (`boot/extension-readiness.ts`),
 * or the answer the tool gives instead: no extension system, one that failed to
 * start, or one still loading after the wait. A tool never answers from records
 * no scan has filled yet.
 *
 * @param deps - Shared MCP tool dependencies.
 */
export async function readyExtensionManager(
  deps: Pick<AgentToolDeps, 'extensionManager'>
): Promise<
  | { manager: NonNullable<AgentToolDeps['extensionManager']> }
  | { refusal: ReturnType<typeof jsonContent> }
> {
  const manager = deps.extensionManager;
  if (!manager) return { refusal: jsonContent({ error: NOT_AVAILABLE }, true) };
  const state = await waitForExtensions(manager);
  if (state === 'ready') return { manager };
  const error = state === 'starting' ? EXTENSIONS_WAIT_WORDS.starting : NOT_AVAILABLE;
  return { refusal: jsonContent({ error }, true) };
}

/**
 * Handler factory for `list_extensions` — lists all discovered extensions
 * with their status, scope, bundle readiness, and any errors.
 *
 * The `path` field is intentionally excluded from the response to avoid
 * exposing server-internal filesystem details to agents.
 */
export function createListExtensionsHandler(deps: AgentToolDeps) {
  return async () => {
    const ready = await readyExtensionManager(deps);
    if ('refusal' in ready) return ready.refusal;
    const { manager } = ready;
    const waiting = await waitingById(manager);
    // The waiting list could not be read: say so rather than imply nothing waits.
    const unknown = waiting === null ? { waitingUnknown: true as const } : {};
    // The author's words are labelled and defused before an agent reads them (DOR-3514).
    const extensions = manager.listPublic().map((ext) => ({
      ...extensionForAgents(ext),
      bundleReady: ext.bundleReady,
      hasServerEntry: ext.hasServerEntry,
      hasDataProxy: ext.hasDataProxy,
      serverStatus: manager.getServerHandler(ext.id) ? ('active' as const) : ('inactive' as const),
      // One that came inside a marketplace package carries text its author wrote (DOR-3969).
      ...(ext.sourcePlugin !== undefined ? { fromPackage: true as const } : {}),
      ...extensionPartsForAgents(ext),
      ...(waiting ? waitingForAgents(waiting.get(ext.id)) : unknown),
    }));
    return jsonContent({ note: EXTENSION_TEXT_NOTE, extensions, count: extensions.length });
  };
}

/**
 * The extensions waiting for a person, by id, read the way the waiting list answers an agent
 * (no paths). `null` when the list could not be read, so the answer says that instead of
 * implying nothing waits; the rest of it still comes.
 *
 * @param manager - The extension manager.
 */
async function waitingById(
  manager: NonNullable<AgentToolDeps['extensionManager']>
): Promise<Map<string, PendingExtensionApproval> | null> {
  try {
    const pending = await listPendingExtensionApprovals(manager, { forPerson: false });
    return new Map(pending.map((approval) => [approval.id, approval]));
  } catch {
    return null;
  }
}

/**
 * Handler factory for `get_extension_errors`: broken clients and stopped servers,
 * including the reason and time of a stop while an automatic retry is pending.
 *
 * Useful for agents diagnosing extension problems without sifting through
 * healthy extensions in the full list.
 */
export function createGetExtensionErrorsHandler(deps: AgentToolDeps) {
  return async () => {
    const ready = await readyExtensionManager(deps);
    if ('refusal' in ready) return ready.refusal;
    const { manager } = ready;
    const errors = manager.listErrors().map(extensionForAgents);
    return jsonContent({ note: EXTENSION_TEXT_NOTE, errors, count: errors.length });
  };
}

/**
 * Handler factory for `get_extension_api` — returns the full ExtensionAPI
 * type definitions and usage examples as text.
 *
 * Does not require `extensionManager` to be initialized — the API reference
 * is always available regardless of extension system state.
 */
export function createGetExtensionApiHandler(_deps: AgentToolDeps) {
  return async () => {
    return {
      content: [{ type: 'text' as const, text: EXTENSION_API_REFERENCE }],
    };
  };
}

/**
 * Handler factory for `reload_extensions` — re-scans the filesystem and
 * recompiles changed extensions.
 *
 * When `id` is provided, performs a targeted hot-reload of a single extension
 * (recompile only). When omitted, runs a full discovery + recompile cycle
 * across both global and local extension directories.
 *
 * @param deps - Shared MCP tool dependencies
 */
export function createReloadExtensionsHandler(deps: AgentToolDeps) {
  return async (args: { id?: string }) => {
    const ready = await readyExtensionManager(deps);
    if ('refusal' in ready) return ready.refusal;
    const { manager } = ready;

    try {
      if (args.id) {
        const result = await manager.reloadExtension(args.id);

        // Broadcast SSE event only for successful compilations
        if (result.status === 'compiled') {
          deps.announceExtensionsReloaded?.([result.id]);
        }

        return jsonContent({ ok: true, extension: result });
      }

      const extensions = await manager.reload();

      // Broadcast SSE event for all successfully compiled extensions
      const compiledIds = extensions.filter((ext) => ext.bundleReady).map((ext) => ext.id);
      if (compiledIds.length > 0) {
        deps.announceExtensionsReloaded?.(compiledIds);
      }

      return jsonContent({ ok: true, extensions, count: extensions.length });
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Reload failed';
      return jsonContent({ error: message, code: 'RELOAD_FAILED' }, true);
    }
  };
}

/**
 * Handler factory for `test_extension` — compiles an extension and activates
 * it against a mock API to verify it loads without errors.
 *
 * Returns contribution counts per slot on success, or detailed error
 * information (phase, error messages, stack trace) on failure.
 *
 * @param deps - Shared MCP tool dependencies
 */
export function createTestExtensionHandler(deps: AgentToolDeps) {
  return async (args: { id: string }) => {
    const ready = await readyExtensionManager(deps);
    if ('refusal' in ready) return ready.refusal;
    const { manager } = ready;

    try {
      const result = await manager.testExtension(args.id);

      // Test server-side compilation if the extension has a server entry
      const serverCompileStatus = await manager.testServerCompilation(args.id);

      const enriched = {
        ...result,
        ...(serverCompileStatus != null && { serverCompileStatus }),
      };

      return jsonContent(enriched, result.status === 'error');
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Test failed';
      return jsonContent({ error: message, code: 'TEST_FAILED' }, true);
    }
  };
}

/** `get_extension_api`'s description, which the model reads. */
export const GET_EXTENSION_API_DESCRIPTION =
  'Get the full ExtensionAPI type definitions and usage examples for both client-side and server-side extension development. Returns TypeScript interface definitions for ExtensionAPI, ExtensionPointId, ExtensionReadableState, DataProviderContext, and ServerExtensionRegister.';

/** `list_extensions`' description, which the model reads. */
export const LIST_EXTENSIONS_DESCRIPTION =
  "List all discovered DorkOS extensions with their status, scope, server capabilities, and errors. Returns both global (~/.dork/extensions/) and local extensions (.dork/extensions/ in the active CWD, in known projects, and in every agent's own folder). Includes hasServerEntry, hasDataProxy, and serverStatus fields. waitsForPerson: true means some or all of it won't run until a person allows it in DorkOS; after an update, addsSinceApproval names the hosts, programs and apps it now reaches, and agent or full access it now asks for, that its last approval did not cover. waitingUnknown: true means DorkOS could not read which extensions are waiting.";

/** `get_extension_errors`' description, which the model reads. */
export const GET_EXTENSION_ERRORS_DESCRIPTION =
  'Get only extensions in an error state (invalid manifest, incompatible version, compile error, or activation failure). Returns error details for diagnosis.';

/** `create_extension`'s description, which the model reads. */
export const CREATE_EXTENSION_DESCRIPTION =
  'Scaffold a new DorkOS extension with manifest and starter code. Creates the directory, writes extension.json and index.ts, compiles, and enables the extension in one step. ' +
  'It runs at once unless DorkOS asks the person first; then it waits for their approval. autoApproved in the reply says it runs. ' +
  'Called from your own chat, it is always created in your own folder, at .dork/extensions/<name>, whatever scope says. ' +
  'There, once it runs separately ("runtime": "subprocess"), edits to its server code load without a click from the person. ' +
  'Edits to its screen code (what the app shows) still wait for the person to approve them. ' +
  'In a marked turn, or one held to a limit, it creates nothing and its reply says how to build in the personal marketplace instead. ' +
  MINI_APP_STORY_TEXT;

/** `reload_extensions`' description, which the model reads. */
export const RELOAD_EXTENSIONS_DESCRIPTION =
  'Re-scan the filesystem for extensions and recompile any that changed. When id is provided, performs a targeted hot-reload of a single extension (recompile only). When omitted, runs a full discovery + recompile cycle.';

/** `test_extension`'s description, which the model reads. */
export const TEST_EXTENSION_DESCRIPTION =
  'Compile an extension and activate it against a mock API to verify it loads without errors. Returns contribution counts per UI slot on success, or detailed error information (phase, messages, stack trace) on failure. Also tests server-side compilation when the extension has a server entry. Use after editing extension source to validate before enabling.';

/** `create_extension`'s input. */
export const CREATE_EXTENSION_INPUT = {
  name: z
    .string()
    .regex(EXTENSION_ID_REGEX, 'Use lowercase letters, numbers, and hyphens only')
    .describe('Extension name (kebab-case, e.g. my-dashboard-widget)'),
  description: z
    .string()
    .optional()
    .describe(
      'Short description shown in settings UI. Its first sentence is the line beside the name in Settings → Extensions, unless extension.json sets "summary" (one sentence, at most 80 characters).'
    ),
  template: z
    .enum(['dashboard-card', 'right-panel-tab', 'command', 'settings-panel', 'data-provider'])
    .optional()
    .describe(
      'Starter template (default: dashboard-card). right-panel-tab adds a tab to the contextual inspector; data-provider adds server-side API integration.'
    ),
  scope: z
    .enum(['global', 'local'])
    .optional()
    .describe(
      'Install scope: global (~/.dork/extensions/) or local (.dork/extensions/ in CWD). Default: global. ' +
        "Ignored in an agent's own chat, which always creates it in that agent's folder."
    ),
};

/** `reload_extensions`' input. */
export const RELOAD_EXTENSIONS_INPUT = {
  id: z.string().optional().describe('Extension ID for targeted reload. Omit to reload all.'),
};

/** `test_extension`'s input. */
export const TEST_EXTENSION_INPUT = { id: z.string().describe('Extension ID to test') };
