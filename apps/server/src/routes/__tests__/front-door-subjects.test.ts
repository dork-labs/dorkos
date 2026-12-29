/**
 * The `front-door` bar's subjects: for every kind of caller, a capability declaring the subject
 * answers on its REST path and on `/invoke` with the status, code and sentence of that subject's
 * own route, a hand route or the capability that replaced it (`settings-door-bars.test.ts` pins
 * those answers), asked side by side, and lets the same callers past. `front-door-bar.test.ts`
 * pins the bar itself and the subjects other capabilities serve.
 */
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { FrontDoorSubject } from '@dorkos/shared/capabilities';

import type { ApiEnv } from '../../http/api-chain.js';
import { assertNarrowDeclarations } from '../../services/core/capabilities/declarations/narrow-declarations.js';
import { refuseCredentialChange } from '../runtimes-http.js';
import { createSessionRelayRoutes } from '../session-relay.js';
import {
  barParityHarness,
  barredCapability,
  CALLERS,
  expectParity,
  type HandRoute,
} from './bar-parity-harness.js';
import {
  handNetworkRoutes,
  ownerFactorsRoutes,
  tunnelOpenRoutes,
  unlinkRoutes,
} from './settings-door-routes.js';

/** Each subject with a route that runs it, and what that route tells an agent. */
const SUBJECTS: Partial<Record<FrontDoorSubject, HandRoute & { agent: string }>> = {
  'your own tunnel': {
    method: 'PUT',
    at: '',
    url: '/api/tunnel',
    routes: tunnelOpenRoutes,
    agent: 'Only a person can change those settings.',
  },
  'the DorkOS account link': {
    method: 'DELETE',
    at: '',
    url: '/api/cloud/account-link',
    routes: unlinkRoutes,
    agent: 'Only you can unlink this computer from its DorkOS account, from the DorkOS app.',
  },
  'sign-in checks': {
    method: 'GET',
    at: '',
    url: '/api/owner-factors',
    routes: ownerFactorsRoutes,
    agent: 'Only the owner can change sign-in checks, in the app.',
  },
  "a runtime's sign-in": {
    method: 'POST',
    at: '/api/runtimes',
    url: '/made-up/sign-in',
    // The check OpenRouter's sign-in runs, with nothing after it.
    routes: () =>
      new Hono<ApiEnv>().post(
        '/made-up/sign-in',
        (c) => refuseCredentialChange(c) ?? c.body(null, 204)
      ),
    agent: "Only the owner can change a runtime's sign-in, in the app.",
  },
  'network access': {
    method: 'POST',
    at: '/api/made-up',
    url: '',
    routes: handNetworkRoutes,
    agent: 'Only a person can change those settings.',
  },
  'chatting from the web': {
    // `PATCH /level` is on the mount (`session-relay.set_level`); resuming keeps the same bar.
    method: 'POST',
    at: '/api/session-relay',
    url: '/resume',
    routes: () =>
      createSessionRelayRoutes({
        isHub: () => false,
        enabled: () => true,
        ownerExists: () => false,
        passkeys: {},
      } as never),
    agent: 'Only you can change this, in the app on this computer.',
  },
};

/** The routes a hub answers before any person check, so its callers never reach the bar there. */
const CLOSED_ON_A_HUB: readonly string[] = ['the DorkOS account link'];

const ran = vi.fn();
const rows = Object.entries(SUBJECTS).map(([subject, hand], n) => {
  const id = `testdoor.s${n}` as const;
  const http = { callerBar: 'front-door', frontDoorSubject: subject as FrontDoorSubject } as const;
  return { subject, hand: hand!, id, capability: barredCapability(id, hand!.method, http, ran) };
});
const harness = barParityHarness(rows.map((row) => row.capability));

describe.each(rows)('$subject', ({ subject, hand, id }) => {
  const callers = Object.entries(CALLERS).filter(
    ([, who]) => !(who.hub && CLOSED_ON_A_HUB.includes(subject))
  );

  it.each(callers)('%s: its route’s own answer, on both doors', async (_kind, who) => {
    ran.mockClear();
    const answer = await harness.ask(who, id, hand);
    expect(ran).toHaveBeenCalledTimes(expectParity(who, hand, answer));
  });

  it('refuses an agent, and lets the owner at this computer past', async () => {
    const agent = await harness.ask(CALLERS['an agent, first run']!, id, hand);
    expect(agent.rest).toMatchObject({ status: 403, detail: hand.agent });
    const owner = await harness.ask(CALLERS['the owner’s cookie, login on']!, id, hand);
    expect(owner.rest).toBe('past the bar');
  });

  it('is refused below the mount', async () => {
    await expect(harness.registry.invoke(id, {}, {})).rejects.toMatchObject({
      payload: { code: 'PERSON_ONLY' },
    });
  });
});

it('gives the bar asked per call to the network access switch alone, even beside a bar', () => {
  const http = {
    callerBar: 'front-door',
    frontDoorSubject: 'network access',
    requestFacts: ['frontDoorPerCall'],
  } as const;
  expect(() =>
    assertNarrowDeclarations(barredCapability('testdoor.made', 'POST', http, vi.fn()) as never)
  ).toThrow(/asked per call/);
});
