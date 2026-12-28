/**
 * The permission level a start reports: the one the new chat's turns run at.
 *
 * @module services/conversations/chat-messages/spin-off/session-start-level
 */
import type { AgentRuntime, TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import { isNoLooserThan, levelOfMode } from '@dorkos/shared/permission-semantics';
import type { CallingChat, SessionStartPermission } from './session-start-permission.js';
import type { StartServices } from './start-services.js';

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
