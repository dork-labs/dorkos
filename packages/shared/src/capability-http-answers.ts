/**
 * How a capability's HTTP surface answers and what it may learn about the caller, beyond the
 * plain "input in, `200` out" shape (`HttpSurface` extends {@link HttpAnswerSurface}). Each field
 * is optional, and a surface that declares none of them answers exactly as before. Re-exported
 * by `capabilities.ts`.
 *
 * Everything here is plain data the mount acts on (`apps/server/src/routes/capability-http.ts`);
 * a handler never sees a header, a cookie or a key through any of it.
 *
 * @module capability-http-answers
 */

/** The success statuses a capability's HTTP route may answer with. */
export type HttpSuccessStatus = 200 | 201 | 202 | 204;

/**
 * The request headers an answer may say it depends on ({@link HttpAnswerHeaders.vary}). A closed
 * list: `Origin`, which every `/api` answer varies on, and the app catalog's sign-in setup header.
 */
export const HTTP_VARY_HEADERS = ['Origin', 'x-dorkos-catalog-auth-setup'] as const;

/** One of {@link HTTP_VARY_HEADERS}. */
export type HttpVaryHeader = (typeof HTTP_VARY_HEADERS)[number];

/** The whole sentences a declared rate limit may refuse with ({@link HttpRateLimit.detail}). A closed list. */
export const HTTP_RATE_LIMIT_SENTENCES = [
  'Too many tests. Wait a minute, then try again.',
  'Too many admin requests. Try again later.',
] as const;

/** One of {@link HTTP_RATE_LIMIT_SENTENCES}. */
export type HttpRateLimitSentence = (typeof HTTP_RATE_LIMIT_SENTENCES)[number];

/**
 * The hand routes' own names a room caller may be resolved under, instead of the room routes'
 * ({@link HttpAnswerSurface.roomCallerDoor}). A closed list: the member directory decides which
 * credentials each name refuses.
 *
 * - `session-canvas`: a chat's own canvas.
 * - `session-continue`: a chat continued on another account.
 * - `extension-rooms`: the person picking a mini app's rooms.
 * - `search`: a search over every room and chat the caller may read.
 */
export const HTTP_ROOM_CALLER_DOORS = [
  'session-canvas',
  'session-continue',
  'extension-rooms',
  'search',
] as const;

/** One of {@link HTTP_ROOM_CALLER_DOORS}. */
export type HttpRoomCallerDoor = (typeof HTTP_ROOM_CALLER_DOORS)[number];

/**
 * The answers about its caller a capability may ask the mount for
 * ({@link HttpAnswerSurface.callerFacts}). A closed list. Each is the hand routes' own function
 * run on the real request, never on the input, only when the handler (or its hold) first reads
 * it. The handler finds them at `context.request.callerFacts`, on the capability's own path and
 * on `/invoke` alike. None refuses anything by itself, and MCP and in-process calls have none, so
 * a handler that finds one absent refuses.
 *
 * - `clientIdAsSent`: the `X-Client-Id` header as sent, unchecked. It says which window, never who.
 * - `connectorSetupAsked`: whether the caller asked for the app catalog's sign-in setup details.
 * - `personAtTheApp`: whether this is a person in an app window. Only for ordering, never power.
 * - `launcher`: who is starting a turn, as the launch rule reads it.
 * - `personSession`: whether the person is missing only their session, so the app asks for it.
 * - `personChat`: the first-Send bar's answer, and the owner key their chats are kept under.
 * - `atThisComputer`: whether the request comes from this computer.
 * - `signedInSession`: whether a browser session signed in, so a sheet has someone to ask.
 * - `goesOnWithoutSheet`: whether the person at this computer needs no "Confirm it's you".
 * - `answeringFrom`: the name of the other device an approval is answered from.
 * - `mayAllowPaidRun`: whether this caller may say yes to a paid run.
 * - `signInAsked`: whether the session gate asked this request for a credential. It says nothing
 *   about who answered, and an open gate asks nobody.
 * - `agentSecretWrite`: whether an agent may enter a secret, by the marks on its turn.
 * - `signInLifetime`: end something this call opened when the sign-in that opened it ends.
 * - `feedbackReader`: who the reporter is in the rooms, or nobody, for a report's room excerpt.
 * - `credentialLifetime`: the same, for a sign-in or an API key, whichever opened it.
 * - `connectionEncrypted`: whether the request came over an encrypted connection, so nobody on the
 *   same network can copy what it carries. It says nothing about who sent it.
 * - `turnLaunch`: what limits a turn this caller starts, worked out by the server, and where it may
 *   start one: each an answer, never the request.
 * - `commandScope`: which installed commands a chat may run for this caller: the agent bar's answer,
 *   the first-Send bar's, and the owner key, each asked when it is called.
 * - `workspaceCaller`: who asks for a new workspace: trusted or not, and an agent's name.
 * - `modelSettings`: the DorkOS model setup's own refusal of this caller, if any.
 * - `creditsChoice`: why this caller may not put a chat on DorkOS credits, if they may not.
 * - `messageSender`: record an accepted message, so signing out what sent it takes it back.
 */
export const HTTP_CALLER_FACTS = [
  'clientIdAsSent',
  'connectorSetupAsked',
  'personAtTheApp',
  'launcher',
  'personSession',
  'personChat',
  'atThisComputer',
  'signedInSession',
  'goesOnWithoutSheet',
  'answeringFrom',
  'mayAllowPaidRun',
  'signInAsked',
  'agentSecretWrite',
  'signInLifetime',
  'feedbackReader',
  'credentialLifetime',
  'connectionEncrypted',
  'turnLaunch',
  'commandScope',
  'workspaceCaller',
  'modelSettings',
  'creditsChoice',
  'messageSender',
] as const;

/** One of {@link HTTP_CALLER_FACTS}. */
export type HttpCallerFact = (typeof HTTP_CALLER_FACTS)[number];

/** Headers a capability's own path answers with ({@link HttpAnswerSurface.answerHeaders}). */
export interface HttpAnswerHeaders {
  /** The `Vary` names, `Origin` among them. */
  vary: readonly HttpVaryHeader[];
  /** The `Cache-Control` value, when the answer is one person's and must not be kept. */
  cacheControl?: 'private, no-store';
}

/**
 * A check the mount runs before anything else on a path, before any bar
 * (`HttpSurface.precheck`): the answer a hand group's middleware gave
 * first, kept first once its routes moved onto the mount.
 *
 * - `connector-store`: `503` when the connected-apps store's migration
 *   failed, as every `/api/connectors` route answered.
 * - `hosted-spaces`: `spaces_disabled` while spaces are off, as the hosted-space
 *   gate in front of `/api/cloud/communities` answered every write.
 * - `hub-account-link`: `hub_linked_by_cloud` on a hub, whose DorkOS account
 *   link belongs to DorkOS Cloud, as the link writes answered there.
 * - `marketplace`: the marketplace-off `503` (`marketplace_needs_relay` or
 *   `marketplace_not_started`, with its one sentence) while the marketplace did
 *   not start or its first extension scan failed, as every `/api/marketplace`
 *   path answered.
 * - `relay`: the bare `/api` 404 while Relay is off or did not start, as a
 *   path under `/api/relay` answered with its routes unmounted.
 * - `relay-connections`: the same 404 while Relay or its chat-connection
 *   manager is not running, as the connection routes answered unmounted.
 * - `computers`: the same 404 while this server holds no agent computer, as
 *   a path under `/api/computers` answered with its routes unmounted.
 * - `desktop-managed`: `managed_by_desktop` while the desktop app owns this server's lifecycle, as
 *   every `/api/admin` path answered, ahead of its rate limit.
 * - `official-space`: `hosted-spaces`, but a `GET` answers while an official space is configured.
 * - `session-relay`: the bare `/api` 404 on a hub, or with chatting from the web off.
 */
export type HttpPrecheck =
  | 'connector-store'
  | 'hosted-spaces'
  | 'hub-account-link'
  | 'marketplace'
  | 'relay'
  | 'relay-connections'
  | 'computers'
  | 'desktop-managed'
  | 'official-space'
  | 'session-relay';

/**
 * The counts a declared rate limit may share with a hand route ({@link HttpRateLimit.budget}). A
 * closed list.
 *
 * - `admin`: ending this process: a restart, and the hand `POST /api/admin/resets`.
 */
export const HTTP_RATE_BUDGETS = ['admin'] as const;

/** One of {@link HTTP_RATE_BUDGETS}. */
export type HttpRateBudget = (typeof HTTP_RATE_BUDGETS)[number];

/** A capability's own rate limit ({@link HttpAnswerSurface.rateLimit}). */
export interface HttpRateLimit {
  /** The window, in milliseconds. */
  windowMs: number;
  /** Calls one caller may make in any one window. */
  limit: number;
  /** The header family it answers with: `RateLimit-*` or the older `X-RateLimit-*`. */
  headers: 'standard' | 'legacy';
  /** The whole sentence of its `429`. */
  detail: HttpRateLimitSentence;
  /**
   * Count in the one budget a hand route counts in too, instead of its own. A call answered `403`
   * is given back, so a refused caller never spends the calls of one who may act.
   */
  budget?: HttpRateBudget;
}

/**
 * What a held call may answer when its own caller bar refuses the request that confirms it
 * ({@link HttpAnswerSurface.refusedConfirm}, `owner_only`). A closed list, each a sentence its hand
 * route said.
 */
export const REFUSED_CONFIRM_SENTENCES = [
  // Letting an agent use a browser profile (`local-browser.share_profile`).
  'Only this DorkOS owner, on this computer, can change who uses a profile.',
] as const;

/** One of {@link REFUSED_CONFIRM_SENTENCES}. */
export type RefusedConfirmSentence = (typeof REFUSED_CONFIRM_SENTENCES)[number];

/** The optional answer and caller fields of an `HttpSurface`. */
export interface HttpAnswerSurface {
  /**
   * The other success statuses this route may answer with, picked per call by the handler
   * (`context.httpAnswer.status(201)`). A call that picks none answers with `success`. `204` sends
   * no body. `/invoke` always answers a success `200`, whatever was picked.
   */
  successes?: readonly HttpSuccessStatus[];
  /** Headers its own path answers with once the input was accepted, on a success and on a handler's refusal. */
  answerHeaders?: HttpAnswerHeaders;
  /** The handler may say how long to wait beside a refusal (`context.httpAnswer.retryAfter(ms)`). */
  retryAfter?: true;
  /**
   * Ask for a sign-in first: where the session gate asks for a credential, a caller that signed
   * in as nobody gets the gate's own `401`, before any bar and before the input is read.
   */
  signInFirst?: true;
  /** The path's `{name}` segments that may hold slashes. Any other segment stops at the next slash. */
  spanningParams?: readonly string[];
  /**
   * The input field that takes the whole JSON body, whatever its shape, so nothing in the body can
   * fill a field the path or query fills. Absent from the input when no body was sent. The field's
   * schema decides what reaches the handler: an open one (`z.unknown()`) lets it answer for a list
   * or a wrong shape itself, and the definition's `httpBody` then says what the body should be.
   */
  bodyField?: string;
  /**
   * On a write, refuse a query field its own path does not read (`query`) as input that fails the
   * schema, before the body is looked at. Absent, such a field is ignored. `/invoke` reads no query.
   */
  refuseUnknownQuery?: true;
  /**
   * The body carries a secret (a key, a signing secret), so the mount drops the body from the
   * request once the input is read: nothing later in the request, and no hold that keeps it, can
   * read it there. Only on a surface that reads a body.
   */
  secretBody?: true;
  /**
   * Its own rate limit, counted right after its prechecks and before any bar. The path and
   * `/invoke` share one count per caller.
   */
  rateLimit?: HttpRateLimit;
  /**
   * With a caller bar and a `hold` step-up: what the browser that asked reads when the bar refuses
   * its confirm. The bar still runs before anything about the hold, which stays held. Absent, and to
   * any other browser, a refused confirm reads as no hold.
   */
  refusedConfirm?: RefusedConfirmSentence;
  /** With `roomCaller`, the hand route's name the caller is resolved under. Absent, the room routes'. */
  roomCallerDoor?: HttpRoomCallerDoor;
  /**
   * With `roomCaller`, the input field whose path segment names a chat: a caller that may not read
   * that chat gets the chat routes' own `404 session_not_found`, right after the prechecks and
   * before anything else is asked, on this path and on `/invoke` alike. Never with a hold.
   */
  sessionReadGuard?: string;
  /** The answers about its caller the handler may read. See {@link HTTP_CALLER_FACTS}. */
  callerFacts?: readonly HttpCallerFact[];
  /**
   * The canvas document channel's actor, at read or write, made by the server from the real
   * request and handed on as `context.documentActor`. Only on this path: every other door is
   * refused, since a document grant is tied to the request that carried it.
   */
  documentActor?: 'read' | 'write';
}
