/**
 * The folders of a runtime's sessions: where one stands now, and where its next turn would launch.
 * Part of the `AgentRuntime` contract (`agent-runtime.ts`).
 *
 * @module shared/session-folders
 */

/** The folders one turn launches with ({@link SessionFolders.launchFolders}). */
export interface LaunchFolders {
  /** The folder the turn runs in, whose agent it runs as. */
  cwd: string;
  /** The folder its DorkOS tools' identity is read from, when that is not `cwd`. */
  toolsCwd?: string;
  /**
   * Set by a runtime whose turns can read what an earlier turn left running: the folder this turn is
   * sent with, if any, which is all its own reads are judged by.
   */
  carriesReads?: { sentCwd?: string };
}

/** What a runtime says of its sessions' folders. */
export interface SessionFolders {
  /**
   * Resolve a session's own working directory from its id alone, using
   * whatever LIVE binding this runtime already holds for it — no directory
   * lookup, no filesystem scan. Optional and best-effort: `undefined` means
   * this runtime has no such binding for the id (a cold session it has never
   * loaded this process, or a runtime with no per-session working directory
   * at all), not that the session doesn't exist. Callers that need a
   * definitive answer still fall back to an explicit `projectDir`.
   *
   * MUST answer synchronously and MUST NEVER throw, for any id (unknown,
   * malformed, or otherwise) — a caller on a graceful-degradation path relies
   * on `undefined` alone to mean "try something else next."
   *
   * @param sessionId - Session to resolve
   * @returns The session's working directory, or `undefined` when unknown
   */
  getSessionCwd?(sessionId: string): string | undefined;

  /**
   * Where a turn sent to this session with these options would launch, this
   * runtime's own default folder included, so an answer always names one. The
   * space reads it before the turn starts, to know whose marks and tools the
   * turn's rules object carries, so it MUST be the folder `sendMessage` and
   * `executeCommandIntent` then launch in. It changes nothing.
   *
   * Optional only for a runtime that runs no turn here, and for a test's stand-in:
   * without it the server's own default folder ends the chain.
   *
   * @param sessionId - The session the turn is sent to.
   * @param opts - The options the turn is sent with.
   */
  launchFolders?(
    sessionId: string,
    opts?: { cwd?: string }
  ): LaunchFolders | Promise<LaunchFolders>;
}
