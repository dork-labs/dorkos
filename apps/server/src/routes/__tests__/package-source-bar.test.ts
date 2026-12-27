/**
 * The `package-source` bar (`http.callerBar: 'package-source'`): for every kind of caller, a
 * capability declaring it answers on its REST path and on `/invoke` with the status, code and
 * sentence the hand route `/api/marketplace/sources` gave (its check, kept in
 * `retired-marketplace-bars.ts`), asked side by side, and lets the same callers past. The
 * order is pinned by callers that fail more than one step: each hears the first step's answer.
 */
import { describe, expect, it, vi } from 'vitest';
import type { HttpSurface } from '@dorkos/shared/capabilities';

import {
  packageSourcePassed,
  personBarPassed,
  frontDoorPassed,
} from '../../services/core/capabilities/context/owner-authority.js';
import { assertNarrowDeclarations } from '../../services/core/capabilities/declarations/narrow-declarations.js';
import {
  barParityHarness,
  barredCapability,
  CALLERS,
  expectParity,
  type Caller,
  type HandRoute,
} from './bar-parity-harness.js';
import { retiredMarketplaceBars } from './retired-marketplace-bars.js';

const at = {
  at: '/api/marketplace',
  url: '/sources',
  routes: retiredMarketplaceBars,
} as const;

const NOT_HERE = 'Change where packages come from on the computer DorkOS runs on.';
const WRITES = [
  {
    write: 'add',
    hand: { method: 'POST', ...at } satisfies HandRoute,
    noSession: "Adding a source needs you signed in. Add it in the app's Marketplace sources.",
    agent:
      "DorkOS added nothing. Package sources are the person's to choose. Ask them; retrying won't help.",
  },
  {
    write: 'remove',
    hand: { method: 'DELETE', ...at } satisfies HandRoute,
    noSession: "Removing a source needs you signed in. Remove it in the app's Marketplace sources.",
    agent:
      "DorkOS removed nothing. Package sources are the person's to choose. Ask them; retrying won't help.",
  },
] as const;

const ran = vi.fn();
const rows = WRITES.map((row) => {
  const id = `testsource.${row.write}` as const;
  const http = { callerBar: 'package-source', packageSourceWrite: row.write } as const;
  return { ...row, id, capability: barredCapability(id, row.hand.method, http, ran) };
});
const PERSON = 'testsource.person';
const harness = barParityHarness([
  ...rows.map((row) => row.capability),
  barredCapability(PERSON, 'POST', {
    callerBar: 'person',
    personCopy: { code: 'person_only', subject: 'a made-up thing', agent: 'Only a person.' },
  }),
]);

/** Callers from the network that fail an earlier step too. */
const NETWORK = { peer: '192.168.1.20', ingress: 'lan' } as const;
const KEY_ELSEWHERE: Caller = { ...CALLERS['a verified key, login on']!, ...NETWORK };
const AGENT_ELSEWHERE: Caller = { ...CALLERS['an agent, login on']!, ...NETWORK };

describe.each(rows)('$write', ({ hand, id, noSession, agent }) => {
  it.each([
    ...Object.entries(CALLERS),
    ['a key elsewhere', KEY_ELSEWHERE] as const,
    ['an agent elsewhere', AGENT_ELSEWHERE] as const,
  ])('%s: the hand route’s own answer, on both doors', async (_kind, who) => {
    ran.mockClear();
    const answer = await harness.ask(who, id, hand);
    expect(ran).toHaveBeenCalledTimes(expectParity(who, hand, answer));
  });

  it.each([
    ['a key: the session first, wherever it is', KEY_ELSEWHERE, 'person_only', noSession],
    ['an agent: refused before the place', AGENT_ELSEWHERE, 'operator_only', agent],
    [
      'an agent beside the owner’s cookie',
      CALLERS['an agent beside the owner’s cookie']!,
      'operator_only',
      agent,
    ],
    [
      'the owner elsewhere: the place last',
      CALLERS['the network with the owner’s cookie']!,
      'operator_only',
      NOT_HERE,
    ],
  ])('%s', async (_kind, who, code, detail) => {
    const answer = await harness.ask(who, id, hand);
    const refused = { status: 403, code, detail };
    expect(answer).toEqual({ hand: refused, rest: refused, invoke: refused });
  });

  it('lets the owner at this computer past', async () => {
    const owner = await harness.ask(CALLERS['the owner’s cookie, login on']!, id, hand);
    expect(owner).toEqual({ hand: 'past the bar', rest: 'past the bar', invoke: 'past the bar' });
  });

  it('is refused below the mount, with no pass or another bar’s', async () => {
    for (const personBar of [undefined, personBarPassed('person'), frontDoorPassed('person')]) {
      const context = personBar ? { personBar } : {};
      await expect(harness.registry.invoke(id, {}, context)).rejects.toMatchObject({
        payload: { code: 'PERSON_ONLY' },
      });
    }
  });
});

it('has a pass that opens no other bar', async () => {
  const context = { personBar: packageSourcePassed('person') };
  await expect(harness.registry.invoke(PERSON, {}, context)).rejects.toMatchObject({
    payload: { code: 'PERSON_ONLY' },
  });
});

describe('compose', () => {
  const compose = (http: Partial<HttpSurface>) => () =>
    assertNarrowDeclarations(barredCapability('testsource.made', 'POST', http) as never);

  it('refuses the bar with no write or one off the closed list, and a write without the bar', () => {
    const unnamed = /names its write from the closed list/;
    expect(compose({ callerBar: 'package-source' })).toThrow(unnamed);
    expect(compose({ callerBar: 'package-source', packageSourceWrite: 'rename' as never })).toThrow(
      unnamed
    );
    expect(compose({ packageSourceWrite: 'add' })).toThrow(
      /names a package-source write but not the package-source bar/
    );
  });
});
