/**
 * The `front-door` caller bar (`http.callerBar: 'front-door'`, DOR-4978): the owner-only front
 * door, for one declared subject (`http.frontDoorSubject`).
 *
 * Each subject is one refusal function: its hand routes' order, status, code and sentence for
 * every caller. A hand route that has not moved yet keeps its own copy of that order, and
 * `routes/__tests__/front-door-subjects.test.ts` holds the two together. Every function ends in `refuseFrontDoorChange` (`lib/caller-authority.ts`), but for a package
 * source, whose hand route asks for this computer in its place. Nothing is chosen
 * from the request or the input; a subject not on the closed list (`FRONT_DOOR_SUBJECTS`) does
 * not compose.
 *
 * It decides only on the real inbound request it is handed. The capability mount hands it the
 * request's own facts on the REST path and on `/invoke`; no other door can, so below the mount a
 * capability behind this bar is refused (`context/owner-authority.ts`).
 *
 * @module lib/http/front-door-bar
 */
import type {
  AccountOwnerCopy,
  FrontDoorSubject,
  PersonBarCopy,
} from '@dorkos/shared/capabilities';
import type { Problem } from '@dorkos/shared/problem';
import { problemBody, type ProblemStatus } from '@dorkos/http-kit';
import type { RequestFacts } from '../../http/request-facts.js';
import {
  personHereRefusal,
  readCallerAuthority,
  refuseFrontDoorChange,
  requireOperatorCookieUnderLogin,
} from '../caller-authority.js';
import { logger } from '../logger.js';
import { notePersonSessionMissing } from '../person-without-session.js';
import { assessAccountOwner } from './account-owner-bar.js';
import { presentsAgentIdentity } from './agent-identity-header.js';
import { assessPerson } from './person-bar.js';
import { APPROVAL_TOKEN_HEADER } from '../../services/core/capabilities/index.js';
import { trustedCaller } from '../../services/core/capabilities/trusted-caller.js';
import { OPERATOR_ONLY_CONFIG_ERROR } from '../../services/core/operator/config-write-policy.js';
import {
  isAtThisComputer,
  isOnEncryptedConnection,
  personSessionRequired,
} from '../../services/core/auth/gate-policy.js';
import { resolveDecisionAuthority } from '../../services/core/approvals/index.js';
import {
  describeMarketplaceSourceRefusal,
  marketplaceSourceNeedsApp,
  type MarketplaceSourceAction,
} from '../../services/marketplace/sources/source-write-policy.js';

/**
 * The bars a remote access action clears (`routes/remote-access.ts`), in this order: the cookie
 * bar under login, the trusted-caller bar (no agent, no approval token), the connection bar (at
 * this computer or on an encrypted connection), then the front-door bar (the install's owner,
 * using the app, never a key).
 *
 * @param facts - The real inbound request's facts.
 * @returns The refusal's problem, or `undefined` when the caller may go on.
 */
function refuseRemoteAccessChange(facts: RequestFacts): Problem | undefined {
  const cookieRefusal = requireOperatorCookieUnderLogin(facts, 'remote access');
  if (cookieRefusal) {
    return problemBody('person_only', {
      detail: `${cookieRefusal.error}.`,
      status: cookieRefusal.status as ProblemStatus,
    });
  }
  if (!trustedCaller(readCallerAuthority(facts))) {
    logger.warn('[RemoteAccess] Refused a remote access action from an agent');
    return problemBody('person_only', { detail: `${OPERATOR_ONLY_CONFIG_ERROR}.` });
  }
  if (!isAtThisComputer(facts) && !isOnEncryptedConnection(facts)) {
    return problemBody('operator_only', {
      detail: 'Remote access can only be changed on the computer DorkOS runs on.',
    });
  }
  return refuseAtTheFrontDoor(facts, 'remote access');
}

/**
 * The front-door check itself, answered `operator_only`: the last step of remote access's bar,
 * and the whole bar for turning on, or changing who gets, an MCP server every agent gets (once
 * `PATCH /api/mcp-servers/:name`'s `refuseWrite`).
 *
 * @param facts - The real inbound request's facts.
 * @param subject - What the refusal names.
 * @returns The refusal's problem, or `undefined` when the caller may go on.
 */
function refuseAtTheFrontDoor(facts: RequestFacts, subject: FrontDoorSubject): Problem | undefined {
  const refusal = refuseFrontDoorChange(facts, subject);
  return refusal ? problemBody('operator_only', { detail: refusal.error }) : undefined;
}

/**
 * Opening the person's own tunnel (`PUT /api/tunnel`): the cookie bar under login, the
 * trusted-caller bar, then the front door. It has no connection bar of its own, so a caller
 * elsewhere hears the front door's sentence, unlike {@link refuseRemoteAccessChange}.
 *
 * @param facts - The real inbound request's facts.
 * @returns The refusal's problem, or `undefined` when the caller may go on.
 */
function refuseOwnTunnelStart(facts: RequestFacts): Problem | undefined {
  const cookieRefusal = requireOperatorCookieUnderLogin(facts, 'Remote Access');
  if (cookieRefusal) return problemBody('person_only', { detail: `${cookieRefusal.error}.` });
  if (!trustedCaller(readCallerAuthority(facts))) {
    logger.warn('[Tunnel] Blocked start — an agent may not publish this machine');
    return problemBody('person_only', { detail: `${OPERATOR_ONLY_CONFIG_ERROR}.` });
  }
  return refuseAtTheFrontDoor(facts, 'remote access');
}

/** What the person bar says about a trusted code source (`routes/extensions-trusted-sources.ts`). */
const TRUST_BAR: PersonBarCopy = {
  code: 'person_only',
  subject: 'which code sources DorkOS trusts',
  agent: 'Nothing changed. Only a person trusts a source, in the app.',
};

/** What the owner bar says about unlinking the DorkOS account (`routes/cloud.ts`). */
const UNLINK_COPY: AccountOwnerCopy = {
  personOnly: 'Only you can unlink this computer from its DorkOS account, from the DorkOS app.',
  ownerOnly: 'Only the owner of this DorkOS can unlink this computer from its DorkOS account.',
};

/** What the owner bar says about the DorkOS model setup (`routes/runtimes-doe-setup.ts`). */
const MODEL_COPY: AccountOwnerCopy = {
  personOnly: 'Only the owner can change model settings.',
  ownerOnly: 'Only the owner can change model settings.',
};

/** Refuse a caller that is not at this computer, in the route's own sentence. */
function refuseElsewhere(facts: RequestFacts, detail: string): Problem | undefined {
  return isAtThisComputer(facts) ? undefined : problemBody('operator_only', { detail });
}

/**
 * Reading the owner's sign-in checks (`GET /api/owner-factors`): the front door, then a signed-in
 * session, whose id the answer needs. Past the front door a signed-in caller is this install's
 * owner, so the session is all that is left to ask for.
 *
 * @param facts - The real inbound request's facts.
 * @returns The refusal's problem, or `undefined` when the caller may go on.
 */
function refuseSignInChecks(facts: RequestFacts): Problem | undefined {
  const refused = refuseAtTheFrontDoor(facts, 'sign-in checks');
  if (refused) return refused;
  if (facts.user?.sessionId) return undefined;
  return problemBody('owner_only', { detail: 'Sign in to change sign-in checks.' });
}

/**
 * What the web may do here (`PATCH /api/session-relay/level`): the owner in person, refused
 * `operator_only` in two sentences, one for the place and one for everyone else. The place and
 * person halves run first and alone, so a hub's looser place rule never widens it.
 *
 * @param facts - The real inbound request's facts.
 * @returns The refusal's problem, or `undefined` when the caller may go on.
 */
function refuseWebChatChange(facts: RequestFacts): Problem | undefined {
  const refusal = personHereRefusal(facts);
  if (refusal === 'not-at-this-computer') {
    return problemBody('operator_only', { detail: 'Change this on the computer DorkOS runs on.' });
  }
  if (refusal === undefined && !refuseAtTheFrontDoor(facts, 'chatting from the web')) {
    return undefined;
  }
  return problemBody('operator_only', {
    detail: 'Only you can change this, in the app on this computer.',
  });
}

/**
 * Changing where packages come from (`/api/marketplace/sources`), in that route's order: a caller
 * that names no machine but lacks the person's session is told where in the app to do it, an agent
 * or an approval token is refused in the sentence written for a model, and the person changes it
 * only at this computer. It does not end in the front door: the hand route never asked it.
 *
 * @param facts - The real inbound request's facts.
 * @param action - Which write, for the sentence.
 * @returns The refusal's problem, or `undefined` when the caller may go on.
 */
function refusePackageSourceWrite(
  facts: RequestFacts,
  action: MarketplaceSourceAction
): Problem | undefined {
  const namesAMachine =
    presentsAgentIdentity(facts) || facts.headers[APPROVAL_TOKEN_HEADER] !== undefined;
  if (!namesAMachine && facts.user?.credential !== 'cookie' && personSessionRequired(facts)) {
    if (!facts.user) notePersonSessionMissing(facts);
    return problemBody('person_only', { detail: marketplaceSourceNeedsApp(action) });
  }
  if (!resolveDecisionAuthority(readCallerAuthority(facts)).allowed) {
    return problemBody('operator_only', { detail: describeMarketplaceSourceRefusal(action) });
  }
  return refuseElsewhere(facts, 'Change where packages come from on the computer DorkOS runs on.');
}

/** Each subject's one refusal function. */
const REFUSALS: Readonly<Record<FrontDoorSubject, (facts: RequestFacts) => Problem | undefined>> = {
  'remote access': refuseRemoteAccessChange,
  'MCP servers for every agent': (facts) =>
    refuseAtTheFrontDoor(facts, 'MCP servers for every agent'),
  'your own tunnel': refuseOwnTunnelStart,
  'which sources DorkOS trusts': (facts) =>
    assessPerson(facts, TRUST_BAR)?.body ??
    refuseAtTheFrontDoor(facts, 'which sources DorkOS trusts'),
  'the DorkOS account link': (facts) =>
    assessAccountOwner(facts, UNLINK_COPY) ??
    refuseAtTheFrontDoor(facts, 'the DorkOS account link'),
  'sign-in checks': refuseSignInChecks,
  "a runtime's sign-in": (facts) =>
    refuseElsewhere(facts, 'Runtime connect actions are only available on this computer.') ??
    refuseAtTheFrontDoor(facts, "a runtime's sign-in"),
  'model settings': (facts) =>
    refuseElsewhere(facts, 'Model setup is only available on this computer.') ??
    assessAccountOwner(facts, MODEL_COPY) ??
    refuseAtTheFrontDoor(facts, 'model settings'),
  'a reset of DorkOS': (facts) =>
    refuseAtTheFrontDoor(facts, 'a reset of DorkOS') &&
    problemBody('operator_only', { detail: 'Reset DorkOS in the app on the computer it runs on.' }),
  'chatting from the web': refuseWebChatChange,
  'adding a package source': (facts) => refusePackageSourceWrite(facts, 'add'),
  'removing a package source': (facts) => refusePackageSourceWrite(facts, 'remove'),
};

/**
 * Run the bar on one request.
 *
 * @param facts - The real inbound request's facts (`http/request-facts.ts`).
 * @param subject - The capability's declared subject.
 * @returns The refusal's problem, or `null` when the owner, at the front door, is asking.
 */
export function assessFrontDoor(facts: RequestFacts, subject: FrontDoorSubject): Problem | null {
  const refused = REFUSALS[subject](facts);
  if (!refused) return null;
  logger.debug('[front-door-bar] refused', { subject, code: refused.code });
  return refused;
}
