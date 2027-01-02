/**
 * The answers about its caller a capability declares (`http.callerFacts`): each the function its
 * hand route called, run on the real request that arrived, on the capability's own path and on
 * `/invoke` alike. On a held call's confirm they are the confirming request's.
 *
 * Each is worked out when the handler (or its hold) first reads it, and once, since some record
 * what they refused (a missing person session). Nothing here refuses a request.
 *
 * @module routes/capability-caller-facts
 */
import {
  CLIENT_ID_HEADER,
  type HttpCallerFact,
  type HttpSurface,
} from '@dorkos/shared/capabilities';
import {
  CONNECTOR_AUTH_SETUP_HEADER,
  CONNECTOR_AUTH_SETUP_VERSION,
} from '@dorkos/shared/connector-provider';
import type { LaunchChangeAction } from '@dorkos/shared/computer-records';
import { PERSON_APP_HEADER } from '@dorkos/shared/person-session';

import type { RequestFacts } from '../http/request-facts.js';
import { isPersonAtTheApp } from '../lib/caller-authority.js';
import { assessFrontDoor } from '../lib/http/front-door-bar.js';
import { isPersonWithoutSession, notePersonSessionMissing } from '../lib/person-without-session.js';
import {
  credentialGated,
  isAtThisComputer,
  personSessionRequired,
} from '../services/core/auth/gate-policy.js';
import { isInstallOwner } from '../services/core/auth/install-owner.js';
import { registerWithCredential } from '../services/core/auth/programs/live-program-connections.js';
import { registerLiveConnection } from '../services/core/auth/sessions/live-connections.js';
import type { LiveConnectionKind } from '../services/core/auth/sessions/live-holds.js';
import { remoteAnswerDevice } from '../services/core/auth/sessions/remote-answer-device.js';
import type { HttpCallerFacts } from '../services/core/capabilities/context/caller-facts.js';
import { commandScopeCallerOf } from '../startup/steps/capability-wiring/command-chat-scope.js';
import { accountOwnerRefusalCode } from './cloud-owner-bar.js';
import { feedbackReaderOf } from './feedback-reader.js';
import { agentSecretWriteOf } from './extension-secret-agent-gate.js';
import { keyChatFolderRefusal, keyFolderRefusal } from './key-folder.js';
import { deskGoesOnWithoutSheet } from './step-up-guard.js';
import { roomPostBound } from './room-post-bound.js';
import {
  chatPlaceRefusal,
  httpLaunchOf,
  limitedTurnQueueRefusal,
  sessionLauncherOf,
} from './session-launcher.js';
import { recordAccepted } from './session-message-accepted.js';
import { personChatCallerOf } from './session-person-birth.js';
import { workspaceCallerOf } from './session-workspace-caller.js';

/**
 * Whether the caller is the person missing only their session, and from the app, recorded for the
 * chain's step-up as the hand middleware recorded it (`http/person-session-refusal.ts`): the chat
 * routes asked only an app `window`, the settings write any part of the `app`.
 */
function sessionMissing(facts: RequestFacts, from: 'window' | 'app'): boolean {
  const asksFor =
    !!facts.headers[CLIENT_ID_HEADER] ||
    (from === 'app' && facts.headers[PERSON_APP_HEADER] !== undefined);
  if (!asksFor || !isPersonWithoutSession(facts)) return false;
  notePersonSessionMissing(facts);
  return true;
}

/** How each declared fact is worked out from one request. */
const FACTS: {
  readonly [Name in HttpCallerFact]: (facts: RequestFacts) => HttpCallerFacts[Name];
} = {
  clientIdAsSent: (facts) => {
    const raw = facts.headers[CLIENT_ID_HEADER];
    return typeof raw === 'string' ? raw : undefined;
  },
  connectorSetupAsked: (facts) =>
    facts.headers[CONNECTOR_AUTH_SETUP_HEADER] === CONNECTOR_AUTH_SETUP_VERSION,
  personAtTheApp: (facts) => isPersonAtTheApp(facts),
  launcher: (facts) => sessionLauncherOf(facts),
  personSession: (facts) =>
    Object.freeze({ missing: (from: 'window' | 'app') => sessionMissing(facts, from) }),
  personChat: (facts) => Object.freeze(personChatCallerOf(facts)),
  atThisComputer: (facts) => isAtThisComputer(facts),
  signedInSession: (facts) => facts.user?.credential === 'cookie' && !!facts.user.sessionId,
  goesOnWithoutSheet: (facts) => deskGoesOnWithoutSheet(facts),
  answeringFrom: (facts) => async () => (await remoteAnswerDevice(facts))?.label,
  mayAllowPaidRun: (facts) => !personSessionRequired(facts) || isInstallOwner(facts.user),
  signInAsked: (facts) => credentialGated(facts),
  agentSecretWrite: (facts) => agentSecretWriteOf(facts),
  signInLifetime: (facts) =>
    Object.freeze({
      closeWith: (close: () => void, kind: LiveConnectionKind) => {
        const { user } = facts;
        if (user?.credential !== 'cookie' || !user.sessionId) return () => {};
        return registerLiveConnection(user.sessionId, user.userId, close, kind);
      },
    }),
  feedbackReader: (facts) => () => feedbackReaderOf(facts),
  credentialLifetime: (facts) =>
    Object.freeze({
      closeWith: (close: () => void, kind: LiveConnectionKind) =>
        registerWithCredential(facts.user, () => close(), kind),
    }),
  connectionEncrypted: (facts) => facts.connectionEncrypted,
  turnLaunch: (facts) =>
    Object.freeze({
      launchOf: (sessionId?: string) => httpLaunchOf(facts, sessionId),
      queueRefusal: () => limitedTurnQueueRefusal(facts),
      placeRefusal: (
        meshCore: Parameters<typeof chatPlaceRefusal>[1],
        sessionId: string,
        action?: LaunchChangeAction,
        named?: string
      ) => chatPlaceRefusal(facts, meshCore, sessionId, action, named),
      folderRefusal: (
        meshCore: Parameters<typeof keyFolderRefusal>[1],
        folders: Parameters<typeof keyFolderRefusal>[2],
        chatId?: string
      ) =>
        chatId === undefined
          ? keyFolderRefusal(facts, meshCore, folders)
          : keyChatFolderRefusal(facts, meshCore, chatId, folders),
      roomPostBound: (roomKind: string | undefined, callerKind: string) =>
        roomPostBound(facts, roomKind, callerKind),
    }),
  commandScope: (facts) => Object.freeze(commandScopeCallerOf(facts)),
  workspaceCaller: (facts) => Object.freeze(workspaceCallerOf(facts)),
  modelSettings: (facts) =>
    Object.freeze({ refusal: () => assessFrontDoor(facts, 'model settings') }),
  creditsChoice: (facts) => Object.freeze({ refusal: () => accountOwnerRefusalCode(facts) }),
  messageSender: (facts) =>
    Object.freeze<NonNullable<HttpCallerFacts['messageSender']>>({
      accepted: ({ accepted, sessionId, clientId, runId }, withdraw) =>
        recordAccepted(facts, accepted, sessionId, clientId, withdraw, runId),
    }),
};

/**
 * The declared answers for one request, frozen, or `undefined` for a surface that declares none.
 *
 * @param facts - The real inbound request's facts.
 * @param http - The capability's HTTP surface, if it has one.
 */
export function callerFactsFor(
  facts: RequestFacts,
  http: Pick<HttpSurface, 'callerFacts'> | undefined
): HttpCallerFacts | undefined {
  if (!http?.callerFacts) return undefined;
  const answers = {};
  for (const name of http.callerFacts) {
    let read: { readonly value: unknown } | undefined;
    Object.defineProperty(answers, name, {
      enumerable: true,
      get: () => (read ??= { value: FACTS[name](facts) }).value,
    });
  }
  return Object.freeze(answers);
}
