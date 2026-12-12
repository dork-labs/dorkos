/**
 * G8b PR 4 (spec `member-checks` V12): the room authority's caller checks ask the viewer. The
 * owner passes every one; the owner's agent keeps exactly what it has today (it may write a
 * roster, may seat a colleague only in a room the owner is in, and may rename neither #team nor
 * a DM); and with the owner account unreadable, the local person passes none (Q6).
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  openOwnerAccountWorld,
  UNREADABLE_OWNER_ACCOUNT,
  type OwnerAccountWorld,
} from '../../../../__tests__/owner-account-unreadable.js';
import { authorRoomViewer, type RoomViewer } from '../../../core/member-checks/member-gate.js';
import { RoomError } from '../../room-errors.js';
import type { RoomService } from '../../room-service.js';
import { agentLookupFor, createRoomHarness, viewerOf } from '../../__tests__/room-test-harness.js';
import { roomAuthorFacts, roomWorkSpace } from '../room-author-facts.js';
import type { RoomAuthority } from '../room-authority.js';

const agents = agentLookupFor({
  '/agents/ana': { name: 'ana', displayName: 'Ana', responseMode: 'always' },
  '/agents/bo': { name: 'bo', displayName: 'Bo', responseMode: 'always' },
});

/** The refusal's code, or `allow`. */
function codeOf(ask: () => unknown): string {
  try {
    ask();
    return 'allow';
  } catch (err) {
    if (err instanceof RoomError) return err.code;
    throw err;
  }
}

/** A system room, a DM and a channel, each with the given members, made as the owner. */
function rooms(service: RoomService, owner: RoomViewer, members: string[]) {
  const team = service.ensureSystemChannel('team', { slug: 'team' }, owner).room;
  for (const authorId of members) service.addMember(team.id, owner, { authorId });
  const channel = service.createRoom(
    { kind: 'channel', title: 'Work', members, agentPaths: [] },
    owner
  );
  const dm = service.createRoom({ kind: 'dm', members, agentPaths: [] }, owner);
  return { team: team.id, channel: channel.id, dm: dm.id };
}

describe("the owner's agent keeps exactly today's room powers", () => {
  it('writes a roster, seats a colleague only with the owner present, and renames neither', () => {
    // Purpose: fails if the owner's agent gains or loses any room power when the checks move.
    const { service, authors, viewer: owner } = createRoomHarness({ agents });
    const ana = authors.resolveAgent('/agents/ana', 'Ana').id;
    const bo = authors.resolveAgent('/agents/bo', 'Bo').id;
    const asAna = viewerOf(service, ana);
    const ids = rooms(service, owner, [ana]);
    expect(
      [
        'rooms.write_roster',
        'rooms.seat_agents',
        'rooms.rename_system_room',
        'rooms.rename_direct_message',
      ].map((name) => asAna.may(name as Parameters<RoomViewer['may']>[0]))
    ).toEqual([false, false, false, false]);
    expect({
      roster: codeOf(() => service.addMemberFromTool(ids.channel, asAna, { authorId: bo })),
      seatAlone: codeOf(() =>
        service.createRoom({ kind: 'channel', title: 'Pair', members: [bo], agentPaths: [] }, asAna)
      ),
      seatWithOwner: codeOf(() =>
        service.createRoom(
          { kind: 'channel', title: 'Trio', members: [bo, owner.authorId], agentPaths: [] },
          asAna
        )
      ),
      renameTeam: codeOf(() => service.updateRoomFromTool(ids.team, asAna, { title: 'x' })),
      renameDm: codeOf(() => service.updateRoomFromTool(ids.dm, asAna, { title: 'x' })),
      lead: codeOf(() => service.setLead(ids.channel, asAna, null)),
    }).toEqual({
      // The roster write passes for an agent; the owner is in that channel, so the add stands.
      roster: 'allow',
      seatAlone: 'OPERATOR_ONLY',
      seatWithOwner: 'allow',
      renameTeam: 'SYSTEM_ROOM',
      renameDm: 'TOOL_RENAME_NOT_IN_DM',
      lead: 'OPERATOR_ONLY',
    });
  });

  it('the owner passes every caller check', () => {
    // Purpose: fails if a check moved to the viewer refuses the owner anything it may do today.
    const { service, authors, viewer: owner } = createRoomHarness({ agents });
    const ana = authors.resolveAgent('/agents/ana', 'Ana').id;
    const ids = rooms(service, owner, [ana]);
    expect([
      codeOf(() => service.updateRoomFromTool(ids.team, owner, { title: 'home' })),
      codeOf(() => service.updateRoomFromTool(ids.dm, owner, { title: 'ours' })),
      codeOf(() => service.setLead(ids.channel, owner, null)),
      codeOf(() =>
        service.createRoom(
          {
            kind: 'channel',
            title: 'Seated',
            members: [authors.resolveAgent('/agents/bo', 'Bo').id],
            agentPaths: [],
          },
          owner
        )
      ),
    ]).toEqual(['allow', 'allow', 'allow', 'allow']);
  });
});

describe('one caller per check', () => {
  it('refuses to run a check handed a viewer for one author and a record for another', () => {
    // Purpose: fails if a two-argument check could judge one author's kind by another's powers.
    const { service, authors, viewer: owner } = createRoomHarness({ agents });
    const ana = authors.resolveAgent('/agents/ana', 'Ana');
    const authority = (service as unknown as { parts: { authority: RoomAuthority } }).parts
      .authority;
    expect(() => authority.requireRosterWriteAllowed(owner, ana, 'who is in a room')).toThrow(
      /is not author/
    );
    expect(() => authority.requireSeedingAllowed(owner, ana, [ana])).toThrow(/is not author/);
  });
});

describe('the unreadable owner account (Q6, the same exception as G8a)', () => {
  let world: OwnerAccountWorld | undefined;
  afterEach(() => world?.close());

  it('the local person passes no caller check', () => {
    // Purpose: fails if, with the owner read throwing, the local person may still do owner work.
    world = openOwnerAccountWorld();
    const harness = createRoomHarness({ agents, ownerUserId: UNREADABLE_OWNER_ACCOUNT });
    const { service, authors, viewer: owner } = harness;
    const localId = authors.localHuman().id;
    const ids = rooms(service, owner, [localId]);
    world.breakRead();
    const local = authorRoomViewer(roomAuthorFacts(authors.getById(localId)!), roomWorkSpace());
    expect([
      codeOf(() => service.updateRoomFromTool(ids.team, local, { title: 'x' })),
      codeOf(() => service.updateRoomFromTool(ids.dm, local, { title: 'x' })),
      codeOf(() => service.setLead(ids.channel, local, null)),
      codeOf(() =>
        service.addMemberFromTool(ids.channel, local, {
          authorId: authors.resolveAgent('/agents/bo', 'Bo').id,
        })
      ),
    ]).toEqual(['SYSTEM_ROOM', 'TOOL_RENAME_NOT_IN_DM', 'OPERATOR_ONLY', 'OPERATOR_ONLY']);
  });
});
