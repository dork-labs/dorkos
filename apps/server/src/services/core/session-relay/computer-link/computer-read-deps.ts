/**
 * The read server's dependencies (step W8), all this computer's own: its
 * runtimes by type (never one that forwards to another computer), a chat's
 * place by its own records, and a folder only inside its boundary.
 *
 * Kept apart from `live-deps.ts`, which also serves the owner's relayed
 * requests and so reads Mesh and the audit trail: the computer entry (W20)
 * composes the reads from here and never reaches either. The runtime
 * registry is handed in, so this file reads no other `core` folder.
 *
 * @module services/core/session-relay/computer-link/computer-read-deps
 */
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import { FORWARDING_RUNTIME_PREFIX } from '@dorkos/shared/wire/reads';
import { boundaryRefusal } from '../../../../lib/route-utils.js';
import type { RuntimeRegistry } from '../../runtime-registry.js';
import { sessionExists } from '../../../session/launch/session-exists.js';
import { resolveSessionCwdOrNull } from '../../../session/resolution/resolve-read-cwd.js';
import { resolveSettingsKey } from '../../../session/resolution/session-settings-overlay.js';
import type { AgentComputerReadDeps } from '../agent-computer-server.js';

/** The registry reads a chat's place takes. */
export type ChatRuntimes = Pick<
  RuntimeRegistry,
  'has' | 'get' | 'resolveForSession' | 'getSessionSettings'
>;

/** Where a chat is on this computer, by its own records. */
export interface ChatPlace {
  /** The runtime it runs on. */
  runtime: AgentRuntime;
  /** The key its settings are kept under. */
  key: string;
  /** The runtime's own id for it. */
  internalId: string;
  /** Its folder, or `null` when this computer's boundary refuses it. */
  cwd: string | null;
}

/**
 * A folder, or `null` when this computer's boundary refuses it.
 *
 * @param cwd - The folder, or `null`.
 */
export async function inBoundaryOf(cwd: string | null): Promise<string | null> {
  return cwd !== null && !(await boundaryRefusal(cwd, { allowDorkHome: true })) ? cwd : null;
}

/**
 * Where a chat is, or `null` when this computer has no such chat.
 *
 * @param registry - This computer's runtimes.
 * @param sessionId - The chat.
 */
export async function placeChat(
  registry: ChatRuntimes,
  sessionId: string
): Promise<ChatPlace | null> {
  if (!(await sessionExists(sessionId))) return null;
  const runtime = await registry.resolveForSession(sessionId, { allowUnbound: true });
  return {
    runtime,
    key: resolveSettingsKey(sessionId, runtime),
    internalId: runtime.getInternalSessionId(sessionId) ?? sessionId,
    cwd: await inBoundaryOf(await resolveSessionCwdOrNull(runtime, sessionId, undefined)),
  };
}

/**
 * The permission mode a chat's settings hold, `default` when none.
 *
 * @param registry - This computer's runtimes.
 * @param sessionId - The chat.
 * @param runtime - The runtime it runs on.
 */
export async function storedModeOf(
  registry: ChatRuntimes,
  sessionId: string,
  runtime: AgentRuntime
) {
  const stored = await registry.getSessionSettings(resolveSettingsKey(sessionId, runtime));
  return stored?.permissionMode ?? 'default';
}

/**
 * The read server's readers, on this computer's runtimes.
 *
 * @param registry - This computer's runtimes.
 */
export function computerReadDeps(registry: ChatRuntimes): AgentComputerReadDeps {
  return {
    runtime: (type) =>
      !type.startsWith(FORWARDING_RUNTIME_PREFIX) && registry.has(type) ? registry.get(type) : null,
    locate: async (sessionId) => {
      const place = await placeChat(registry, sessionId);
      if (!place || place.cwd === null) return null;
      const { runtime, cwd, internalId } = place;
      const permissionMode = await storedModeOf(registry, sessionId, runtime);
      return { runtime, cwd, internalId, ctx: { cwd, permissionMode } };
    },
    folder: (cwd) => inBoundaryOf(cwd),
  };
}
