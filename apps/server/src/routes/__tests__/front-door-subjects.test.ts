/**
 * The `front-door` bar's subjects that a hand route still serves: for every kind of caller, a
 * capability declaring the subject answers on its REST path and on `/invoke` with the status, code
 * and sentence of that hand route's own person check, asked side by side, and lets the same
 * callers past. `front-door-bar.test.ts` pins the bar itself and its two served subjects.
 */
import { describe, expect, it, vi } from 'vitest';
import type { FrontDoorSubject } from '@dorkos/shared/capabilities';

import { createAdminRoutes } from '../admin.js';
import cloudRoutes from '../cloud.js';
import { createExtensionsRoutes } from '../extensions.js';
import { createMarketplaceRoutes } from '../marketplace.js';
import { createOwnerFactorRoutes } from '../owner-factors.js';
import { createRuntimesRoutes } from '../runtimes.js';
import { createSessionRelayRoutes } from '../session-relay.js';
import tunnelRoutes from '../tunnel.js';
import {
  barParityHarness,
  barredCapability,
  CALLERS,
  expectParity,
  type HandRoute,
} from './bar-parity-harness.js';

const extensions = () => createExtensionsRoutes({} as never);
const marketplace = () =>
  createMarketplaceRoutes({ dorkHome: '/nowhere', heldBackCards: {} } as never);

/** Each subject with a hand route that runs it, and what that route tells an agent. */
const SUBJECTS: Partial<Record<FrontDoorSubject, HandRoute & { agent: string }>> = {
  'your own tunnel': {
    method: 'PUT',
    at: '/api/tunnel',
    url: '',
    routes: () => tunnelRoutes,
    agent: 'Only a person can change those settings.',
  },
  'which sources DorkOS trusts': {
    method: 'DELETE',
    at: '/api/extensions',
    url: '/trusted-sources',
    routes: extensions,
    agent: 'Nothing changed. Only a person trusts a source, in the app.',
  },
  'the DorkOS account link': {
    method: 'DELETE',
    at: '/api/cloud',
    url: '/account-link',
    routes: () => cloudRoutes,
    agent: 'Only you can unlink this computer from its DorkOS account, from the DorkOS app.',
  },
  'sign-in checks': {
    method: 'GET',
    at: '/api/owner-factors',
    url: '',
    routes: createOwnerFactorRoutes,
    agent: 'Only the owner can change sign-in checks, in the app.',
  },
  "a runtime's sign-in": {
    method: 'POST',
    at: '/api/runtimes',
    url: '/made-up/login',
    routes: createRuntimesRoutes,
    agent: "Only the owner can change a runtime's sign-in, in the app.",
  },
  'model settings': {
    method: 'PUT',
    at: '/api/runtimes',
    url: '/doe/inference',
    routes: createRuntimesRoutes,
    agent: 'Only the owner can change model settings.',
  },
  'a reset of DorkOS': {
    method: 'POST',
    at: '/api/admin',
    url: '/reset-tokens',
    routes: () => createAdminRoutes({ dorkHome: '/nowhere' } as never),
    agent: 'Reset DorkOS in the app on the computer it runs on.',
  },
  'chatting from the web': {
    method: 'PATCH',
    at: '/api/session-relay',
    url: '/level',
    routes: () =>
      createSessionRelayRoutes({ isHub: () => false, enabled: () => true, passkeys: {} } as never),
    agent: 'Only you can change this, in the app on this computer.',
  },
  'adding a package source': {
    method: 'POST',
    at: '/api/marketplace',
    url: '/sources',
    routes: marketplace,
    agent:
      "DorkOS added nothing. Package sources are the person's to choose. Ask them; retrying won't help.",
  },
  'removing a package source': {
    method: 'DELETE',
    at: '/api/marketplace',
    url: '/sources',
    routes: marketplace,
    agent:
      "DorkOS removed nothing. Package sources are the person's to choose. Ask them; retrying won't help.",
  },
};

/** The routes a hub answers before any person check, so its callers never reach the bar there. */
const CLOSED_ON_A_HUB: readonly string[] = ['the DorkOS account link', 'chatting from the web'];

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

  it.each(callers)('%s: the hand route’s own answer, on both doors', async (_kind, who) => {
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
