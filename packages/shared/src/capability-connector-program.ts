/**
 * What a `connector-program` bar guards: a program's own reads of the connected apps, by its API
 * key. `capabilities.ts` re-exports all of it, through `capability-caller-bars.ts`.
 *
 * @module capability-connector-program
 */

/**
 * The door a `connector-program` bar answers for (`HttpSurface.connectorProgramDoor`): a closed
 * list, since each one is a hand route's own check, with its own order and sentences.
 *
 * - `access`: what a program's key may reach and how it was used (`GET /api/connectors/accessible`
 *   and its two siblings, `GET /api/connectors/usage/agent`): the check `POST
 *   /api/connectors/executions` runs.
 * - `review`: how a program's own request for an account change stands
 *   (`GET /api/connectors/program/reviews/{reviewRequestId}`): the check `POST
 *   /api/connectors/reviews` runs, and then only a program.
 */
export const CONNECTOR_PROGRAM_DOORS = ['access', 'review'] as const;

/** One of {@link CONNECTOR_PROGRAM_DOORS}. */
export type ConnectorProgramDoor = (typeof CONNECTOR_PROGRAM_DOORS)[number];

declare module './capabilities.js' {
  interface HttpSurface {
    /** With `callerBar: 'connector-program'`, which door it is, for the check it runs. */
    connectorProgramDoor?: ConnectorProgramDoor;
  }
}
