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
import type { PersonRefusal } from '../../../../lib/http/person-bar.js';
import type { LiveConnectionKind } from '../../auth/sessions/live-holds.js';
import type { SessionLauncher } from '../../../session/launch/launch-caller.js';

/** Ask the app for the person's session, when that is all the caller is missing. */
interface PersonSessionFact {
  /**
   * Whether this caller is the person at this computer without their session, from an app
   * `window` or from any part of the `app`. A yes is recorded, so the refusal the handler then
   * answers a write with reaches the app as `401 person_session_required`.
   */
  readonly missing: (from: 'window' | 'app') => boolean;
}

/** The bar and the owner key of a person's own chat, each asked when it is called. */
interface PersonChatFact {
  /** The first-Send bar's refusal, or `null` when a person passed it. */
  readonly refusal: () => PersonRefusal | null;
  /** The owner key their saved folders and chats are kept under. */
  readonly ownerKey: () => string;
}

/** Tie something a call opened to the sign-in that opened it, without ever naming the session. */
interface SignInLifetimeFact {
  /**
   * Close it when that sign-in ends, as the hand routes did (`registerWithSignIn`). A caller with
   * no browser session (a key, an open gate) names no sign-in, so nothing is tied.
   *
   * @param close - Ends it. Called at most once.
   * @param kind - What it is.
   * @returns Untie it, for when it ends by itself. Safe to call twice.
   */
  readonly closeWith: (close: () => void, kind: LiveConnectionKind) => () => void;
}

/** Tie something a call opened to the credential that opened it, without ever naming it. */
interface CredentialLifetimeFact {
  /**
   * Close it when that credential ends: a browser session signed out, or an API key removed,
   * turned off, expired or given a narrower reach, as `registerWithSignIn` ties a hand route's. A
   * caller the gate asked for nothing names no credential, so nothing is tied.
   *
   * @param close - Ends it. Called at most once.
   * @param kind - What it is.
   * @returns Untie it, for when it ends by itself. Safe to call twice.
   */
  readonly closeWith: (close: () => void, kind: LiveConnectionKind) => () => void;
}

/** The declared answers about one call's caller. See `HTTP_CALLER_FACTS` for each. */
export interface HttpCallerFacts {
  /** The app window's id exactly as sent, unchecked: which window, never who. */
  readonly clientIdAsSent?: string;
  /** Whether the caller asked for the app catalog's sign-in setup details. */
  readonly connectorSetupAsked?: boolean;
  /**
   * Whether this is a person in an app window (`isPersonAtTheApp`): a marker for ordering, never
   * for power, since a program on this computer can send the same header.
   */
  readonly personAtTheApp?: boolean;
  /** Who is starting a turn, as the launch rule reads it (`sessionLauncherOf`). */
  readonly launcher?: SessionLauncher;
  /** Whether the person is missing only their session. */
  readonly personSession?: PersonSessionFact;
  /** The first-Send bar and the owner key, as the chat routes ask them (`personChatCallerOf`). */
  readonly personChat?: PersonChatFact;
  /** Whether the request comes from this computer (`isAtThisComputer`), whoever sent it. */
  readonly atThisComputer?: boolean;
  /**
   * Whether a browser session signed in, so a "Confirm it's you" sheet has someone to ask: a
   * session cookie with a session behind it, never a key.
   */
  readonly signedInSession?: boolean;
  /** Whether the person at this computer needs no sheet, since no owner exists (`deskGoesOnWithoutSheet`). */
  readonly goesOnWithoutSheet?: boolean;
  /**
   * The name of the other device an approval is answered from (`remoteAnswerDevice`), or
   * `undefined` at this computer or with no session.
   */
  readonly answeringFrom?: () => Promise<string | undefined>;
  /**
   * Whether the session gate asked this request for a credential (`credentialGated`), read per
   * request. Not a check on the caller: a `true` says a sign-in was asked for, never whose it is.
   */
  readonly signInAsked?: boolean;
  /** End what this call opened when the sign-in that opened it ends. */
  readonly signInLifetime?: SignInLifetimeFact;
  /** End what this call opened when the sign-in or the API key that opened it ends. */
  readonly credentialLifetime?: CredentialLifetimeFact;
  /**
   * Whether the request came over an encrypted connection, read off its socket: never who sent it.
   * Renaming an agent from the network asks for it (`no-plain-agent-rename`).
   */
  readonly connectionEncrypted?: boolean;
}
