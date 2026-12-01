/**
 * The lock identity a run the turn port starts runs under: `turn-port:<runId>`
 * (a mini app's keeps the extension prefix instead), a room's turn included. On its own so the
 * dispatcher can tell such a turn from a person's own send without importing
 * the computer face, which imports the dispatcher.
 *
 * @module services/session/turn-port/client-id
 */

/** The prefix of a turn-port run's lock identity. */
export const TURN_PORT_CLIENT_PREFIX = 'turn-port:';

/**
 * The port's own lock identity for a run: what a run with no other identity
 * (`clientIdOf` in `computer-turn-port.ts`) and every room's turn launch under.
 *
 * @param runId - The run.
 */
export function turnPortClientId(runId: string): string {
  return `${TURN_PORT_CLIENT_PREFIX}${runId}`;
}
