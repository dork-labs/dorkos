/**
 * The mode a chat an agent starts begins at, answered before its first turn.
 *
 * It asks the rule every turn runs under (`boundTurnOpts`) about the turn the
 * launch is about to send, so what a start reports and what the turn runs at
 * come from one place.
 *
 * @module services/core/turn-power/new-chat-mode
 */
import type { AgentRuntime, TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import { clampModeToCeiling } from '@dorkos/shared/permission-semantics';
import { boundTurnOpts, type AgentLevelBoundDeps } from './agent-level-bound.js';
import { chatRiseFacts } from './chat-rise-facts.js';

/** Runtimes that decide what a turn may do from the chat's saved mode, never its agent's level. */
const RUNS_AT_SAVED_MODE: ReadonlySet<string> = new Set(['doe', 'opencode']);

/** A chat about to start, as its launch will send it. */
export interface NewChatStart {
  /** The new chat's id. */
  sessionId: string;
  /** The agent it runs as. */
  agentPath: string;
  /** The folder it works in. */
  cwd: string;
  /** The mode saved on the new chat's row. */
  savedMode: string;
  /** The ceiling its first turn is sent with, when there is one. */
  permissionCeiling?: TurnPermissionCeiling;
}

/**
 * The mode the new chat's turns run at: the saved one, or its agent's own level
 * where the chat follows its agent.
 *
 * @param runtime - The runtime the chat runs on.
 * @param start - The chat about to start.
 * @param levelOf - Reads an agent's current level (tests pass their own).
 */
export async function newChatMode(
  runtime: AgentRuntime,
  start: NewChatStart,
  levelOf?: AgentLevelBoundDeps['levelOf']
): Promise<string> {
  const { sessionId, agentPath, cwd, savedMode, permissionCeiling } = start;
  const sent = await boundTurnOpts(
    runtime,
    sessionId,
    { cwd, forAgent: agentPath, ...(permissionCeiling ? { permissionCeiling } : {}) },
    {
      storedModeOf: () => savedMode,
      // Its row is not written yet, and no person has set a chat that has not started.
      mayRise: () => chatRiseFacts() !== null && !RUNS_AT_SAVED_MODE.has(runtime.type),
      // A mark changes no mode, and this turn has not started: nothing to note.
      readsOutsideText: async () => false,
      ...(levelOf ? { levelOf } : {}),
    }
  );
  const mode = sent?.levelPermissionMode ?? savedMode;
  return sent?.permissionCeiling === undefined
    ? mode
    : clampModeToCeiling(runtime.getCapabilities().permissionModes, mode, sent.permissionCeiling);
}
