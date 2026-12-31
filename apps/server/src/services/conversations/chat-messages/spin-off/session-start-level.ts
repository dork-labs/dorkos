/**
 * The permission level a start reports: the one the new chat's turns run at, in its answer and,
 * for a start an API key's work asks for, on its approval card.
 *
 * @module services/conversations/chat-messages/spin-off/session-start-level
 */
import type { AgentRuntime, TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import { ceilingIsByKey, isNoLooserThan, levelOfMode } from '@dorkos/shared/permission-semantics';
import type { CallingChat, SessionStartPermission } from './session-start-permission.js';
import type { StartServices } from './start-services.js';
import { checkedStart, type SessionStartCallerResolver } from './session-start-preflight.js';

/**
 * The granted permission, restated at the mode the chat runs at.
 *
 * @param services - The live services supplied by startup.
 * @param granted - What the start was granted, which its row keeps.
 * @param start - The chat about to start, and the chat that starts it.
 */
export async function permissionItRunsAt(
  services: Pick<StartServices, 'newChatMode' | 'runtimeRegistry'>,
  granted: SessionStartPermission,
  start: {
    runtime: AgentRuntime;
    sessionId: string;
    agentPath: string;
    cwd: string;
    permissionCeiling?: TurnPermissionCeiling;
    chat: CallingChat | null;
  }
): Promise<SessionStartPermission> {
  const { runtime, chat, ...rest } = start;
  const mode = await services.newChatMode(runtime, { ...rest, savedMode: granted.mode });
  if (mode === granted.mode) return granted;
  const modes = runtime.getCapabilities().permissionModes;
  const level = levelOfMode(modes, mode);
  const registry = services.runtimeRegistry;
  const callerLevel =
    chat && granted.callerMode && registry.has(chat.runtime)
      ? levelOfMode(
          registry.get(chat.runtime).getCapabilities().permissionModes,
          granted.callerMode
        )
      : undefined;
  return {
    ...granted,
    mode,
    label: modes.values.find((m) => m.id === mode)?.label ?? mode,
    sameAsCaller:
      level !== undefined &&
      callerLevel !== undefined &&
      isNoLooserThan(level, callerLevel) &&
      isNoLooserThan(callerLevel, level),
  };
}

/**
 * The mode a chat will run at when the calling chat's turn is held to an API key's limit, for its
 * approval card: the agent's own level may be higher than what the start names. `undefined` for any
 * other call, and for a start that would be refused, whose card shows what was asked.
 *
 * @param services - The live services supplied by startup.
 * @param deps - Shared MCP tool dependencies.
 * @param args - The call's arguments.
 * @param caller - The calling chat, from server-bound state.
 */
export async function limitedStartMode(
  services: StartServices,
  deps: Parameters<typeof checkedStart>[1],
  args: Parameters<typeof checkedStart>[2],
  caller: NonNullable<ReturnType<SessionStartCallerResolver>>
): Promise<string | undefined> {
  const bound = services.markedBoundOf(caller.sessionId, caller.agentPath, caller.tokenChat);
  if (!ceilingIsByKey(bound)) return undefined;
  const checked = await checkedStart(services, deps, args, () => ({ ...caller, raisedCard: true }));
  if ('content' in checked) return undefined;
  const { runtime, sessionId, agentPath, cwd, permission, markedCeiling } = checked;
  const { permissionCeiling } = markedCeiling;
  const chat = checked.caller.chat;
  const start = { runtime, sessionId, agentPath, cwd, chat, permissionCeiling };
  return (await permissionItRunsAt(services, permission, start)).mode;
}
