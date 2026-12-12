/**
 * Where the runtime menus on the capability mount read
 * (`services/core/runtime-doors/runtime-menu-capabilities.ts`, DOR-4978): the
 * same registry and credits menu the hand routes called, wired in at boot so
 * the front-door module imports no runtime code.
 *
 * @module startup/steps/capability-wiring/runtime-menu-reader
 */
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import { CREDITS_ACCOUNT_ID } from '@dorkos/shared/account-usage';
import type { ModelOption } from '@dorkos/shared/types';
import type {
  CommandsAsker,
  RuntimeMenuReader,
} from '../../../services/core/runtime-doors/runtime-menu-capabilities.js';
import { firstSendBar, type PersonRefusal } from '../../../lib/http/person-bar.js';
import { personChatOwnerKey } from '../../../services/core/runtime-seam/session-location-store.js';
import {
  commandChatScope,
  type CommandChatDeps,
  type CommandScopeCaller,
} from './command-chat-scope.js';
import { COMPUTER_READ_SENTENCES as SAYS } from '../../../services/core/runtime-doors/runtime-read-refusals.js';
import { boundaryToolError } from '../../../services/core/directory/path-refusal.js';
import { CapabilityToolError } from '../../../services/core/capabilities/capability-definition.js';
import { runtimeRegistry } from '../../../services/core/runtime-registry.js';
import { sessionAgentById } from '../../../services/core/agent-identity/session-agent.js';
import { creditsCapabilitiesFor } from '../../../services/core/cloud/credits-protocols.js';
import { creditsMenuFor } from '../../../services/core/cloud/credits-models.js';
import { sessionRunsOnCredits } from '../../../services/core/cloud/credits-model-gate.js';
import { validateBoundary } from '../../../lib/boundary.js';
import { logger } from '../../../lib/logger.js';

/**
 * A runtime that picks its own credits model when nothing is configured
 * (DorkOS, ADR 261010-143211). Structural, like `sessionRunsOnCredits`: `null`
 * means the shared credits menu applies.
 */
interface PicksCreditsModel {
  autoCreditsModels(sessionId?: string): Promise<ModelOption[] | null>;
}

/** Whether this runtime may answer its own credits menu. */
function picksCreditsModel(runtime: unknown): runtime is PicksCreditsModel {
  return (
    typeof runtime === 'object' &&
    runtime !== null &&
    typeof (runtime as PicksCreditsModel).autoCreditsModels === 'function'
  );
}

/** A query value, or `undefined` when it is empty. */
function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value === '' ? undefined : value;
}

/** The refusal for a runtime name no runtime here answers to. */
function unknownRuntime(): CapabilityToolError {
  return new CapabilityToolError({ code: 'RUNTIME_NOT_HERE', error: SAYS.unknownRuntime });
}

/** The refusal for a command list that failed on DorkOS's side; the cause goes to the log. */
function commandsFailed(err: unknown, context: Record<string, unknown>): CapabilityToolError {
  logger.error('[commands] GET / failed', { err, ...context });
  return new CapabilityToolError({ code: 'COMMANDS_LIST_FAILED', error: SAYS.commandsFailed });
}

/**
 * The models for the resolved runtime, as `GET /api/models` always answered.
 *
 * Resolution: an explicit `runtime` (the not-yet-started-session path), else
 * the runtime owning `sessionId`, else the default runtime (cold discovery:
 * onboarding, first run). On DorkOS credits the menu is the service's, once it
 * says which protocols its models are on (DOR-2636); a runtime that picks its
 * own credits model answers its own list. With no session and no `account`,
 * the answer is the runtime's own catalog.
 */
const models: RuntimeMenuReader['models'] = async (query) => {
  const runtimeParam = nonEmpty(query.runtime);
  const sessionId = nonEmpty(query.sessionId);
  const account = nonEmpty(query.account);
  const cwd = nonEmpty(query.cwd);

  let runtime: AgentRuntime;
  if (runtimeParam !== undefined) {
    if (!runtimeRegistry.has(runtimeParam)) throw unknownRuntime();
    runtime = runtimeRegistry.get(runtimeParam);
  } else if (sessionId) {
    runtime = await runtimeRegistry.resolveForSession(sessionId);
  } else {
    // A server with no runtime registered (a hub) has no models to offer.
    if (!runtimeRegistry.has(runtimeRegistry.getDefaultType())) return [];
    runtime = runtimeRegistry.getDefault();
  }

  const onCredits = sessionId
    ? await sessionRunsOnCredits(runtime, sessionId, { accountHint: account, cwd })
    : account === CREDITS_ACCOUNT_ID && runtime.getCapabilities().credits !== undefined;
  if (onCredits) {
    const picked = picksCreditsModel(runtime) ? await runtime.autoCreditsModels(sessionId) : null;
    if (picked) return picked;
    const menu = await creditsMenuFor(creditsCapabilitiesFor(runtime, sessionId));
    if (menu.kind === 'filtered') return menu.models;
    // The service says nothing about protocols: the runtime's own menu, as before.
  }
  return runtime.getSupportedModels(sessionId);
};

/**
 * The caller the commands scope reads, from the mount's request facts and
 * caller (DOR-4440, ADR 261125-114705 amendment 15). Each fact counts only
 * when it is exactly `true`; with no request facts (MCP, in-session) there is
 * no caller, so no installed commands.
 *
 * @param asker - The mount's request facts and caller.
 * @internal Exported for testing.
 */
export function commandScopeCallerOfAsker(asker: CommandsAsker): CommandScopeCaller | undefined {
  const request = asker.request;
  if (!request) return undefined;
  const caller = asker.caller;
  return {
    // The agent bar implies a person caller; both must hold, so the owner key is the person's.
    clearsAgentBar: request.clearsAgentBar === true && caller?.kind === 'person',
    // The person half is the agent bar: only a caller that clears it reaches this.
    firstSendBar: () =>
      firstSendBar({
        markedCrossSite: () => request.markedCrossSite,
        trustedOrigin: () => request.trustedOrigin,
        sessionWhereRequired: () => request.clearsAgentBar,
        trustedCaller: () => request.clearsAgentBar,
      }),
    ownerKey: () =>
      personChatOwnerKey(caller?.kind === 'person' ? (caller.accountId ?? null) : null),
  };
}

/** A scope's refusal, as the commands list's own tool codes say it. */
function scopeRefused(refusal: PersonRefusal): CapabilityToolError {
  // Only a caller that clears the agent bar is refused, so only the bar's
  // cross-site and `Origin` words, or the chat's own not-found, reach here.
  return refusal.body.code === 'session_not_found'
    ? new CapabilityToolError({ code: 'COMMANDS_CHAT_NOT_FOUND', error: SAYS.chatNotFound })
    : new CapabilityToolError({ code: 'COMMANDS_PERSON_ONLY', error: SAYS.personCrossSite });
}

/**
 * The commands reader. The runtime and folder `GET /api/commands` reads for,
 * in the hand route's order: the folder's boundary first, then the runtime.
 * With a `sessionId`, the session's agent is read from what the server
 * recorded for it, never from the request (DOR-5250). A person's own chat
 * resolves its runtime and folder as its first Send would
 * (`command-chat-scope.ts`); a runtime that runs installed package commands
 * lists them only for that independently known folder, never for a folder the
 * request names (DOR-4440).
 *
 * @param deps - The person's chat sources, Mesh and the room binding port.
 */
function commandsReader(deps: () => CommandChatDeps): RuntimeMenuReader['commands'] {
  return async (query, asker) => {
    const { runtime: runtimeParam, sessionId } = query;
    try {
      const validatedCwd = query.cwd ? await validateBoundary(query.cwd) : undefined;
      if (runtimeParam !== undefined && !runtimeRegistry.has(runtimeParam)) throw unknownRuntime();
      const scope = sessionId
        ? await commandChatScope(
            deps(),
            commandScopeCallerOfAsker(asker),
            sessionId,
            validatedCwd,
            runtimeParam
          )
        : undefined;
      if (scope?.refusal) throw scopeRefused(scope.refusal);
      let runtime: AgentRuntime;
      if (scope?.runtime) {
        runtime = scope.runtime;
      } else if (runtimeParam !== undefined) {
        runtime = runtimeRegistry.get(runtimeParam);
      } else if (sessionId) {
        runtime = await runtimeRegistry.resolveForSession(sessionId);
      } else {
        if (!runtimeRegistry.has(runtimeRegistry.getDefaultType())) return null;
        runtime = runtimeRegistry.getDefault();
      }
      // A failed read lists the folder's commands alone rather than none.
      const agentPath = sessionId
        ? await sessionAgentById(sessionId).catch(() => undefined)
        : undefined;
      // Installed package commands come only from the person's own known folder.
      const cwd = runtime.resolvePackageCommand ? scope?.directory : validatedCwd;
      return {
        // Bound to what it was read for, so a cursor from another folder, chat or
        // runtime is refused rather than read as a place in this one.
        list: `commands:${runtime.type}:${cwd ?? ''}:${sessionId ?? ''}`,
        read: async () => {
          try {
            const { commands: found, lastScanned } = await runtime.getCommands(
              query.refresh === 'true',
              cwd,
              agentPath
            );
            return { commands: found, lastScanned };
          } catch (err) {
            throw commandsFailed(err, { cwd: query.cwd, sessionId });
          }
        },
      };
    } catch (err) {
      if (err instanceof CapabilityToolError) throw err;
      throw boundaryToolError(err) ?? commandsFailed(err, { cwd: query.cwd, sessionId });
    }
  };
}

/**
 * The reader the running server serves the runtime menus from.
 *
 * @param deps - The person's chat sources, Mesh and the room binding port, read
 *   at call time; without them no chat lists installed package commands.
 * @returns The reader.
 */
export function runtimeMenuReader(deps: () => CommandChatDeps = () => ({})): RuntimeMenuReader {
  return {
    capabilities: () => ({
      capabilities: runtimeRegistry.getAllCapabilities(),
      defaultRuntime: runtimeRegistry.getDefaultType(),
    }),
    models,
    commands: commandsReader(deps),
    subagents: async (sessionId) => {
      // A server with no runtime registered (a hub) has no subagents to offer.
      if (!sessionId && !runtimeRegistry.has(runtimeRegistry.getDefaultType())) return [];
      const runtime = sessionId
        ? await runtimeRegistry.resolveForSession(sessionId)
        : runtimeRegistry.getDefault();
      return runtime.getSupportedSubagents();
    },
  };
}
