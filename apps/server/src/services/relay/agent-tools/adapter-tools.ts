/**
 * The four chat-connection tools' handlers, words and escalator
 * (`relay_list_adapters`, `relay_enable_adapter`, `relay_disable_adapter`,
 * `relay_reload_adapters`), as plain definitions the capabilities in
 * `./relay-settings-capabilities.ts` run (spec `computer-side-starts-alone`
 * §5.1, C9b). They left Claude Code's folder: no Claude SDK `tool()` here, and
 * what they read in other domains comes through `AgentToolDeps.relayReach`.
 *
 * @module services/relay/agent-tools/adapter-tools
 */
import { z } from 'zod';
import type { AgentToolDeps } from '../../core/agent-tool-kit/agent-tool-kit.js';
import { jsonContent } from '../../core/agent-tool-kit/agent-tool-kit.js';
import type {
  ToolCallEscalation,
  ToolCallEscalatorCall,
} from '../../core/capabilities/tool-call-escalation.js';
import type { AdapterManager } from '../adapter-manager.js';
import { relayReachOf } from './relay-tool-reach.js';

/**
 * Guard that returns an error response when the adapter manager is not available.
 *
 * @param deps - Shared MCP tool dependencies.
 */
function requireAdapterManager(deps: AgentToolDeps) {
  if (!deps.adapterManager) {
    return jsonContent({ error: 'Chat connections are off', code: 'ADAPTERS_DISABLED' }, true);
  }
  return null;
}

/**
 * List every chat connection with its status.
 *
 * @param deps - Shared MCP tool dependencies.
 */
function createRelayListAdaptersHandler(deps: AgentToolDeps) {
  return async () => {
    const err = requireAdapterManager(deps);
    if (err) return err;
    const adapters = deps.adapterManager!.listAdapters();
    return jsonContent({ adapters, count: adapters.length });
  };
}

/** Whether `id` names a chat connection that is configured and switched off. */
function isOff(manager: AdapterManager, id: unknown): id is string {
  return typeof id === 'string' && manager.getAdapter(id)?.config.enabled === false;
}

/**
 * Turn a chat connection on. One that is off comes back on only on a person's
 * yes on this exact call (Security S7 on DOR-4355 M3).
 *
 * @param deps - Shared MCP tool dependencies.
 */
function createRelayEnableAdapterHandler(deps: AgentToolDeps) {
  return async (args: { id: string }) => {
    const err = requireAdapterManager(deps);
    if (err) return err;
    if (isOff(deps.adapterManager!, args.id)) {
      // Unwired, nothing could have been decided on a card: refused, as without one.
      const grant = deps.relayReach ? relayReachOf(deps).escalatedGrantFor(args) : undefined;
      if (grant?.via !== 'card') {
        return jsonContent(
          {
            error:
              'Turning a chat connection back on needs a person’s yes on a card, and a turn that read words from outside your team can’t ask for one.',
            code: 'ENABLE_NEEDS_YES',
          },
          true
        );
      }
    }
    try {
      await deps.adapterManager!.enable(args.id);
      return jsonContent({ ok: true, id: args.id, action: 'enabled' });
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Enable failed';
      return jsonContent({ error: message, code: 'ENABLE_FAILED' }, true);
    }
  };
}

/**
 * Turn a chat connection off.
 *
 * @param deps - Shared MCP tool dependencies.
 */
function createRelayDisableAdapterHandler(deps: AgentToolDeps) {
  return async (args: { id: string }) => {
    const err = requireAdapterManager(deps);
    if (err) return err;
    try {
      await deps.adapterManager!.disable(args.id);
      return jsonContent({ ok: true, id: args.id, action: 'disabled' });
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Disable failed';
      return jsonContent({ error: message, code: 'DISABLE_FAILED' }, true);
    }
  };
}

/**
 * Reload chat connection settings from disk.
 *
 * @param deps - Shared MCP tool dependencies.
 */
function createRelayReloadAdaptersHandler(deps: AgentToolDeps) {
  return async () => {
    const err = requireAdapterManager(deps);
    if (err) return err;
    try {
      await deps.adapterManager!.reload();
      const adapters = deps.adapterManager!.listAdapters();
      return jsonContent({ ok: true, adapterCount: adapters.length });
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Reload failed';
      return jsonContent({ error: message, code: 'RELOAD_FAILED' }, true);
    }
  };
}

/**
 * Decide turning a chat connection back on as its own action (DOR-4355 M3 S7):
 * a connection that is off asks a person, whatever the agent's setting for the
 * tool, and names it on the card. A turn that read words from outside the team
 * cannot ask, so the call is let through to the handler, which refuses it
 * without a card's yes. Turning on one that is already on decides as the tool.
 * Unwired, it decides nothing, and the handler refuses.
 *
 * @param deps - Shared MCP tool dependencies.
 * @param call - The call, as the registry asks it.
 */
export async function escalateEnableAdapter(
  deps: AgentToolDeps | undefined,
  call: ToolCallEscalatorCall
): Promise<ToolCallEscalation | null> {
  const manager = deps?.adapterManager;
  if (!manager || !deps.relayReach) return null;
  const reach = relayReachOf(deps);
  const id = (call.input as { id?: unknown } | undefined)?.id;
  if (!isOff(manager, id)) return null;
  const area = call.permission?.area ?? 'connections';
  if (reach.readOutside(reach.gateCallerOf(call.context))) {
    return {
      action: call.action,
      permission: { area, state: 'allowed', source: 'floor', layer: 'floor' },
    };
  }
  return {
    action: call.action,
    permission:
      call.permission?.state === 'blocked'
        ? call.permission
        : { area, state: 'ask', source: 'always-asks', layer: 'floor' },
    change: `Turn the chat connection “${manager.resolveAdapterName(id)}” back on, so its people can reach your agents again.`,
  };
}

/** `relay_list_adapters`' description, which the model reads. */
export const LIST_ADAPTERS_DESCRIPTION =
  'List every chat connection with its status (connected, disconnected, error).';
/** `relay_enable_adapter`'s description, which the model reads. */
export const ENABLE_ADAPTER_DESCRIPTION =
  'Turn on a chat connection by ID. Starts the adapter and persists the change to config.';
/** `relay_disable_adapter`'s description, which the model reads. */
export const DISABLE_ADAPTER_DESCRIPTION =
  'Turn off a chat connection by ID. Stops the adapter and persists the change to config.';
/** `relay_reload_adapters`' description, which the model reads. */
export const RELOAD_ADAPTERS_DESCRIPTION =
  'Reload chat connection settings from disk. Hot-reloads adapter state without server restart.';

/** `relay_enable_adapter`'s input. */
export const ENABLE_ADAPTER_INPUT = { id: z.string().describe('Adapter ID to enable') };
/** `relay_disable_adapter`'s input. */
export const DISABLE_ADAPTER_INPUT = { id: z.string().describe('Adapter ID to disable') };

/** What a chat-connection handler answers: JSON text, flagged on failure. */
type AdapterToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean };

/** One chat-connection tool as a plain definition: its name, words, raw input shape and handler. */
interface AdapterToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: z.ZodRawShape;
  readonly handler: (args: never) => Promise<AdapterToolResult>;
}

/**
 * The chat-connection tool definitions, the single source for both MCP servers.
 *
 * @param deps - Shared MCP tool dependencies.
 */
export function adapterToolDefinitions(deps: AgentToolDeps): AdapterToolDefinition[] {
  const define = <A>(
    name: string,
    description: string,
    inputSchema: z.ZodRawShape,
    handler: (args: A) => Promise<AdapterToolResult>
  ): AdapterToolDefinition => ({ name, description, inputSchema, handler: handler as never });
  return [
    define(
      'relay_list_adapters',
      LIST_ADAPTERS_DESCRIPTION,
      {},
      createRelayListAdaptersHandler(deps)
    ),
    define(
      'relay_enable_adapter',
      ENABLE_ADAPTER_DESCRIPTION,
      ENABLE_ADAPTER_INPUT,
      createRelayEnableAdapterHandler(deps)
    ),
    define(
      'relay_disable_adapter',
      DISABLE_ADAPTER_DESCRIPTION,
      DISABLE_ADAPTER_INPUT,
      createRelayDisableAdapterHandler(deps)
    ),
    define(
      'relay_reload_adapters',
      RELOAD_ADAPTERS_DESCRIPTION,
      {},
      createRelayReloadAdaptersHandler(deps)
    ),
  ];
}
