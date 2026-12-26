/**
 * The `decision-authority` bar's subjects (`http.decisionSubject`): for every kind of caller, a
 * capability declaring one answers on its REST path and on `/invoke` with the status, code and
 * sentence of that subject's hand route, asked side by side, and lets the same callers past. A
 * capability that names none keeps the permission writes' bars and their one sentence.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  DECISION_AUTHORITY_REFUSAL,
  DECISION_SUBJECTS,
  type DecisionSubject,
  type HttpSurface,
} from '@dorkos/shared/capabilities';

import { assertNarrowDeclarations } from '../../services/core/capabilities/declarations/narrow-declarations.js';
import { personBarPassed } from '../../services/core/capabilities/context/owner-authority.js';
import { createAgentInstructionsRoutes } from '../agent-instructions.js';
import { createHarnessRoutes } from '../harness.js';
import { createMarketplaceRoutes } from '../marketplace.js';
import {
  barParityHarness,
  barredCapability,
  CALLERS,
  expectParity,
  type HandRoute,
} from './bar-parity-harness.js';
import { retiredRuntimeBars } from './retired-runtime-bars.js';

const harnessRoutes = () => createHarnessRoutes({ dorkHome: '/nowhere' });
const marketplace = () =>
  createMarketplaceRoutes({ dorkHome: '/nowhere', heldBackCards: {} } as never);
const AT_MARKETPLACE = { at: '/api/marketplace', routes: marketplace } as const;
// The routes are capabilities now, so their own checks are written out for this test.
const AT_RUNTIMES = { at: '/api/runtimes', routes: retiredRuntimeBars } as const;
const AT_HARNESS = { at: '/api/harness', routes: harnessRoutes } as const;

/** Each subject's hand route, and what it answers an agent and an API key with login on. */
const SUBJECTS: Record<DecisionSubject, HandRoute & { agent: string; key: string }> = {
  'agent instructions': {
    method: 'GET',
    at: '/api',
    // A runtime it does not know, so a person is refused by the query, past the bar.
    url: '/agent-instructions?runtime=made-up',
    routes: () => createAgentInstructionsRoutes({} as never),
    agent: 'person_only',
    key: 'person_only',
  },
  'syncing agent files': {
    method: 'POST',
    url: '/syncs',
    ...AT_HARNESS,
    agent: 'person_only',
    key: 'past the bar',
  },
  'moving a skill': {
    method: 'POST',
    url: '/adopt',
    ...AT_HARNESS,
    agent: 'person_only',
    key: 'past the bar',
  },
  'unlinking a dev link': {
    method: 'DELETE',
    url: '/dev-links/made-up',
    ...AT_MARKETPLACE,
    agent: 'operator_only',
    key: 'person_only',
  },
  'a held-back package': {
    method: 'POST',
    url: '/held-back/made-up/decision',
    ...AT_MARKETPLACE,
    agent: 'operator_only',
    key: 'person_only',
  },
  'keeping changed files': {
    method: 'POST',
    url: '/packages/made-up/keep-files',
    ...AT_MARKETPLACE,
    agent: 'operator_only',
    key: 'person_only',
  },
  "an account's usage check": {
    method: 'POST',
    url: '/claude-code/accounts/made-up/usage-checks',
    ...AT_RUNTIMES,
    agent: 'person_only',
    key: 'person_only',
  },
  'which account folders are hidden': {
    method: 'POST',
    url: '/claude-code/accounts/found/dismiss',
    ...AT_RUNTIMES,
    agent: 'person_only',
    key: 'person_only',
  },
};

const ran = vi.fn();
const rows = DECISION_SUBJECTS.map((subject, n) => {
  const id = `testdecides.s${n}` as const;
  const http = { callerBar: 'decision-authority', decisionSubject: subject } as const;
  const hand = SUBJECTS[subject];
  return { subject, hand, id, capability: barredCapability(id, hand.method, http, ran) };
});
const PLAIN = 'testdecides.plain';
const harness = barParityHarness([
  ...rows.map((row) => row.capability),
  barredCapability(PLAIN, 'GET', { callerBar: 'decision-authority' }, ran),
]);

/** What an answer's code is, or that it got past the bar. */
const codeOf = (answer: unknown): unknown =>
  typeof answer === 'string' ? answer : (answer as { code: unknown }).code;

describe.each(rows)('$subject', ({ hand, id }) => {
  it.each(Object.entries(CALLERS))(
    '%s: the hand route’s own answer, on both doors',
    async (_kind, who) => {
      ran.mockClear();
      const answer = await harness.ask(who, id, hand);
      expect(ran).toHaveBeenCalledTimes(expectParity(who, hand, answer));
    }
  );

  it('refuses an agent, and answers a key and the owner as its route does', async () => {
    const agent = await harness.ask(CALLERS['an agent, first run']!, id, hand);
    expect(codeOf(agent.rest)).toBe(hand.agent);
    const key = await harness.ask(CALLERS['a verified key, login on']!, id, hand);
    expect(codeOf(key.rest)).toBe(hand.key);
    const owner = await harness.ask(CALLERS['the owner’s cookie, login on']!, id, hand);
    expect(owner.rest).toBe('past the bar');
  });

  it('is refused below the mount, with no pass or another bar’s', async () => {
    for (const context of [{}, { personBar: personBarPassed('person') }]) {
      await expect(harness.registry.invoke(id, {}, context)).rejects.toMatchObject({
        payload: { code: 'PERSON_ONLY' },
      });
    }
  });
});

describe('a surface that names no subject', () => {
  it('keeps the permission writes’ one sentence', async () => {
    const hand = SUBJECTS['agent instructions'];
    const agent = await harness.ask(CALLERS['an agent, first run']!, PLAIN, hand);
    const refused = { status: 403, code: 'person_only', detail: DECISION_AUTHORITY_REFUSAL };
    expect([agent.rest, agent.invoke]).toEqual([refused, refused]);
  });
});

describe('compose', () => {
  const compose = (http: Partial<HttpSurface>) => () =>
    assertNarrowDeclarations(barredCapability('testdecides.made', 'POST', http) as never);

  it('refuses a subject off the closed list, and one without the bar', () => {
    expect(
      compose({ callerBar: 'decision-authority', decisionSubject: 'the lights' as never })
    ).toThrow(/subject is from the closed list/);
    expect(compose({ decisionSubject: 'moving a skill' })).toThrow(
      /names a decision subject but not the decision-authority bar/
    );
  });
});
