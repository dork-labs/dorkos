/**
 * `http.callerFacts` for a turn a capability starts (`turnLaunch`): who chose the place, the
 * limits the turn runs under and what the caller may not touch are the hand routes' own answers,
 * for every kind of caller on both doors.
 */
import { describe, expect, it } from 'vitest';
import { isPersonTurn } from '../../lib/caller-authority.js';
import { personTurnBound, roomPostBound } from '../room-post-bound.js';
import { chatPlaceRefusal, httpLaunchOf, limitedTurnQueueRefusal } from '../session-launcher.js';
import { CALLER_ROWS, callerFactsHarness, type CallerRow } from './caller-facts-harness.js';

const CHAT = '00000000-0000-4000-8000-0000000000a1';

/** Serve the comparison on one method. Called in a describe, so each has its own install. */
const serve = (method: 'get' | 'post') =>
  callerFactsHarness(
    ['turnLaunch'],
    async ({ turnLaunch }) => ({
      launch: turnLaunch!.launchOf(CHAT),
      queue: turnLaunch!.queueRefusal(),
      place: await turnLaunch!.placeRefusal(undefined, CHAT),
      direct: turnLaunch!.personTurnBound(true) ?? null,
      dm: turnLaunch!.roomPostBound('dm', 'human') ?? null,
      channel: turnLaunch!.roomPostBound('channel', 'human') ?? null,
      byPerson: turnLaunch!.byPerson(),
    }),
    async (facts) => ({
      launch: httpLaunchOf(facts, CHAT),
      queue: limitedTurnQueueRefusal(facts),
      place: await chatPlaceRefusal(facts, undefined, CHAT),
      direct: personTurnBound(facts, true) ?? null,
      dm: roomPostBound(facts, 'dm', 'human') ?? null,
      channel: roomPostBound(facts, 'channel', 'human') ?? null,
      byPerson: isPersonTurn(facts),
    }),
    method
  );

/** What the made-up capability was told on its own path and on `/invoke`. */
async function toldBy(harness: ReturnType<typeof serve>, kind: CallerRow['kind']) {
  const [, rest, invoke] = await harness.answers({ kind, headers: {} });
  return { rest: rest!.told, invoke: invoke!.told };
}

describe('http.callerFacts, the turn a call from the network starts', () => {
  // On a read, the one method a made-up capability is served on from the network.
  const harness = serve('get');
  const told = (kind: CallerRow['kind']) => toldBy(harness, kind);

  it('reads as on the hand routes', async () => {
    const [hand, rest, invoke] = await harness.answers({ kind: 'network', headers: {} });
    expect(hand!.told).toBeDefined();
    expect(rest).toEqual(hand);
    expect(invoke).toEqual(hand);
  });

  it('holds every room post from the network to the runtime default, on the REST path', async () => {
    const { rest } = await told('network');
    expect(rest).toMatchObject({ dm: 'runtime-default', channel: 'runtime-default' });
    expect(rest.launch.permissionCeiling).toBeDefined();
  });

  it('holds every room post from the network to the runtime default, on /invoke', async () => {
    const { invoke } = await told('network');
    expect(invoke).toMatchObject({ dm: 'runtime-default', channel: 'runtime-default' });
    expect(invoke.launch.permissionCeiling).toBeDefined();
  });
});

describe('http.callerFacts, the turn a call starts', () => {
  // On a write, as every route that starts a turn is.
  const harness = serve('post');
  const told = (kind: CallerRow['kind']) => toldBy(harness, kind);

  it.each(CALLER_ROWS.filter(({ kind }) => kind !== 'network'))(
    '$kind with $headers reads as on the hand routes',
    async (row) => {
      const [hand, rest, invoke] = await harness.answers(row);
      expect(hand!.told).toBeDefined();
      expect(rest).toEqual(hand);
      expect(invoke).toEqual(hand);
    }
  );

  it('holds a direct message that does not prove the owner, and only that one', async () => {
    for (const kind of ['person, login off', 'program key'] as const) {
      const { rest, invoke } = await told(kind);
      for (const door of [rest, invoke]) {
        expect([kind, door.dm, door.channel]).toEqual([kind, 'runtime-default', null]);
      }
    }
    const { rest, invoke } = await told('person, login on');
    for (const door of [rest, invoke]) expect([door.dm, door.channel]).toEqual([null, null]);
  });

  it('lets no key and no unnamed caller change a waiting message', async () => {
    for (const kind of ['program key', 'unverified token'] as const) {
      const { rest, invoke } = await told(kind);
      for (const door of [rest, invoke]) {
        expect([kind, door.queue]).toEqual([kind, expect.stringMatching(/^Only the person/)]);
        expect(door.byPerson).toBe(false);
      }
    }
  });
});
