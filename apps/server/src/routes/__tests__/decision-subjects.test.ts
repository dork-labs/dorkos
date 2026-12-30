/**
 * The `decision-authority` bar's subjects (`http.decisionSubject`): for every kind of caller, a
 * capability declaring one answers on its REST path and on `/invoke` with the status, code and
 * sentence of that subject's own route, a hand route or the capability that replaced it
 * (`settings-door-bars.test.ts` pins those answers; `retired-marketplace-bars.ts` keeps the
 * marketplace's), asked side by side, and lets the same callers past. A capability that names
 * none keeps the permission writes' bars and their one sentence.
 */
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { problemBody, sendProblem } from '@dorkos/http-kit';
import { noopLogger } from '@dorkos/shared/logger';
import {
  DECISION_AUTHORITY_REFUSAL,
  DECISION_SUBJECTS,
  type DecisionSubject,
  type HttpSurface,
} from '@dorkos/shared/capabilities';

import type { ApiEnv } from '../../http/api-chain.js';
import { honoRequestFacts } from '../../http/request-facts.js';
import {
  readCallerAuthority,
  requireOperatorCookieUnderLogin,
} from '../../lib/caller-authority.js';
import { resolveDecisionAuthority } from '../../services/core/approvals/index.js';
import {
  decisionOfPass,
  requirePersonDecision,
  type DocRoutePersonDecision,
} from '../../services/canvas/doc-channel/route-controls/person-decision.js';
import { decisionAuthorityPassed } from '../../services/core/capabilities/context/decision-authority-pass.js';
import {
  composeRegistry,
  type CapabilityDefinition,
  type CapabilityHandlerContext,
} from '../../services/core/capabilities/index.js';
import { assertNarrowDeclarations } from '../../services/core/capabilities/declarations/narrow-declarations.js';
import { personBarPassed } from '../../services/core/capabilities/context/owner-authority.js';
import { createCanvasDocRouteControlRoutes } from '../canvas-doc-route-controls.js';
import type { CapabilityDoorPorts } from '../capability-dispatch.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import {
  barParityHarness,
  barredCapability,
  CALLERS,
  expectParity,
  type HandRoute,
} from './bar-parity-harness.js';
import { retiredMarketplaceBars } from './retired-marketplace-bars.js';
import { retiredRuntimeBars } from './retired-runtime-bars.js';
import { instructionsViewRoutes } from './settings-door-routes.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

// These routes are capabilities now, so their own checks are written out for this test.
const AT_MARKETPLACE = { at: '/api/marketplace', routes: retiredMarketplaceBars } as const;
const AT_RUNTIMES = { at: '/api/runtimes', routes: retiredRuntimeBars } as const;

/**
 * A person's answers are asked by capabilities alone, so their hand route is written out here: the
 * approval answer's two bars, with the route's own sentence for an API key.
 */
const answering = (path: string, subject: DecisionSubject, detail: string) => () =>
  new Hono<ApiEnv>().post(path, (c) => {
    const facts = honoRequestFacts(c);
    const authority = resolveDecisionAuthority(readCallerAuthority(facts));
    if (!authority.allowed) {
      const code = authority.code === 'AUTH_REQUIRED' ? 'unauthenticated' : 'person_only';
      return sendProblem(c, problemBody(code, { detail: authority.error }));
    }
    if (requireOperatorCookieUnderLogin(facts, subject)) {
      return sendProblem(c, problemBody('person_only', { detail }));
    }
    return c.json({ ok: true });
  });
const IN_THE_APP = 'Answer this inside DorkOS, signed in. An API key can’t answer for you.';

/** Each subject's own route, and what it answers an agent and an API key with login on. */
const SUBJECTS: Record<DecisionSubject, HandRoute & { agent: string; key: string }> = {
  'agent instructions': {
    method: 'GET',
    at: '',
    // A runtime it does not know, so a person is refused by the query, past the bar.
    url: '/api/agent-instructions?runtime=made-up',
    routes: instructionsViewRoutes,
    agent: 'person_only',
    key: 'person_only',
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
  'which document routes are on': {
    // Turning a route off, which stays a hand route behind the same two bars.
    method: 'DELETE',
    at: '/api/canvas/docs',
    url: '/made-up/routes/made-up/grant',
    // No document channel, so a person is told it is away, past the bar.
    routes: () => createCanvasDocRouteControlRoutes(() => undefined),
    agent: 'person_only',
    key: 'person_only',
  },
  'declined hooks': {
    method: 'POST',
    at: '/api/approvals',
    url: '/made-up/ask-again',
    routes: answering('/:id/ask-again', 'declined hooks', IN_THE_APP),
    agent: 'person_only',
    key: 'person_only',
  },
  'an approval': {
    method: 'POST',
    at: '/api/approvals',
    url: '/made-up/decision',
    routes: answering('/:id/decision', 'an approval', IN_THE_APP),
    agent: 'person_only',
    key: 'person_only',
  },
  'whether a tool runs': {
    method: 'POST',
    at: '/api/sessions',
    url: '/not-a-chat/answers',
    routes: answering(
      '/:id/answers',
      'whether a tool runs',
      'A program with an API key can’t answer. Open DorkOS and answer it there.'
    ),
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

/** Every caller, but for the network where the hand route refuses it before asking who calls. */
const callersOf = (subject: DecisionSubject) =>
  Object.entries(CALLERS).filter(
    ([, who]) => subject !== 'which document routes are on' || who.ingress !== 'lan'
  );

describe.each(rows)('$subject', ({ subject, hand, id }) => {
  it.each(callersOf(subject))('%s: its route’s own answer, on both doors', async (_kind, who) => {
    ran.mockClear();
    const answer = await harness.ask(who, id, hand);
    expect(ran).toHaveBeenCalledTimes(expectParity(who, hand, answer));
  });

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

describe('which document routes are on', () => {
  const decisions: unknown[] = [];
  const actors: string[] = [];
  const capability = {
    ...barredCapability('testdecides.route', 'PUT', {
      callerBar: 'decision-authority',
      decisionSubject: 'which document routes are on',
      documentActor: 'write',
      stepUp: { kind: 'setting', subject: 'which document routes are on' },
    }),
    tier: 'act' as const,
    stepUpHold: {
      action: 'canvas.route-approve' as const,
      statement: () => ({ target: 'made-up', input: {}, reason: 'Allow a made-up route.' }),
    },
    invoke: async (_deps: unknown, _input: unknown, context: CapabilityHandlerContext) => {
      context.documentActor!();
      decisions.push(decisionOfPass(context.personBar));
      return { ran: true };
    },
  } as unknown as CapabilityDefinition;
  const registry = composeRegistry([{ name: 'testdecides', capabilities: [capability] }], {
    logger: noopLogger,
  });
  const ports: CapabilityDoorPorts = {
    documentActor: (facts) => {
      actors.push(facts.ingress);
      return {} as never;
    },
  };
  const owner = frontDoorStepUpHarness(() => [
    {
      path: '/',
      routes: createCapabilityHttpRoutes({
        registry: () => registry,
        capabilities: [capability],
        ports,
      }),
    },
  ]);

  it('says the hand route’s own words to the network, before it asks who is calling', async () => {
    const rest = await owner.call('put', '/api/testdecides.route', 'lan').send({});
    expect(rest.status).toBe(403);
    expect(rest.body).toMatchObject({
      code: 'not_from_network',
      detail: 'Allow document routes at this computer.',
    });
  });

  it('holds the call, then hands the confirming person’s own decision to the document', async () => {
    const held = await owner.call('put', '/api/testdecides.route').send({});
    expect([held.status, decisions, actors]).toEqual([428, [], []]);
    expect((await owner.confirm(held.body.heldActionId)).status).toBe(200);
    expect(actors).toHaveLength(1);
    const [decision] = decisions as [DocRoutePersonDecision];
    expect(decision).toMatchObject({ posture: 'signed-in-operator' });
    expect(decision.decidedByUserId).toBe(decision.user!.userId);
    expect(() => requirePersonDecision(decision)).not.toThrow();
  });

  it('mints no decision from another subject’s pass, or a copy of this one’s', () => {
    const subject = 'which document routes are on';
    const pass = decisionAuthorityPassed('person', 'local-trust', undefined, subject);
    expect(decisionOfPass(pass)).toEqual({ posture: 'local-trust' });
    for (const other of [
      { ...pass },
      personBarPassed('person'),
      decisionAuthorityPassed('person', 'local-trust'),
      decisionAuthorityPassed('person', 'local-trust', undefined, 'declined hooks'),
    ]) {
      expect(decisionOfPass(other)).toBeUndefined();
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
    expect(compose({ decisionSubject: 'keeping changed files' })).toThrow(
      /names a decision subject but not the decision-authority bar/
    );
  });
});
