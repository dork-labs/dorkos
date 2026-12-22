/**
 * The port to the owner-made record (spec `fewer-asks` §7.3): the one
 * process-wide record of which agents the owner made, set once at boot.
 *
 * The record itself lives with the permissions
 * (`permissions/owner-made-record.ts`); this is the seam the creation pipeline
 * (`agent-creator.ts`) and the unregister cascade reach it through, for the
 * reason `agent-created-hook.ts` gives: `createAgentWorkspace` is a free
 * function with several callers, and one registration at boot keeps the
 * coupling in one place.
 *
 * @module services/core/owner-made
 */

/**
 * Who made an agent, as the server creation path that made it saw it: a
 * person, an agent, or DorkOS itself (DorkBot, minted at boot by
 * `ensureDorkBot`, the only writer of that kind).
 */
export type OwnerMadeCreator =
  { kind: 'person' } | { kind: 'dorkos' } | { kind: 'agent'; agentId: string };

/** What the creation pipeline, the unregister cascade and later readers use. */
export interface OwnerMadeRecordPort {
  /**
   * Record that a server creation path just made this agent. Written once.
   *
   * @param agentId - The new agent's id, as the creation path minted it.
   * @param creator - Who made it.
   * @param folder - The folder it was made in, as registered.
   * @returns Whether an entry was written.
   */
  recordCreation(agentId: string, creator: OwnerMadeCreator, folder: string): boolean;
  /**
   * The agent was removed: it no longer counts.
   *
   * @param agentId - The removed agent.
   */
  forget(agentId: string): void;
  /**
   * Whether the owner made this agent, judged up the whole chain.
   *
   * @param agentId - The agent.
   */
  isOwnerMade(agentId: string): boolean;
}

/** The process-wide record; `undefined` before boot sets one, and in tests by default. */
let record: OwnerMadeRecordPort | undefined;

/**
 * Set the process-wide record. Called once at boot; tests may swap one in and
 * must reset to `undefined` afterward.
 *
 * @param next - The record, or `undefined` to clear.
 */
export function setOwnerMadeRecord(next: OwnerMadeRecordPort | undefined): void {
  record = next;
}

/** The process-wide record, or `undefined` before boot sets one. */
export function ownerMadeRecord(): OwnerMadeRecordPort | undefined {
  return record;
}
