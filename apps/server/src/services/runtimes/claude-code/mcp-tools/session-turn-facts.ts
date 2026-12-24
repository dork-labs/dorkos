/**
 * The calling chat's live facts the in-session server hands a capability call
 * (`sessionTurnFacts`, Security S2, C9b): read off the live session at the
 * moment of the call and frozen, never from the tool's input. Absent on every
 * other surface, where absence means not Full and is read as asking.
 *
 * @module services/runtimes/claude-code/mcp-tools/session-turn-facts
 */
import type { McpToolSession } from './types.js';
import {
  runningPermissionMode,
  chosenFullAutonomy,
  heldToACeiling,
  isPersonOnlyMode,
} from '../turn-permission.js';

/** The runtime this server's chats run on. */
const THIS_RUNTIME = 'claude-code';

/**
 * The live facts of the chat a call is made from.
 *
 * - `chosenFull`: the chat is SET to Full (DOR-3394), whatever a mark or a stranger's hold
 *   launched its turn at.
 * - `ceilinged`: a ceiling holds the turn.
 * - `runtime`: the runtime the chat runs on, whose declared modes give its mode a meaning.
 * - `runningMode`: the mode its turn REALLY runs at (an Auto its model cannot do runs at
 *   Default; see `runningPermissionMode`), or its own level when it is set to Full.
 * - `neverAsks`: the chat is SET to "Never ask", which a stricter ceiling can hide.
 *
 * @param session - The live session.
 * @param sentSessionId - The id the turn was sent under, where its rules object is held (C16).
 */
export function sessionTurnFactsOf(
  session: McpToolSession,
  sentSessionId?: string
): Readonly<{
  chosenFull: boolean;
  ceilinged: boolean;
  runtime: string;
  runningMode?: string;
  neverAsks: boolean;
}> {
  const chosenFull = chosenFullAutonomy(session, sentSessionId);
  const running = chosenFull
    ? (session.turnLevelMode ?? session.permissionMode)
    : runningPermissionMode(session);
  return Object.freeze({
    chosenFull,
    ceilinged: heldToACeiling(session),
    runtime: THIS_RUNTIME,
    ...(running ? { runningMode: running } : {}),
    neverAsks: isPersonOnlyMode(session.permissionMode),
  });
}
