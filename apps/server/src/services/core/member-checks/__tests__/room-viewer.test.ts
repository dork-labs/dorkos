/**
 * The room viewer makers (spec `member-checks` §8.4; t1m Q4, Q5 and on S4): Q5's rule over
 * the rooms' own author facts agrees with today's owner test for every kind of author;
 * `ownerRoomViewer` throws on any other author; the route and capability doors take their
 * flags from `memberMay` over the member; a viewer is frozen and no object literal is one.
 */
import { describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { SpaceInCall } from '@dorkos/shared/permissions';
import { AuthorRegistry, type AuthorRecord } from '../../../rooms/author-registry.js';
import { roomAuthorFacts } from '../../../rooms/service/room-author-facts.js';
import {
  authorRoomViewer,
  capabilityCaller,
  memberMay,
  mirrorOwnerRoomViewer,
  ownerRoomViewer,
  roomViewerFor,
  type GateMember,
  type RoomViewer,
} from '../member-gate.js';
import type { RoomService } from '../../../rooms/room-service.js';
import { ROOM_VIEWER_ACTIONS } from '../named-actions.js';
import { createPrivateSpaceDirectory } from '../private-space-directory.js';

const SPACE: SpaceInCall = { private: true };
const directoryFor = (owner: string | null) =>
  createPrivateSpaceDirectory({
    ownerAccountId: () => owner,
    ownerExists: () => owner !== null,
    loginOn: () => owner !== null,
  });

type Mint = (authors: AuthorRegistry) => AuthorRecord;
const CASES: [string, Mint, string | null][] = [
  ['the owner, bound to the owner account', (a) => a.human('acct-owner'), 'acct-owner'],
  ['another account', (a) => a.human('acct-other'), 'acct-owner'],
  ['an agent', (a) => a.resolveAgent('/agents/ada', 'Ada'), null],
  ['the local person, with no owner account', (a) => a.localHuman(), null],
  ['the local person, while an owner account exists', (a) => a.localHuman(), 'acct-owner'],
  ['the system author', (a) => a.system(), null],
  [
    'a person on another platform',
    (a) =>
      a.resolveExternal({
        platformType: 'telegram',
        instanceId: 'tg-main',
        platformUserId: '4242',
        displayName: 'Rin',
      }),
    null,
  ],
];

describe('Q5: the Owner member from the rooms’ author facts', () => {
  it.each(CASES)('%s: as today’s owner test answers', (_name, mint, owner) => {
    // Purpose: fails if the facts reader or Q5's rule disagrees with authors.isOwner, or if
    // ownerRoomViewer hands the owner's flags to an author that is not the owner (S4).
    const authors = new AuthorRegistry(createTestDb());
    const author = mint(authors);
    const today = authors.isOwner(author.id, owner);
    const facts = roomAuthorFacts(author);
    const viewer = authorRoomViewer(facts, SPACE, directoryFor(owner));
    expect(viewer).toMatchObject({ authorId: author.id, seesEveryRoom: today, operates: today });
    expect(viewer.person).toBe(today || author.kind === 'human');
    // `toEqual` cannot see what a viewer may do, so each named action is asked too.
    expect(ROOM_VIEWER_ACTIONS.map((name) => viewer.may(name))).toEqual(
      ROOM_VIEWER_ACTIONS.map(() => today)
    );
    const asOwner = () => ownerRoomViewer(SPACE, facts, directoryFor(owner));
    if (today) expect(asOwner()).toEqual(viewer);
    else expect(asOwner).toThrow(/not the Owner member/);
  });
});

const AGENT = { agentPath: '/agents/ada', displayName: 'Ada' };
const DOORS: [string, Parameters<typeof capabilityCaller>[0], boolean][] = [
  ['the owner', { userId: 'acct-owner' }, true],
  ['an agent', { identity: AGENT }, false],
  ['another account', { userId: 'acct-other' }, false],
];

describe('roomViewerFor', () => {
  it.each(DOORS)('%s: both doors take memberMay’s answer', (_name, facts, owner) => {
    // Purpose: fails if a door's flags come from anywhere but memberMay over the door's member.
    const directory = directoryFor('acct-owner');
    const caller = capabilityCaller(facts);
    const answer = directory.memberOf(caller, SPACE, 'read');
    const member: GateMember = 'notAMember' in answer ? 'outside' : answer;
    const context = { member, space: SPACE };
    const route = { door: 'route', caller: { ...caller, door: 'route' }, space: SPACE } as const;
    const viewers = [
      roomViewerFor(route, 'read', { authorId: 'au' }, directory),
      roomViewerFor({ door: 'capability', context }, 'read', { authorId: 'au' }, directory),
    ];
    for (const viewer of viewers) {
      expect(viewer.seesEveryRoom).toBe(memberMay(context, 'rooms.see_every_room', directory));
      expect(viewer.operates).toBe(memberMay(context, 'rooms.operate', directory));
      expect([viewer.person, viewer.seesEveryRoom, viewer.operates]).toEqual([owner, owner, owner]);
      expect(Object.isFrozen(viewer)).toBe(true);
    }
  });

  it('is a value only the makers build', () => {
    // Purpose: fails (at typecheck) if an object literal can pass as a viewer.
    const take = (viewer: RoomViewer) => viewer.authorId;
    // @ts-expect-error a literal is not a RoomViewer
    expect(take({ authorId: 'au', person: true, seesEveryRoom: true, operates: true })).toBe('au');
  });
});

describe('mirrorOwnerRoomViewer (G8a PR 4, stop 1)', () => {
  it('has no powers, and nothing can give it one', () => {
    // Purpose: fails if the mirror owner's viewer carries any flag but off, or can be changed.
    const viewer = mirrorOwnerRoomViewer({ ownerAuthorId: 'au-mirror-owner' });
    expect({ ...viewer }).toEqual({
      authorId: 'au-mirror-owner',
      person: false,
      seesEveryRoom: false,
      operates: false,
    });
    expect(Object.isFrozen(viewer)).toBe(true);
  });

  it('is no RoomViewer, so no method that needs a power takes it', () => {
    // Purpose: fails (at typecheck) if owner work, here a room update only an operator may make,
    // accepts the mirror owner's viewer. The call is never made: it would act as the owner's id.
    const viewer = mirrorOwnerRoomViewer({ ownerAuthorId: 'au-mirror-owner' });
    const borrow = (rooms: RoomService) =>
      // @ts-expect-error a mirror owner's viewer is not a RoomViewer
      rooms.updateRoom('room-made-up', viewer, { archived: true });
    expect(typeof borrow).toBe('function');
  });
});
