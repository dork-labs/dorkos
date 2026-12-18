/**
 * `RoomViewer.may` (spec `member-checks` §8.4, G8b Q1): the named actions a viewer answers are
 * exactly the rooms service's `rooms.*` rows, asked once when the viewer is made through
 * `memberMay`, frozen, and closed to every caller that is not the Owner member.
 */
import { describe, expect, it } from 'vitest';
import type { SpaceInCall } from '@dorkos/shared/permissions';
import {
  authorRoomViewer,
  capabilityCaller,
  memberMay,
  ownerRoomViewer,
  roomViewerFor,
  type RoomAuthorFacts,
  type RoomViewer,
} from '../member-gate.js';
import type { MemberDirectory } from '../member-directory.js';
import { NAMED_ACTIONS, ROOM_VIEWER_ACTIONS } from '../named-actions.js';
import { createPrivateSpaceDirectory } from '../private-space-directory.js';

const SPACE: SpaceInCall = { private: true };
const OWNER_ACCOUNT = 'acct-owner';
const directoryFor = (owner: string | null) =>
  createPrivateSpaceDirectory({
    ownerAccountId: () => owner,
    ownerExists: () => owner !== null,
    loginOn: () => owner !== null,
  });

/** Every answer a viewer gives, by name. */
const answers = (viewer: RoomViewer) => ROOM_VIEWER_ACTIONS.map((name) => viewer.may(name));
const ALL = ROOM_VIEWER_ACTIONS.map(() => true);
const NONE = ROOM_VIEWER_ACTIONS.map(() => false);

describe('the list', () => {
  it('is every rooms-service rooms.* row but the two flags, each a ladder row for a person', () => {
    // Purpose: fails if §8.5 gains or loses a rooms.* action the viewer does not answer, or one
    // of them stops needing a person under the ladder.
    const flags = new Set(['rooms.see_every_room', 'rooms.operate']);
    const rows = NAMED_ACTIONS.filter((row) => row.name.startsWith('rooms.'));
    expect(new Set(ROOM_VIEWER_ACTIONS)).toEqual(
      new Set(rows.map((row) => row.name).filter((name) => !flags.has(name)))
    );
    for (const row of rows)
      expect([row.name, row.rule, row.person]).toEqual([row.name, 'ladder', true]);
  });
});

const author = (kind: RoomAuthorFacts['kind'], account: string | null = null): RoomAuthorFacts => ({
  authorId: `au-${kind}-${account ?? 'none'}`,
  kind,
  account,
});

describe('fails closed', () => {
  const CLOSED: [string, RoomAuthorFacts, string | null][] = [
    ['an agent', author('agent'), OWNER_ACCOUNT],
    ['the system author', author('system'), OWNER_ACCOUNT],
    ['a person on another platform', author('external'), OWNER_ACCOUNT],
    ['another account', author('human', 'acct-other'), OWNER_ACCOUNT],
    ['the local person, once an owner account exists', author('human'), OWNER_ACCOUNT],
  ];
  it.each(CLOSED)('authorRoomViewer for %s may do nothing', (_name, facts, owner) => {
    // Purpose: fails if a caller that is not the Owner member may do any named action.
    expect(answers(authorRoomViewer(facts, SPACE, directoryFor(owner)))).toEqual(NONE);
  });

  it('an outside member may do nothing, at either door', () => {
    // Purpose: fails if a member the ladder left outside may do any named action.
    const directory = directoryFor(OWNER_ACCOUNT);
    const caller = capabilityCaller({ userId: 'acct-other' });
    const route = { door: 'route', caller: { ...caller, door: 'route' }, space: SPACE } as const;
    const context = { member: 'outside', space: SPACE } as const;
    expect(answers(roomViewerFor(route, 'read', { authorId: 'au' }, directory))).toEqual(NONE);
    const capability = { door: 'capability', context } as const;
    expect(answers(roomViewerFor(capability, 'read', { authorId: 'au' }, directory))).toEqual(NONE);
  });

  it('no member, as on an agent computer, may do nothing', () => {
    // Purpose: fails if a viewer made with no member (no gate ran) may do any named action.
    const context = { space: SPACE };
    const viewer = roomViewerFor({ door: 'capability', context }, 'read', { authorId: 'au' });
    expect(answers(viewer)).toEqual(NONE);
  });

  it('a name outside the list fails to compile, and answers false', () => {
    // Purpose: fails if a name the makers never asked can answer yes.
    const viewer = ownerRoomViewer(
      SPACE,
      author('human', OWNER_ACCOUNT),
      directoryFor(OWNER_ACCOUNT)
    );
    // @ts-expect-error rooms.see_every_room is a flag, not a name the viewer answers
    expect(viewer.may('rooms.see_every_room')).toBe(false);
    // @ts-expect-error a made-up name
    expect(viewer.may('rooms.anything')).toBe(false);
    // @ts-expect-error a key every object has
    expect(viewer.may('toString')).toBe(false);
  });

  it('a viewer made after a removal may do nothing', () => {
    // Purpose: fails if a viewer answers from anything but the member at the time it was made.
    let removed = false;
    const real = directoryFor(OWNER_ACCOUNT);
    const directory: MemberDirectory = {
      ...real,
      memberOf: (...args) => (removed ? { notAMember: true } : real.memberOf(...args)),
    };
    const caller = capabilityCaller({ userId: OWNER_ACCOUNT });
    const route = { door: 'route', caller: { ...caller, door: 'route' }, space: SPACE } as const;
    const before = roomViewerFor(route, 'read', { authorId: 'au' }, directory);
    removed = true;
    const after = roomViewerFor(route, 'read', { authorId: 'au' }, directory);
    expect([answers(before), answers(after)]).toEqual([ALL, NONE]);
  });
});

describe('the Owner member', () => {
  it('may do every named action on a Mac, as memberMay answers', () => {
    // Purpose: fails if the owner's viewer answers any name off memberMay over the Owner member.
    const directory = directoryFor(OWNER_ACCOUNT);
    const viewer = ownerRoomViewer(SPACE, author('human', OWNER_ACCOUNT), directory);
    const member = { kind: 'person', level: 'owner' } as const;
    expect(answers(viewer)).toEqual(
      ROOM_VIEWER_ACTIONS.map((name) => memberMay({ member, space: SPACE }, name, directory))
    );
    expect(answers(viewer)).toEqual(ALL);
  });

  it('may do every named action as the local person on a Mac with no owner account', () => {
    // Purpose: fails if the usual Mac owner, the local person before any account, may not.
    const viewer = ownerRoomViewer(SPACE, author('human'), directoryFor(null));
    expect(answers(viewer)).toEqual(ALL);
  });
});

describe('asked once', () => {
  it('making a viewer asks the directory once, and may asks nothing more; the answers are frozen', () => {
    // Purpose: fails if a viewer re-asks the directory per name or per call, or its answers can change.
    const real = directoryFor(OWNER_ACCOUNT);
    let asked = 0;
    // Every method the directory has, counted, so a later read of any of them shows up.
    const directory = Object.fromEntries(
      Object.entries(real).map(([key, read]) => [
        key,
        (...args: unknown[]) => {
          asked += 1;
          return (read as (...given: unknown[]) => unknown)(...args);
        },
      ])
    ) as unknown as MemberDirectory;
    const caller = capabilityCaller({ userId: OWNER_ACCOUNT });
    const route = { door: 'route', caller: { ...caller, door: 'route' }, space: SPACE } as const;
    const viewer = roomViewerFor(route, 'read', { authorId: 'au' }, directory);
    expect(asked).toBe(1);
    for (let i = 0; i < 3; i += 1) answers(viewer);
    expect(asked).toBe(1);
    expect(() => Object.assign(viewer, { may: () => true })).toThrow(TypeError);
  });
});
