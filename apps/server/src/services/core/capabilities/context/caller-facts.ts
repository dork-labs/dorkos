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
import type { MeshCore } from '@dorkos/mesh';
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import type { LaunchChangeAction } from '@dorkos/shared/computer-records';
import type { Problem } from '@dorkos/shared/problem';

import type { FirstSendBarWord, PersonRefusal } from '../../../../lib/http/person-bar.js';
import type { LiveConnectionKind } from '../../auth/sessions/live-holds.js';
import type { RoomViewer } from '../../member-checks/member-gate.js';
import type { LaunchPlaceRefusal, SessionLauncher } from '../../../session/launch/launch-caller.js';

/** What {@link HttpCallerFacts.agentSecretWrite} may say. */
export type AgentSecretWrite = 'allowed' | 'marked-turn' | 'unknown-agent';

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
   * Close it when that sign-in ends, as a stream it opened ends (`http/raw-node-stream.ts`). A caller with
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
   * turned off, expired or given a narrower reach, as `http/raw-node-stream.ts` ties a stream. A
   * caller the gate asked for nothing names no credential, so nothing is tied.
   *
   * @param close - Ends it. Called at most once.
   * @param kind - What it is.
   * @returns Untie it, for when it ends by itself. Safe to call twice.
   */
  readonly closeWith: (close: () => void, kind: LiveConnectionKind) => () => void;
}

/** What a launch carries from its caller: who chose the place, and the limits its turn runs under. */
interface CallerLaunch {
  readonly launcher: SessionLauncher;
  readonly permissionCeiling?: TurnPermissionCeiling;
  readonly carriedMarks?: { outsider: true };
}

/**
 * What limits a turn this caller starts, each worked out on the real request by the function the
 * hand routes call, when it is asked. A handler that starts a turn reads it here, so it never
 * learns why: no header, key or network address is among the answers.
 */
interface TurnLaunchFact {
  /**
   * What a message into a chat hands the launch service (`httpLaunchOf`).
   *
   * @param sessionId - The chat, to tell whether it is a Direct chat's own.
   */
  readonly launchOf: (sessionId?: string) => CallerLaunch;
  /** Why this caller may not change a waiting message, or `null` (`limitedTurnQueueRefusal`). */
  readonly queueRefusal: () => string | null;
  /**
   * Why this caller may not touch this chat, or `null` (`chatPlaceRefusal`). A refusal is recorded.
   *
   * @param meshCore - Mesh, which lists the registered homes.
   * @param sessionId - The chat.
   * @param action - What a refusal is recorded as.
   * @param named - The folder the request itself names, when it names one.
   */
  readonly placeRefusal: (
    meshCore: Pick<MeshCore, 'listWithPaths'> | undefined,
    sessionId: string,
    action?: LaunchChangeAction,
    named?: string
  ) => Promise<LaunchPlaceRefusal | null>;
  /**
   * Why this caller may not name these folders, or `undefined` (`keyFolderRefusal`).
   *
   * @param meshCore - Mesh, which lists the registered homes.
   * @param folders - The folders the call names; an absent one is skipped.
   * @param chatId - The chat the call is about; one with a folder of its own passes.
   */
  readonly folderRefusal: (
    meshCore: Pick<MeshCore, 'listWithPaths'> | undefined,
    folders: readonly (string | undefined)[],
    chatId?: string
  ) => Promise<Problem | undefined>;
  /**
   * The bound a room post's turn starts at (`roomPostBound`).
   *
   * @param roomKind - The room's kind, or `undefined` when it can't be read.
   * @param callerKind - Who is posting: an agent or a person.
   */
  readonly roomPostBound: (
    roomKind: string | undefined,
    callerKind: string
  ) => 'runtime-default' | undefined;
}

/** Which installed commands a chat may run for this caller, as the send route asks it. */
interface CommandScopeFact {
  /** Whether the caller clears the agent bar. Only `true` gets a folder. */
  readonly clearsAgentBar: boolean;
  /** The first-Send bar on a chat folder. */
  readonly firstSendBar: () => FirstSendBarWord;
  /** The owner key their saved folders and chats are kept under. */
  readonly ownerKey: () => string;
}

/** Record what an accepted message says about its sender, without ever naming the sign-in. */
interface MessageSenderFact {
  /**
   * Note that a person wrote here, and tie the message to the sign-in that sent it, so signing
   * that device out takes it back (`recordAccepted`).
   *
   * @param message - The answer, the chat and the window it came from.
   * @param withdraw - Takes back a waiting run by its id, when it went through the turn port.
   */
  readonly accepted: (
    message: {
      readonly accepted: {
        readonly canonicalId?: string;
        readonly outcome: { readonly messageId: string };
      };
      readonly sessionId: string;
      readonly clientId: string;
      readonly runId?: string;
    },
    withdraw?: (runId: string) => boolean
  ) => void;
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
   * Whether this caller may say yes to a paid run: anyone the person bar let through while no
   * person's session is asked for, and after that only the account that owns this install.
   */
  readonly mayAllowPaidRun?: boolean;
  /**
   * Whether the session gate asked this request for a credential (`credentialGated`), read per
   * request. Not a check on the caller: a `true` says a sign-in was asked for, never whose it is.
   */
  readonly signInAsked?: boolean;
  /**
   * Whether this caller may enter a secret, as an agent: `marked-turn` for one whose turn read
   * words from outside the team, `unknown-agent` for one DorkOS can't name, else `allowed`. A
   * caller that names no agent is `allowed`: a person's bar and hold are their own checks.
   */
  readonly agentSecretWrite?: AgentSecretWrite;
  /** End what this call opened when the sign-in that opened it ends. */
  readonly signInLifetime?: SignInLifetimeFact;
  /**
   * Who a report's sender is in the rooms, read as the feedback route read them: `undefined` for a
   * caller nobody can resolve, since the report still sends without the room.
   */
  readonly feedbackReader?: () => RoomViewer | undefined;
  /** End what this call opened when the sign-in or the API key that opened it ends. */
  readonly credentialLifetime?: CredentialLifetimeFact;
  /**
   * Whether the request came over an encrypted connection, read off its socket: never who sent it.
   * Renaming an agent from the network asks for it (`no-plain-agent-rename`).
   */
  readonly connectionEncrypted?: boolean;
  /** What limits a turn this caller starts, and where it may start one. */
  readonly turnLaunch?: TurnLaunchFact;
  /** Which installed commands a chat may run for this caller (`commandScopeCallerOf`). */
  readonly commandScope?: CommandScopeFact;
  /** Who asks for a new workspace, with the name its card shows (`workspaceCallerOf`). */
  readonly workspaceCaller?: { readonly trusted: boolean; readonly requestedBy?: string };
  /** The DorkOS model setup's refusal of this caller, for a chat on a model account. */
  readonly modelSettings?: {
    /** The bar's own problem, or `null` when the owner is asking at the front door. */
    readonly refusal: () => Problem | null;
  };
  /** The account owner bar's answer, for a chat put on DorkOS credits. Ask it only for that. */
  readonly creditsChoice?: {
    /** The bar's code, for the capability to word, or `null` when the caller may. */
    readonly refusal: () => 'person_only' | 'owner_only' | null;
  };
  /** Record a message this caller sent, once it was accepted. */
  readonly messageSender?: MessageSenderFact;
}
