/**
 * The answers about its caller a capability may declare (`http.callerFacts`), as its handler and
 * its hold read them: `context.request.callerFacts`.
 *
 * The HTTP dispatcher works each one out from the real request with the function the hand routes
 * called (`routes/capability-caller-facts.ts`), only when it is first read. Only the declared
 * ones are there. No header, cookie, key or session id is among them, and none is authority on
 * its own: a handler that finds a fact absent (MCP, in-process) refuses.
 *
 * @module services/core/capabilities/context/caller-facts
 */

/** The declared answers about one call's caller. See `HTTP_CALLER_FACTS` for each. */
export interface HttpCallerFacts {
  /** The app window's id exactly as sent, unchecked: which window, never who. */
  readonly clientIdAsSent?: string;
  /** Whether the caller asked for the app catalog's sign-in setup details. */
  readonly connectorSetupAsked?: boolean;
}
