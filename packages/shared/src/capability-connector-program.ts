/**
 * The two caller bars a program's API key passes at the connector doors: `connector-program`, a
 * program's own reads of the connected apps, and `connector-requester`, asking for an account
 * change. `capabilities.ts` re-exports all of it, through `capability-caller-bars.ts`.
 *
 * @module capability-connector-program
 */

/**
 * The connector doors' own bars.
 *
 * - `connector-program`: only a program, by its own verified API key, at the door the surface names
 *   ({@link ConnectorProgramDoor}).
 * - `connector-requester`: who may ask for an account change (`resolveReviewRequester`,
 *   `lib/http/connector-program-bar.ts`): a program by its verified key, or the owner in the app,
 *   never an agent or an approval token. The handler reads who asked as
 *   `context.connectorRequester`. It proves no person's authority, so it takes no audience.
 */
export type ConnectorCallerBar = 'connector-program' | 'connector-requester';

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
