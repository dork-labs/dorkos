/**
 * The `place` bar (`http.callerBar: 'place'`): for every kind of caller, a capability declaring it
 * answers on its REST path and on `/invoke` with the status, code and sentence its hand route gave
 * (its check, kept in `retired-runtime-bars.ts`), and lets the same callers past. It asks where the
 * caller is and never who, so at this computer an agent and a key pass as a person does.
 */
import { describe, expect, it, vi } from 'vitest';
import type { HttpSurface, PlaceSentence } from '@dorkos/shared/capabilities';

import {
  accountOwnerPassed,
  personBarPassed,
  thisComputerPassed,
} from '../../services/core/capabilities/context/owner-authority.js';
import { placePassed } from '../../services/core/capabilities/context/place-pass.js';
import { assertNarrowDeclarations } from '../../services/core/capabilities/declarations/narrow-declarations.js';
import { barParityHarness, barredCapability, CALLERS } from './bar-parity-harness.js';
import { PLACE_DOORS, retiredRuntimeBars } from './retired-runtime-bars.js';

const ran = vi.fn();
const placed = (placeSentence: PlaceSentence): Partial<HttpSurface> => ({
  audience: undefined,
  callerBar: 'place',
  placeSentence,
});
const doors = PLACE_DOORS.map(([method, url, sentence], index) => {
  const id = `testplace.door_${index}` as const;
  return {
    id,
    sentence,
    hand: { method, url, at: '/api/runtimes', routes: retiredRuntimeBars },
    capability: barredCapability(id, method, placed(sentence), ran),
  };
});
const PERSON_BARS = {
  person: { personCopy: { code: 'person_only', subject: 'a thing', agent: 'Only a person.' } },
  'this-computer': {
    personCopy: { code: 'person_only', subject: 'a thing', agent: 'Only a person.' },
  },
  'front-door': { frontDoorSubject: 'model settings' },
} as const;
const personBarred = Object.entries(PERSON_BARS).map(([bar, words]) =>
  barredCapability(`testplace.${bar.replace('-', '_')}`, 'POST', {
    callerBar: bar as keyof typeof PERSON_BARS,
    ...words,
  })
);
const harness = barParityHarness([...doors.map((door) => door.capability), ...personBarred]);

describe.each(doors)('$sentence', ({ id, hand, sentence }) => {
  it.each(Object.entries(CALLERS))('%s: the hand route’s own answer', async (_kind, who) => {
    ran.mockClear();
    const answer = await harness.ask(who, id, hand);
    expect(answer.rest).toEqual(answer.hand);
    expect(answer.invoke).toEqual(answer.hand);
    expect(ran).toHaveBeenCalledTimes(answer.hand === 'past the bar' ? 2 : 0);
  });

  it.each([
    ['an agent', CALLERS['an agent, login on']!],
    ['a key', CALLERS['a verified key, login on']!],
    ['a member', CALLERS['a member’s cookie']!],
  ])('lets %s here past: it never asks who', async (_kind, who) => {
    const past = 'past the bar';
    expect(await harness.ask(who, id, hand)).toEqual({ hand: past, rest: past, invoke: past });
  });

  it.each([
    ['the owner on the network', CALLERS['the network with the owner’s cookie']!],
    ['the owner over their tunnel', CALLERS['the owner over their own tunnel']!],
    ['the owner over remote access', CALLERS['the owner over managed remote access']!],
    ['the relay', CALLERS['the relay with the owner’s cookie']!],
    ['a hub', CALLERS['a hub, the owner’s cookie']!],
    ['an agent computer', CALLERS['an agent computer, an agent']!],
  ])('refuses %s in the door’s own sentence', async (_kind, who) => {
    const refused = { status: 403, code: 'operator_only', detail: sentence };
    expect(await harness.ask(who, id, hand)).toEqual({
      hand: refused,
      rest: refused,
      invoke: refused,
    });
  });

  it('is refused below the mount, with no pass or another bar’s', async () => {
    const others = [personBarPassed, thisComputerPassed, accountOwnerPassed];
    const contexts = [
      {},
      ...others.map((pass) => ({ personBar: pass('person') })),
      { placePass: { at: 'this-computer' } as never },
    ];
    for (const context of contexts) {
      await expect(harness.registry.invoke(id, {}, context)).rejects.toMatchObject({
        payload: { code: 'NOT_ON_THIS_SURFACE' },
      });
    }
    await expect(
      harness.registry.invoke(id, {}, { placePass: placePassed() })
    ).resolves.toBeDefined();
  });
});

it('has a pass that opens no person’s bar', async () => {
  for (const { id } of personBarred) {
    for (const context of [{ placePass: placePassed() }, { personBar: placePassed() as never }]) {
      await expect(harness.registry.invoke(id, {}, context)).rejects.toMatchObject({
        payload: { code: 'PERSON_ONLY' },
      });
    }
  }
});

describe('compose', () => {
  const here = 'Open this on the computer DorkOS runs on.';
  const compose = (http: Partial<HttpSurface>, extra: object = {}) =>
    assertNarrowDeclarations({
      ...barredCapability('testplace.made', 'POST', http),
      ...extra,
    } as never);

  it('takes the bar with a sentence from the closed list', () => {
    expect(() => compose(placed(here))).not.toThrow();
  });

  it.each([
    ['no sentence', { audience: undefined, callerBar: 'place' }, {}, /names its sentence/],
    ['a sentence off the list', placed('Not here.' as never), {}, /names its sentence/],
    ['a sentence with no bar', { placeSentence: here }, {}, /but not the place bar/],
    ['a person-only audience', { ...placed(here), audience: 'person' }, {}, /no audience/],
    ['a hint', { ...placed(here), agentsUse: 'x' }, {}, /names no hint/],
    ['a network mode', placed(here), { network: 'handler-rules' }, /no network mode/],
    [
      'a hold',
      { ...placed(here), stepUp: { kind: 'hold' } },
      { stepUpHold: { action: 'x', statement: () => ({}) } },
      /./,
    ],
    ['another bar’s words', { ...placed(here), packageSourceWrite: 'add' }, {}, /package-source/],
  ] as [string, Partial<HttpSurface>, object, RegExp][])(
    'refuses %s',
    (_kind, http, extra, why) => {
      expect(() => compose(http, extra)).toThrow(why);
    }
  );
});
