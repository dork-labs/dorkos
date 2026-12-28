/**
 * Tells the watch over agents' own instruction files that DorkOS just saved one. A port, installed
 * at startup (`startup/records/agent-file-wiring.ts`); with none installed nothing is noted.
 *
 * @module services/core/operator/agent-files/agent-file-saved
 */

/** A file `update_agent` writes that the watch follows. */
export type SavedAgentFile = 'SOUL.md' | 'HEARTBEAT.md';

let onSaved: ((agentId: string, file: SavedAgentFile) => void) | undefined;

/**
 * Install (or clear) who hears of a save.
 *
 * @param next - Told of each save, inside its caller's audit scope; `undefined` clears it.
 */
export function setAgentFileSaved(next: typeof onSaved): void {
  onSaved = next;
}

/**
 * Note that DorkOS just saved one of an agent's files. Call it right after the write, so the change
 * names who asked for it.
 *
 * @param agentId - The agent.
 * @param file - Which file.
 */
export function noteAgentFileSaved(agentId: string, file: SavedAgentFile): void {
  onSaved?.(agentId, file);
}
