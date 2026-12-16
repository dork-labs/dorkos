/**
 * The owner's room viewer for server work, or a wait (member checks G8a PR 4; t1m's rulings and
 * Security's C1, C4, C6 and C7): over the real auth store, the owner read is made to throw as
 * production's does, and the helper answers "no viewer for now", logs once per streak, keeps only
 * the team room's reconcile, and runs it once the account reads, never on a caller's path.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEAM_ROOM_WELL_KNOWN } from '@dorkos/shared/room-schemas';
import { logger } from '../../../../lib/logger.js';
import {
  openOwnerAccountWorld,
  UNREADABLE_OWNER_ACCOUNT,
  type OwnerAccountWorld,
} from '../../../../__tests__/owner-account-unreadable.js';
import { OwnerAccountUnreadableError } from '../../../core/auth/index.js';
import {
  authorRoomViewer,
  ownerRoomViewer,
  type RoomViewer,
} from '../../../core/member-checks/member-gate.js';
import {
  agentLookupFor,
  createRoomHarness,
  type RoomHarness,
} from '../../__tests__/room-test-harness.js';
import { ensureTeamRoom, type TeamRoomDeps } from '../../ensure-team-room.js';
import { RoomStore } from '../../room-store.js';
import { CommunityRegistry } from '../../../communities/registry.js';
import { registerLocalCommunity } from '../../../communities/local/register-local-community.js';
import { authorizeRoomDestination } from '../../../../startup/steps/connector-services.js';
import { roomAuthorFacts, roomWorkSpace } from '../room-author-facts.js';
import {
  keepOwnerRoomJob,
  ownerRoomViewerOrRefuse,
  ownerRoomViewerOrWait,
  stopOwnerRoomWait,
} from '../owner-room-viewer-or-wait.js';

const WAITS = [
  '[rooms] owner-only room work waits until the owner account can be read',
  { state: 'owner-account-unreadable' },
];

let world: OwnerAccountWorld;
let harness: RoomHarness;
let deps: TeamRoomDeps;
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  world = openOwnerAccountWorld();
  harness = createRoomHarness({
    agents: agentLookupFor({}),
    ownerUserId: UNREADABLE_OWNER_ACCOUNT,
  });
  deps = { service: harness.service, agents: () => [], defaultAgentName: () => null };
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  stopOwnerRoomWait();
  vi.useRealTimers();
  vi.restoreAllMocks();
  world.close();
});

/** Whether #team exists yet. */
const teamRoomOpen = () => harness.store.findByWellKnown(TEAM_ROOM_WELL_KNOWN) !== null;

/** The streak's one line, as often as it was written. */
const waitLines = () => warn.mock.calls.filter((call: unknown[]) => call[0] === WAITS[0]);

describe('ownerRoomViewerOrWait', () => {
  it('answers the owner the Owner member’s viewer', () => {
    // Purpose: fails if the helper hands the owner anything but the owner's own viewer.
    expect(ownerRoomViewerOrWait(harness.authors)).toMatchObject({
      authorId: harness.human,
      person: true,
      seesEveryRoom: true,
      operates: true,
    });
  });

  it('while the owner read throws: no viewer, never a throw, one line over two calls', () => {
    // Purpose: fails if the failed read throws out, or is logged more than once in a streak.
    world.breakRead();
    expect(ownerRoomViewerOrWait(harness.authors)).toBeUndefined();
    expect(ownerRoomViewerOrWait(harness.authors)).toBeUndefined();
    expect(waitLines()).toEqual([WAITS]);
    expect(() => ownerRoomViewerOrRefuse(harness.authors)).toThrow(
      expect.objectContaining({ code: 'OWNER_ACCOUNT_UNREADABLE' })
    );
  });

  it('a read that works ends the streak, so the next failure logs a second line', () => {
    // Purpose: fails if the streak never ends, or never starts again.
    world.breakRead();
    ownerRoomViewerOrWait(harness.authors);
    world.mendRead();
    expect(ownerRoomViewerOrWait(harness.authors)?.authorId).toBe(harness.human);
    world.breakRead();
    ownerRoomViewerOrWait(harness.authors);
    expect(waitLines()).toEqual([WAITS, WAITS]);
  });
});

/** The named actions a viewer answers; a spread cannot see them, so each row asks. */
const NAMED = [
  'rooms.rename_system_room',
  'rooms.rename_direct_message',
  'rooms.seat_agents',
  'rooms.write_roster',
  'rooms.see_as_operator',
  'rooms.export_whole_room',
  'rooms.see_error_detail',
] as const satisfies readonly Parameters<RoomViewer['may']>[0][];

describe('the one changed cell: an owner account exists and its read throws (C4)', () => {
  it('pins what each maker and the helper answer', () => {
    // Purpose: fails if either maker or the helper answers this cell differently from G8a's
    // rule: the local person is not the Owner member, and nobody can be named the owner.
    const local = roomAuthorFacts(harness.authors.localHuman());
    const owner = roomAuthorFacts(harness.authors.getById(harness.human)!);
    world.breakRead();
    const space = roomWorkSpace();
    const viewer = authorRoomViewer(local, space);
    expect({ ...viewer }).toEqual({
      authorId: local.authorId,
      person: true,
      seesEveryRoom: false,
      operates: false,
    });
    expect(NAMED.map((name) => viewer.may(name))).toEqual(NAMED.map(() => false));
    expect(() => authorRoomViewer(owner, space)).toThrow(OwnerAccountUnreadableError);
    expect(() => ownerRoomViewer(space, local)).toThrow(/not the Owner member/);
    expect(() => ownerRoomViewer(space, owner)).toThrow(OwnerAccountUnreadableError);
    expect(ownerRoomViewerOrWait(harness.authors, 'ensure-team-room')).toBeUndefined();
  });

  it('answers an agent not-a-member, with no owner read, so all three of the maker’s cases hold', () => {
    // Purpose (Security S-c): fails if the named-author maker read the broken owner account for
    // an agent: that read throws here, so a throw or an owner's powers both turn this red.
    const agent = roomAuthorFacts(harness.authors.resolveAgent('/agents/example', 'Example'));
    world.breakRead();
    const viewer = authorRoomViewer(agent, roomWorkSpace());
    expect({ ...viewer }).toEqual({
      authorId: agent.authorId,
      person: false,
      seesEveryRoom: false,
      operates: false,
    });
    expect(NAMED.map((name) => viewer.may(name))).toEqual(NAMED.map(() => false));
  });
});

describe('the kept job: the team room’s reconcile', () => {
  it('skipped while the read fails, runs once after the next caller’s read works, off its path', async () => {
    // Purpose: fails if a skipped #team is forgotten, run twice, or run inside the caller.
    let runs = 0;
    keepOwnerRoomJob('ensure-team-room', () => {
      runs += 1;
      ensureTeamRoom(deps);
    });
    world.breakRead();
    expect(ensureTeamRoom(deps)).toBeNull();
    world.mendRead();
    expect(ownerRoomViewerOrWait(harness.authors)?.authorId).toBe(harness.human);
    expect([runs, teamRoomOpen()]).toEqual([0, false]);
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    expect([runs, teamRoomOpen()]).toEqual([1, true]);
  });

  it('runs once on the retry timer when no caller comes', () => {
    // Purpose: fails if the timer never runs a waiting job, or runs it again.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate'] });
    let runs = 0;
    keepOwnerRoomJob('ensure-team-room', () => {
      runs += 1;
      ensureTeamRoom(deps);
    });
    world.breakRead();
    ensureTeamRoom(deps);
    world.mendRead();
    vi.advanceTimersByTime(59_999);
    expect(runs).toBe(0);
    vi.advanceTimersByTime(1);
    expect([runs, teamRoomOpen()]).toEqual([1, true]);
    vi.advanceTimersByTime(120_000);
    expect(runs).toBe(1);
  });

  it('a job that throws is logged and never reaches the caller whose read worked', async () => {
    // Purpose: fails if a kept job's failure surfaces in an unrelated request.
    keepOwnerRoomJob('ensure-team-room', () => {
      throw new Error('a made-up failure');
    });
    world.breakRead();
    ownerRoomViewerOrWait(harness.authors, 'ensure-team-room');
    world.mendRead();
    expect(() => ownerRoomViewerOrWait(harness.authors)).not.toThrow();
    await new Promise((resolve) => setImmediate(resolve));
    expect(warn).toHaveBeenCalledWith('[rooms] a room job kept for the owner account failed', {
      job: 'ensure-team-room',
      error: 'Error',
    });
  });

  it('is safe to run twice: the timer and a caller may both fire', () => {
    // Purpose: fails if a second reconcile opens a second room or moves the roster.
    ensureTeamRoom(deps);
    const once = harness.service.getRoom(
      harness.store.findByWellKnown(TEAM_ROOM_WELL_KNOWN)!.id,
      harness.viewer
    );
    ensureTeamRoom(deps);
    const rooms = harness.store
      .listRooms()
      .filter((room) => room.wellKnown === TEAM_ROOM_WELL_KNOWN);
    expect(rooms).toHaveLength(1);
    expect(harness.service.getRoom(rooms[0]!.id, harness.viewer)).toEqual(once);
  });

  it('stops cleanly at shutdown with a job waiting: no timer left, the job never runs', () => {
    // Purpose: fails if shutdown leaves the retry timer armed or a waiting job behind.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate'] });
    let runs = 0;
    keepOwnerRoomJob('ensure-team-room', () => {
      runs += 1;
    });
    world.breakRead();
    ownerRoomViewerOrWait(harness.authors, 'ensure-team-room');
    expect(vi.getTimerCount()).toBe(1);
    stopOwnerRoomWait();
    expect(vi.getTimerCount()).toBe(0);
    world.mendRead();
    ownerRoomViewerOrWait(harness.authors);
    vi.advanceTimersByTime(120_000);
    expect(runs).toBe(0);
  });
});

describe('boot while the owner account cannot be read', () => {
  it('opens the rooms’ boot work without a throw, and the connector check reads nothing then', async () => {
    // Purpose: fails if a boot step that acts as the owner (the local space's connection, the
    // team room) throws in this state, as every one of them did before G8a.
    world.breakRead();
    const registry = new CommunityRegistry();
    await expect(
      registerLocalCommunity({
        service: harness.service,
        store: new RoomStore(harness.db),
        authors: harness.authors,
        registry,
      })
    ).resolves.toBeDefined();
    expect(() => ensureTeamRoom(deps)).not.toThrow();
    expect(teamRoomOpen()).toBe(false);
    // The connector services ask for the owner only when an event is checked, and then answer
    // "try again later" (see the delivery-service row), never a crash at boot.
    expect(() => authorizeRoomDestination(harness.service, 'room-made-up', undefined)).toThrow(
      OwnerAccountUnreadableError
    );
  });
});
