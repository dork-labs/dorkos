/**
 * The facts about a request a capability's HTTP surface may ask the mount to read
 * (`HttpSurface.requestFacts`, DOR-4978 "gap E"). Re-exported by `capabilities.ts`.
 *
 * @module capability-request-facts
 */

/**
 * The request facts a capability may declare. A closed list: the mount reads each one from the
 * real request, on the capability's own REST path and on `POST /api/capabilities/{id}/invoke`
 * alike, after the caller bar and before the input is read, and refuses a request without it.
 * Never from the input or the body. The handler reads the value as `context.request`. Only a
 * capability behind a caller bar may declare one, so no MCP or in-process call ever has it, except
 * `configWrite` and `frontDoorPerCall`, which are themselves the bar, and `configCaller`, which
 * only describes the caller to itself.
 *
 * - `clientId`: the app window's id, the `X-Client-Id` header the DorkOS app sends: 1 to 128
 *   letters, digits, `_` or `-`. Without it: `400 invalid_request`, {@link CLIENT_ID_REQUIRED}.
 * - `configWrite`: the settings write's bars for each `operator-only` setting a patch names (the
 *   cookie, agent, owner and front-door bars `PATCH /api/config` ran), built from the real
 *   request and asked only for a patch that names one. Refuses nothing by itself, so it needs no
 *   caller bar; a handler that finds it absent (MCP, in-process) refuses.
 * - `frontDoorPerCall`: the front-door bar for `network access` (`FRONT_DOOR_SUBJECTS`), built
 *   from the real request and asked only by a call that opens access. Refuses nothing by itself;
 *   only the network access switch (`lan-access.set`) may declare it, and it refuses without it.
 * - `configCaller`: what the settings read tells its caller about its own connection
 *   (`isLocalCaller`, `onTrustedConnection`, `callerRoute`, `approvalAnswerContext`), worked out
 *   from the real request when the handler asks. It refuses nothing and is never authority, so it
 *   needs no caller bar; a handler that finds it absent refuses.
 */
export const HTTP_REQUEST_FACTS = [
  'clientId',
  'configWrite',
  'configCaller',
  'frontDoorPerCall',
] as const;

/** One request fact a capability may declare. See {@link HTTP_REQUEST_FACTS}. */
export type HttpRequestFact = (typeof HTTP_REQUEST_FACTS)[number];

/** The header the `clientId` fact is read from, as Node names it (lower case). */
export const CLIENT_ID_HEADER = 'x-client-id';

/** What a request without a valid `X-Client-Id` is refused with, where a capability needs one. */
export const CLIENT_ID_REQUIRED = 'Open this from the DorkOS app.';

/** A valid window id: 1 to 128 letters, digits, `_` or `-`. */
export const CLIENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
