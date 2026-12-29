/**
 * Which version of an agent's `HEARTBEAT.md` a beat runs from, and how what it carries reaches the
 * beat's turn. The versions are kept in `services/record/agent-files`; startup hands them over, so
 * heartbeats import no mark code.
 *
 * @module services/heartbeats/marked-file/file-version
 */

/** One version of an agent's `HEARTBEAT.md`. */
export interface HeartbeatFileVersion {
  /** The hash of its text. */
  contentHash: string;
  /** Whether a beat that runs from it now starts marked. */
  marked: boolean;
  /** When the oldest mark it still carries came in, as an ISO time, when known. */
  since: string | null;
  /** The chat that mark came from, when known. */
  sessionId: string | null;
  /** The audit row that recorded it, when one did. */
  auditId: string | null;
}

/** The versions, as heartbeats read them. */
export interface FileVersionPort {
  /**
   * The version a text is.
   *
   * @param agentId - The agent.
   * @param text - The whole file as read.
   */
  versionOf(agentId: string, text: string): HeartbeatFileVersion | undefined;
  /**
   * Have a beat's launch carry what its file carries, as a chat message carries its sender's.
   *
   * @param beat - The beat's turn.
   * @param beat.messageId - The id its launch reads by.
   * @param beat.sessionId - The beat chat.
   * @param beat.agentId - The agent.
   * @param file - The version its prompt holds.
   * @returns Call once the turn is over or will never start.
   */
  carry(
    beat: { messageId: string; sessionId: string; agentId: string },
    file: HeartbeatFileVersion
  ): () => void;
  /**
   * Clear what the file's version carries, for the person asking.
   *
   * @param agentId - The agent.
   * @param version - The version they saw.
   * @returns False when the file has changed since.
   */
  clear(agentId: string, version: string): boolean;
}
