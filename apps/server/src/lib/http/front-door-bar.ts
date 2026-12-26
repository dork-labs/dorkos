/**
 * The `front-door` caller bar (`http.callerBar: 'front-door'`, DOR-4978): the owner-only front
 * door, for one declared subject (`http.frontDoorSubject`).
 *
 * Each subject is the one refusal function its hand routes run, kept here so the bar and the
 * routes that stay by hand call the same code: the same order, status, code and sentence for
 * every caller, ending in `refuseFrontDoorChange` (`lib/caller-authority.ts`). Nothing is chosen
 * from the request or the input; a subject not on the closed list (`FRONT_DOOR_SUBJECTS`) does
 * not compose.
 *
 * It decides only on the real inbound request it is handed. The capability mount hands it the
 * request's own facts on the REST path and on `/invoke`; no other door can, so below the mount a
 * capability behind this bar is refused (`context/owner-authority.ts`).
 *
 * @module lib/http/front-door-bar
 */
import type { FrontDoorSubject } from '@dorkos/shared/capabilities';
import type { Problem } from '@dorkos/shared/problem';
import { problemBody, type ProblemStatus } from '@dorkos/http-kit';
import type { RequestFacts } from '../../http/request-facts.js';
import {
  readCallerAuthority,
  refuseFrontDoorChange,
  requireOperatorCookieUnderLogin,
} from '../caller-authority.js';
import { logger } from '../logger.js';
import { assessPerson, type PersonBarCopy } from './person-bar.js';
import { trustedCaller } from '../../services/core/capabilities/trusted-caller.js';
import { OPERATOR_ONLY_CONFIG_ERROR } from '../../services/core/operator/config-write-policy.js';
import { isAtThisComputer, isOnEncryptedConnection } from '../../services/core/auth/gate-policy.js';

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

/** What an agent, another site or a signed-out caller is told about the trusted sources. */
const TRUST_BAR = {
  code: 'person_only',
  subject: 'which code sources DorkOS trusts',
  agent: 'Nothing changed. Only a person trusts a source, in the app.',
} as const satisfies PersonBarCopy;

/**
 * The two bars a change to the trusted code sources clears (once
 * `routes/extensions-trusted-sources.ts`), in this order: the person bar every mini app write
 * runs, then the front-door check, since a trusted source is a package source setting.
 *
 * @param facts - The real inbound request's facts.
 * @returns The refusal's problem, or `undefined` when the caller may go on.
 */
function refuseTrustedSourceChange(facts: RequestFacts): Problem | undefined {
  return (
    assessPerson(facts, TRUST_BAR)?.body ??
    refuseAtTheFrontDoor(facts, 'which sources DorkOS trusts')
  );
}

/** Each subject's one refusal function, shared with the hand routes that stay. */
const REFUSALS: Readonly<Record<FrontDoorSubject, (facts: RequestFacts) => Problem | undefined>> = {
  'remote access': refuseRemoteAccessChange,
  'MCP servers for every agent': (facts) =>
    refuseAtTheFrontDoor(facts, 'MCP servers for every agent'),
  'which sources DorkOS trusts': refuseTrustedSourceChange,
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
