/**
 * Whether a room conversation still stands in the agent's copy of the room's
 * files, as its runtime reports the chat's folder (spec `agent-home-desk`
 * §8.1). Pure: shared by the room's place rule and a room turn's launch on the
 * computer side (T10, DOR-5221).
 *
 * @module shared/room-session-copy
 */
import path from 'node:path';
import type { AgentRuntime } from './agent-runtime.js';

/**
 * Whether a bound session was created standing in the agent's copy of a room's
 * files — which every room turn did before spec `agent-home-desk` — as its
 * runtime reports the session's directory.
 *
 * Asked only of a runtime that cannot move a session to a new folder (OpenCode,
 * §8.1). Never throws: a session its runtime cannot describe is carried on, as
 * before.
 *
 * @param runtime - The runtime the session is bound to.
 * @param sessionId - The bound session.
 * @param request - The turn: its agent's home and its copy of the room's files.
 */
export async function sessionStandsInRoomCopy(
  runtime: Pick<AgentRuntime, 'getSession' | 'getSessionCwd'>,
  sessionId: string,
  request: { agentPath: string; worktree: string | null }
): Promise<boolean> {
  try {
    const cwd =
      runtime.getSessionCwd?.(sessionId) ??
      (await runtime.getSession(request.agentPath, sessionId))?.cwd;
    if (typeof cwd !== 'string' || cwd === '') return false;
    const where = path.resolve(cwd);
    if (request.worktree !== null && where === path.resolve(request.worktree)) return true;
    // A copy under an older folder name (the agent was renamed since) is still
    // a room's copy: `<dorkHome>/rooms/<room>/worktrees/<name>`.
    return /[\\/]rooms[\\/][^\\/]+[\\/]worktrees[\\/][^\\/]+$/.test(where);
  } catch {
    return false;
  }
}
