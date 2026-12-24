/**
 * The `decision-authority` bar (DOR-4978): the permission writes' two bars, as the permission hand
 * routes ran them, so the mount and the routes that stay refuse the same callers in the same
 * words. With login on: nobody signed in is `401 unauthenticated`, an API key is `person_only`,
 * a browser session passes as signed in. In every posture an agent's header and an approval token
 * are refused.
 */
import { describe, expect, it } from 'vitest';
import { DECISION_AUTHORITY_REFUSAL } from '@dorkos/shared/capabilities';

import type { RequestUser } from '../../services/core/auth/session-gate.js';
import { requestFactsFor } from '../../http/__tests__/described-request.js';
import { assessDecisionAuthority } from '../http/decision-authority-bar.js';

const KEY: RequestUser = { userId: 'user_program', credential: 'api-key', credentialId: 'key-1' };
const COOKIE: RequestUser = { userId: 'user_owner', credential: 'cookie' };
const on = () => true;
const off = () => false;

/** The refusal's code and sentence, or the posture a pass rests on. */
async function verdict(
  described: Parameters<typeof requestFactsFor>[0],
  login: () => boolean
): Promise<string> {
  const outcome = assessDecisionAuthority(await requestFactsFor(described), login);
  if (outcome.ok) return outcome.posture;
  expect(outcome.problem.detail).toBe(DECISION_AUTHORITY_REFUSAL);
  return outcome.problem.code;
}

describe('the decision-authority bar', () => {
  it.each([
    ['an agent naming itself', { headers: { 'x-dorkos-agent': 'dork_unverifiable' } }],
    ['the holder of an approval token', { headers: { 'x-dorkos-approval': 'tok' } }],
  ])('refuses %s, login on or off', async (_who, described) => {
    expect(await verdict(described, off)).toBe('person_only');
    expect(await verdict({ ...described, user: COOKIE }, on)).toBe('person_only');
  });

  it('with login on, answers nobody signed in 401 and refuses an API key', async () => {
    expect(await verdict({}, on)).toBe('unauthenticated');
    expect(await verdict({ user: KEY }, on)).toBe('person_only');
  });

  it('passes a browser session as signed in, and anyone here with login off', async () => {
    expect(await verdict({ user: COOKIE }, on)).toBe('signed-in-operator');
    expect(await verdict({}, off)).toBe('local-trust');
  });
});
