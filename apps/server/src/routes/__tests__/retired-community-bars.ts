/**
 * The checks the space connection hand routes ran before they became capabilities (DOR-4978),
 * written out as each had them, for the caller-bar parity test to hold the mount against: the
 * owner's own check, the one the space settings reads asked first, and the one the conduct routes
 * asked last. Past them each answers `400`.
 *
 * @module routes/__tests__/retired-community-bars
 */
import { Hono, type Context } from 'hono';
import { problem, sendProblem } from '@dorkos/http-kit';

import type { ApiEnv } from '../../http/api-chain.js';
import { honoRequestFacts } from '../../http/request-facts.js';
import { clearsTheAgentBar, requireOperatorCookieUnderLogin } from '../../lib/caller-authority.js';
import { assessPerson } from '../../lib/http/person-bar.js';
import { presentsProgramCredential } from '../../lib/http/program-credential.js';
import { isAtThisComputer } from '../../services/core/auth/gate-policy.js';
import { readOwnerAccount } from '../../services/core/auth/index.js';
import { getRoomService } from '../../services/rooms/index.js';
import { resolveCaller } from '../room-caller.js';

/** The owner's author id, or the refusal. */
function owner(c: Context<ApiEnv>): string | Response {
  const facts = honoRequestFacts(c);
  const cookieRefusal = requireOperatorCookieUnderLogin(facts, 'space connections');
  if (cookieRefusal) return problem(c, 'person_only', { detail: `${cookieRefusal.error}.` });
  if (!facts.user && !isAtThisComputer(facts)) {
    return problem(c, 'operator_only', {
      detail: 'Manage space connections from the computer DorkOS runs on.',
    });
  }
  let caller;
  try {
    caller = resolveCaller(facts, 'write', 'space-connections');
  } catch {
    return problem(c, 'person_only', { detail: 'An agent can’t manage space connections.' });
  }
  if (!getRoomService().authorRegistry.isOwner(caller.id, readOwnerAccount()?.id ?? null)) {
    return problem(c, 'owner_only', {
      detail: 'Only the owner of this DorkOS can manage space connections.',
    });
  }
  const expectedOwner = c.req.header('x-dorkos-community-owner');
  if (expectedOwner && expectedOwner !== caller.id) {
    return problem(c, 'owner_changed', {
      detail: 'The owner of this DorkOS changed. Reload to see their spaces.',
    });
  }
  return caller.id;
}

/** The space settings reads' first check. */
function notThePerson(c: Context<ApiEnv>): Response | null {
  const facts = honoRequestFacts(c);
  const refusal = assessPerson(facts, {
    code: 'person_only',
    subject: 'a space’s settings',
    agent: 'Only a person can read a space’s settings, not an agent.',
  });
  if (refusal) return sendProblem(c, refusal.body);
  if (facts.user?.credential === 'api-key' || presentsProgramCredential(facts)) {
    return problem(c, 'person_only', {
      detail: 'Read a space’s settings in the app, not with a key.',
    });
  }
  return null;
}

/** The three checks as three routes: `/plain`, `/settings` and `/conduct`. */
export function retiredCommunityBars(): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  const past = (c: Context<ApiEnv>) => problem(c, 'invalid_request', { detail: 'Past the bar.' });
  router.all('/plain', (c) => {
    const who = owner(c);
    return typeof who === 'string' ? past(c) : who;
  });
  router.get('/settings', (c) => {
    const refused = notThePerson(c);
    if (refused) return refused;
    const who = owner(c);
    return typeof who === 'string' ? past(c) : who;
  });
  router.post('/conduct', (c) => {
    const who = owner(c);
    if (typeof who !== 'string') return who;
    if (!clearsTheAgentBar(honoRequestFacts(c))) {
      return problem(c, 'person_only', {
        detail: 'Only you can do this in a space, not an agent.',
      });
    }
    return past(c);
  });
  return router;
}
