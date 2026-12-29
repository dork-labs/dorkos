/**
 * The `space-owner` bar (`http.callerBar: 'space-owner'`): for every kind of caller, a capability
 * declaring it answers on its REST path and on `/invoke` with the status, code and sentence the
 * space connection hand routes gave (`retired-community-bars.ts`), and lets the same callers past.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { HttpSurface } from '@dorkos/shared/capabilities';

import { configManager } from '../../services/core/config-manager.js';
import { personBarPassed } from '../../services/core/capabilities/context/owner-authority.js';
import {
  spaceOwnerOf,
  spaceOwnerPassed,
} from '../../services/core/capabilities/context/passes/space-owner-pass.js';
import { assertNarrowDeclarations } from '../../services/core/capabilities/declarations/narrow-declarations.js';
import { createRoomSubsystem, setRoomService } from '../../services/rooms/index.js';
import {
  barParityHarness,
  barredCapability,
  CALLERS,
  expectParity,
  type Caller,
  type HandRoute,
} from './bar-parity-harness.js';
import { retiredCommunityBars } from './retired-community-bars.js';
import '../../__tests__/wire-member-directory.js';

const BAR = { callerBar: 'space-owner', spaceGate: 'official-only' } as const;
const at = { at: '/retired', routes: retiredCommunityBars } as const;
const ran = vi.fn();
const ROWS: { name: string; hand: HandRoute; http: Partial<HttpSurface> }[] = [
  { name: 'read', hand: { method: 'GET', url: '/plain', ...at }, http: BAR },
  { name: 'write', hand: { method: 'POST', url: '/plain', ...at }, http: BAR },
  {
    name: 'settings',
    hand: { method: 'GET', url: '/settings', ...at },
    http: { ...BAR, spaceOwnerCheck: 'person-only' },
  },
  {
    name: 'conduct',
    hand: { method: 'POST', url: '/conduct', ...at },
    http: { ...BAR, spaceOwnerCheck: 'no-agents' },
  },
];
const rows = ROWS.map((row) => {
  const id = `testspace.${row.name}` as const;
  return { ...row, id, capability: barredCapability(id, row.hand.method, row.http, ran) };
});
const PERSON = 'testspace.person';
const harness = barParityHarness(
  [
    ...rows.map((row) => row.capability),
    barredCapability(PERSON, 'POST', {
      callerBar: 'person',
      personCopy: { code: 'person_only', subject: 'a made-up thing', agent: 'Only a person.' },
    }),
  ],
  undefined,
  (db) => setRoomService(createRoomSubsystem({ db }).service)
);
beforeAll(() => configManager.set('spaces', { ...configManager.get('spaces'), enabled: true }));

const OWNER = CALLERS['the owner’s cookie, login on']!;
const ANOTHER_OWNER: Caller = { ...OWNER, headers: { 'X-DorkOS-Community-Owner': 'someone-else' } };

describe.each(rows)('$name', ({ hand, id }) => {
  it.each(Object.entries(CALLERS))(
    '%s: the hand route’s own answer, on both doors',
    async (_kind, who) => {
      ran.mockClear();
      const answer = await harness.ask(who, id, hand);
      expect(ran).toHaveBeenCalledTimes(expectParity(who, hand, answer));
    }
  );

  it('lets the owner past, unless the window was opened for another owner', async () => {
    const past = { hand: 'past the bar', rest: 'past the bar', invoke: 'past the bar' };
    expect(await harness.ask(OWNER, id, hand)).toEqual(past);
    const changed = {
      status: 412,
      code: 'owner_changed',
      detail: 'The owner of this DorkOS changed. Reload to see their spaces.',
    };
    expect(await harness.ask(ANOTHER_OWNER, id, hand)).toEqual({
      hand: changed,
      rest: changed,
      invoke: changed,
    });
  });

  it('is refused below the mount, with no pass or another bar’s', async () => {
    for (const context of [{}, { personBar: personBarPassed('person') }]) {
      await expect(harness.registry.invoke(id, {}, context)).rejects.toMatchObject({
        payload: { code: 'PERSON_ONLY' },
      });
    }
  });
});

describe('the pass', () => {
  it('names the owner, and opens no other bar', async () => {
    const pass = spaceOwnerPassed('author-1');
    expect(spaceOwnerOf(pass)).toBe('author-1');
    await expect(harness.registry.invoke(PERSON, {}, { personBar: pass })).rejects.toMatchObject({
      payload: { code: 'PERSON_ONLY' },
    });
  });

  it('is the only one that names an owner', () => {
    for (const other of [undefined, personBarPassed('person'), { ownerAuthorId: 'author-1' }]) {
      expect(() => spaceOwnerOf(other)).toThrow();
    }
  });
});

it.each([
  [{ callerBar: 'space-owner' }, /names its spaces gate from the closed list/],
  [{ ...BAR, spaceGate: 'any' }, /names its spaces gate from the closed list/],
  [{ ...BAR, spaceOwnerCheck: 'any' }, /its extra check is from the closed list/],
  [{ spaceGate: 'ref' }, /has a spaces gate but not the space-owner bar/],
  [{ spaceOwnerCheck: 'no-agents' }, /names a space-owner check but not the space-owner bar/],
])('refuses to compose %j', (http, why) => {
  const made = barredCapability('testspace.made', 'POST', http as Partial<HttpSurface>);
  expect(() => assertNarrowDeclarations(made as never)).toThrow(why);
});
