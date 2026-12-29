/**
 * The `space-owner` caller bar (`http.callerBar: 'space-owner'`, DOR-4978): only the owner of this
 * DorkOS, signed in or at this computer, may use its connections to spaces. The hand routes and the
 * mount both run {@link assessSpaceOwner}, so every caller hears the same code and sentence. It asks
 * for a writer even on a read: the answers are the owner's own.
 *
 * @module routes/space-owner-bar
 */
import { createHash } from 'node:crypto';
import { problemBody } from '@dorkos/http-kit';
import type { HttpSurface, SpaceOwnerCheck } from '@dorkos/shared/capabilities';
import type { Problem } from '@dorkos/shared/problem';

import type { RequestFacts } from '../http/request-facts.js';
import { clearsTheAgentBar, requireOperatorCookieUnderLogin } from '../lib/caller-authority.js';
import { assessPerson, type PersonBarCopy } from '../lib/http/person-bar.js';
import { presentsProgramCredential } from '../lib/http/program-credential.js';
import { isAtThisComputer } from '../services/core/auth/gate-policy.js';
import { readOwnerAccount } from '../services/core/auth/index.js';
import { spaceOwnerPassed } from '../services/core/capabilities/context/passes/space-owner-pass.js';
import { getRoomService } from '../services/rooms/index.js';
import type { CallerBarCheck } from './capability-person-bars.js';
import { resolveCaller } from './room-caller.js';

/** The owner's local author id, or the problem the caller is refused with. */
type SpaceOwnerOutcome =
  { readonly ok: true; readonly owner: string } | { readonly ok: false; readonly problem: Problem };

/**
 * Whether a caller is this DorkOS's owner, for its connections to spaces.
 *
 * @param facts - The real request's facts.
 */
export function assessSpaceOwner(facts: RequestFacts): SpaceOwnerOutcome {
  const refuse = (code: Parameters<typeof problemBody>[0], detail: string): SpaceOwnerOutcome => ({
    ok: false,
    problem: problemBody(code, { detail }),
  });
  const cookieRefusal = requireOperatorCookieUnderLogin(facts, 'space connections');
  if (cookieRefusal) return refuse('person_only', `${cookieRefusal.error}.`);
  if (!facts.user && !isAtThisComputer(facts)) {
    return refuse('operator_only', 'Manage space connections from the computer DorkOS runs on.');
  }
  let caller;
  try {
    caller = resolveCaller(facts, 'write', 'space-connections');
  } catch {
    return refuse('person_only', 'An agent can’t manage space connections.');
  }
  if (!getRoomService().authorRegistry.isOwner(caller.id, readOwnerAccount()?.id ?? null)) {
    return refuse('owner_only', 'Only the owner of this DorkOS can manage space connections.');
  }
  const expectedOwner = facts.headers['x-dorkos-community-owner'];
  if (expectedOwner && String(expectedOwner) !== caller.id) {
    return refuse('owner_changed', 'The owner of this DorkOS changed. Reload to see their spaces.');
  }
  return { ok: true, owner: caller.id };
}

/** What a space's settings, members and rules say to a caller that is not the person at the app. */
const SPACE_SETTINGS_BAR: PersonBarCopy = {
  code: 'person_only',
  subject: 'a space’s settings',
  agent: 'Only a person can read a space’s settings, not an agent.',
};

/**
 * Refuse everyone but the person at the app, a key of any kind included, so an API key never reads
 * a space's settings in any posture (`person-only`).
 *
 * @param facts - The real request's facts.
 * @returns The refusal, or `null` when the person at the app is asking.
 */
export function assessSpaceReader(facts: RequestFacts): Problem | null {
  const refusal = assessPerson(facts, SPACE_SETTINGS_BAR);
  if (refusal) return refusal.body;
  if (facts.user?.credential === 'api-key' || presentsProgramCredential(facts)) {
    return problemBody(SPACE_SETTINGS_BAR.code, {
      detail: 'Read a space’s settings in the app, not with a key.',
    });
  }
  return null;
}

/**
 * Refuse an agent, or the holder of an approval token, what only the owner does in a space
 * (`no-agents`).
 *
 * @param facts - The real request's facts.
 */
function assessNoAgents(facts: RequestFacts): Problem | null {
  if (clearsTheAgentBar(facts)) return null;
  return problemBody('person_only', { detail: 'Only you can do this in a space, not an agent.' });
}

/**
 * The bar for a surface that declares it, on whichever request it is handed. Its tag holds a hash
 * of the owner, so a call one owner asked for is never confirmed as another's.
 *
 * @param http - The capability's HTTP surface.
 */
export function spaceOwnerCheck(http: HttpSurface): CallerBarCheck {
  const extra: SpaceOwnerCheck | undefined = http.spaceOwnerCheck;
  return (facts) => {
    const first = extra === 'person-only' ? assessSpaceReader(facts) : null;
    if (first) return { ok: false, problem: first };
    const outcome = assessSpaceOwner(facts);
    if (!outcome.ok) return outcome;
    const last = extra === 'no-agents' ? assessNoAgents(facts) : null;
    if (last) return { ok: false, problem: last };
    const who = createHash('sha256').update(outcome.owner).digest('hex');
    return {
      ok: true,
      tag: `space-owner-bar:${who}`,
      passes: { personBar: spaceOwnerPassed(outcome.owner) },
    };
  };
}
