/**
 * The `decision-authority` bar's subjects (`http.decisionSubject`): for every kind of caller, a
 * capability declaring one answers on its REST path and on `/invoke` with the status, code and
 * sentence of that subject's hand route, asked side by side, and lets the same callers past. A
 * capability that names none keeps the permission writes' bars and their one sentence.
 */
import { describe, expect, it, vi } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import {
  DECISION_AUTHORITY_REFUSAL,
  DECISION_SUBJECTS,
  type DecisionSubject,
  type HttpSurface,
} from '@dorkos/shared/capabilities';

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
import { createAgentInstructionsRoutes } from '../agent-instructions.js';
import { createApprovalsRoutes } from '../approvals.js';
import { createCanvasDocRouteControlRoutes } from '../canvas-doc-route-controls.js';
import type { CapabilityDoorPorts } from '../capability-dispatch.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createHarnessRoutes } from '../harness.js';
import { createMarketplaceRoutes } from '../marketplace.js';
import { createRuntimesRoutes } from '../runtimes.js';
import { createSessionAnswerRoutes } from '../session-answers.js';
import {
  barParityHarness,
  barredCapability,
  CALLERS,
  expectParity,
  type HandRoute,
} from './bar-parity-harness.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

const harnessRoutes = () => createHarnessRoutes({ dorkHome: '/nowhere' });
const marketplace = () =>
  createMarketplaceRoutes({ dorkHome: '/nowhere', heldBackCards: {} } as never);
const AT_MARKETPLACE = { at: '/api/marketplace', routes: marketplace } as const;
const AT_RUNTIMES = { at: '/api/runtimes', routes: createRuntimesRoutes } as const;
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
  'which document routes are on': {
    method: 'PUT',
    at: '/api/canvas/docs',
    url: '/made-up/routes/made-up/grant',
    // No document channel, so a person is told it is away, past the bar.
    routes: () => createCanvasDocRouteControlRoutes(() => undefined),
    agent: 'person_only',
    key: 'person_only',
  },
  'declined hooks': {
    method: 'GET',
    at: '/api/approvals',
    // A size it does not take, so a person is refused by the query, past the bar.
    url: '/declined-hooks?limit=none',
    routes: () => createApprovalsRoutes({} as never),
    agent: 'person_only',
    key: 'person_only',
  },
  'whether a tool runs': {
    method: 'POST',
    at: '/api/sessions',
    url: '/not-a-chat/answers',
    routes: () => createSessionAnswerRoutes(),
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
  it.each(callersOf(subject))(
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
    {
      path: '/api/canvas/docs',
      routes: createCanvasDocRouteControlRoutes(() => undefined),
    },
  ]);

  it('says the hand route’s own words to the network, before it asks who is calling', async () => {
    const hand = await owner.call('put', '/api/canvas/docs/d/routes/r/grant', 'lan').send({});
    const rest = await owner.call('put', '/api/testdecides.route', 'lan').send({});
    expect([rest.status, rest.body]).toEqual([hand.status, hand.body]);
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
    expect(compose({ decisionSubject: 'moving a skill' })).toThrow(
      /names a decision subject but not the decision-authority bar/
    );
  });
});
