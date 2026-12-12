/**
 * G8b PR 3 (spec `member-checks` V12): the room projection and the whole-room export read the
 * viewer's named actions. Every path that projects a room answers `viewerIsOperator` as
 * `viewer.may('rooms.see_as_operator')`; a late joiner's export keeps its join floor while the
 * owner's starts at 0; and with the owner account unreadable, the local person gets neither.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { RoomWithRoster } from '@dorkos/shared/room-schemas';
import {
  openOwnerAccountWorld,
  UNREADABLE_OWNER_ACCOUNT,
  type OwnerAccountWorld,
} from '../../../../__tests__/owner-account-unreadable.js';
import { authorRoomViewer, type RoomViewer } from '../../../core/member-checks/member-gate.js';
import type { CreateBridgedRoomRequest, RoomService } from '../../room-service.js';
import {
  agentLookupFor,
  createRoomHarness,
  viewerOf,
  type RoomHarness,
} from '../../__tests__/room-test-harness.js';
import { roomAuthorFacts, roomWorkSpace } from '../room-author-facts.js';

const agents = agentLookupFor({
  '/agents/ana': { name: 'ana', displayName: 'Ana', responseMode: 'always' },
});

const BRIDGE: Omit<CreateBridgedRoomRequest, 'operatorAuthorId'> = {
  adapterId: 'tg-main',
  chatId: '555',
  bindingId: 'binding-ana',
  chatType: 'private',
  channelType: null,
  title: 'Made-up chat',
  agentPath: '/agents/ana',
};

/** Every way a room is projected for a viewer: read, create, stream snapshot. */
function projections(service: RoomService, roomId: string, viewer: RoomViewer) {
  return [
    service.getRoom(roomId, viewer),
    service.snapshot(roomId, viewer, 10).room,
  ] as (RoomWithRoster | null)[];
}

describe('every path that projects a room asks the viewer', () => {
  it('the owner, a guest and an agent, at the read, the create, the snapshot and both bridges', () => {
    // Purpose: fails if any projection answers viewerIsOperator off the viewer's named action.
    const harness = createRoomHarness({ agents });
    const { service, authors, viewer: owner } = harness;
    const guest = viewerOf(service, authors.human('guest-made-up').id);
    const agent = viewerOf(service, authors.resolveAgent('/agents/ana', 'Ana').id);
    const opened = service.createRoom(
      { kind: 'channel', title: 'Shared', members: [], agentPaths: [] },
      owner
    );
    service.addMember(opened.id, owner, { authorId: guest.authorId });
    service.addMember(opened.id, owner, { authorId: agent.authorId });
    expect(opened.viewerIsOperator).toBe(owner.may('rooms.see_as_operator'));
    for (const viewer of [owner, guest, agent]) {
      for (const room of projections(service, opened.id, viewer)) {
        expect(room?.viewerIsOperator).toBe(viewer.may('rooms.see_as_operator'));
      }
    }
    expect([owner, guest, agent].map((v) => v.may('rooms.see_as_operator'))).toEqual([
      true,
      false,
      false,
    ]);

    const bridged = service.createBridgedRoom(BRIDGE, owner);
    expect(bridged.viewerIsOperator).toBe(true);
    service.archiveBridgedRoom(bridged.id, owner);
    const again = service.rebridge(
      { adapterId: 'tg-main', chatId: '555', bindingId: 'binding-ana', agentPath: '/agents/ana' },
      owner
    );
    expect(again.viewerIsOperator).toBe(true);
  });
});

/** The export header's scope for one viewer. */
function scopeOf(service: RoomService, roomId: string, viewer: RoomViewer) {
  const [header] = [...service.exportRoom(roomId, viewer)];
  if (header?.type !== 'room-export') throw new Error('The export opened without its header.');
  return header.scope;
}

/** A channel with one post before a guest joins, as the owner made it. */
function lateJoin(harness: RoomHarness, guestId: string) {
  const { service, viewer: owner } = harness;
  const room = service.createRoom(
    { kind: 'channel', title: 'Late', members: [], agentPaths: [] },
    owner
  );
  service.post(room.id, owner, { authorId: owner.authorId, text: 'before the guest' });
  service.addMember(room.id, owner, { authorId: guestId });
  return room.id;
}

describe('the whole-room export', () => {
  it('a late joiner keeps its join floor, and the owner starts at 0', () => {
    // Purpose: fails if the export's scope comes from anything but the viewer's named action.
    const harness = createRoomHarness({ agents });
    const guestId = harness.authors.human('guest-made-up').id;
    const roomId = lateJoin(harness, guestId);
    const guest = viewerOf(harness.service, guestId);
    expect(guest.may('rooms.export_whole_room')).toBe(false);
    expect(scopeOf(harness.service, roomId, guest).joinFloorApplied).toBe(true);
    expect(scopeOf(harness.service, roomId, guest).fromSeq).toBeGreaterThan(0);
    expect(harness.viewer.may('rooms.export_whole_room')).toBe(true);
    expect(scopeOf(harness.service, roomId, harness.viewer)).toEqual({
      fromSeq: 0,
      joinFloorApplied: false,
    });
  });
});

describe('the unreadable owner account (Q6, the same exception as G8a)', () => {
  let world: OwnerAccountWorld | undefined;
  afterEach(() => world?.close());

  it('the local person is not the owner: no operator view, and the join floor applies', () => {
    // Purpose: fails if, with the owner read throwing, the local person's viewer gets the
    // operator view or the whole room.
    world = openOwnerAccountWorld();
    const harness = createRoomHarness({ agents, ownerUserId: UNREADABLE_OWNER_ACCOUNT });
    const localId = harness.authors.localHuman().id;
    const roomId = lateJoin(harness, localId);
    world.breakRead();
    const local = authorRoomViewer(
      roomAuthorFacts(harness.authors.getById(localId)!),
      roomWorkSpace()
    );
    expect(local.may('rooms.see_as_operator')).toBe(false);
    expect(local.may('rooms.export_whole_room')).toBe(false);
    expect(harness.service.getRoom(roomId, local)?.viewerIsOperator).toBe(false);
    expect(scopeOf(harness.service, roomId, local).joinFloorApplied).toBe(true);
  });
});
