/**
 * A room whose members include DorkOS's own voice (the author its notices are written by) is still
 * team-only when everyone else is the team (spec `fewer-asks` §8.1). The voice is no person and no
 * agent, so it brings nobody outside the team in. Anything else that is not the team still makes the
 * room not team-only, and so does a member nobody can place.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import type { AuthorRecord } from '../../author-registry.js';
import type { RoomCore } from '../../service/room-core.js';
import { roomIsTeamOnly, roomTeamOf } from '../seat-stand-in.js';

const ROOM = 'room-1';

function author(over: Partial<AuthorRecord> & Pick<AuthorRecord, 'id' | 'kind' | 'naturalKey'>) {
  return {
    displayName: over.id,
    handle: null,
    emoji: null,
    color: null,
    imageUrl: null,
    mintedForManifestId: null,
    linkedOwnerKey: null,
    ...over,
  } satisfies AuthorRecord;
}

const SYSTEM = author({ id: 'a-system', kind: 'system', naturalKey: 'system' });
const MADE = author({
  id: 'a-ana',
  kind: 'agent',
  naturalKey: '/agents/ana',
  mintedForManifestId: 'agent-ana',
});
const NOT_MADE = author({
  id: 'a-bo',
  kind: 'agent',
  naturalKey: '/agents/bo',
  mintedForManifestId: 'agent-bo',
});

/** The room service's state for one room with these members, and these author rows on record. */
function coreWith(memberIds: readonly string[], records: readonly AuthorRecord[]): RoomCore {
  const byId = new Map(records.map((record) => [record.id, record]));
  return {
    store: {
      getRoom: (roomId: string) => (roomId === ROOM ? { id: ROOM } : null),
      listMembers: () => memberIds.map((authorId) => ({ authorId })),
    },
    bridges: { findBridgeByRoom: () => null },
    triggers: { deps: { isSpaceRoom: () => false } },
    authors: {
      getMany: (ids: readonly string[]) =>
        new Map(ids.flatMap((id) => (byId.has(id) ? [[id, byId.get(id)!] as const] : []))),
    },
    isOwnerMadeAgent: (agentId: string) => agentId === 'agent-ana',
  } as unknown as RoomCore;
}

describe('a team-only room and DorkOS’s own voice', () => {
  it('stays team-only with the system voice as a member', () => {
    const core = coreWith([MADE.id, SYSTEM.id], [MADE, SYSTEM]);
    expect(roomIsTeamOnly(core, ROOM)).toBe(true);
  });

  it('is not team-only when the system voice is its only member', () => {
    const core = coreWith([SYSTEM.id], [SYSTEM]);
    expect(roomIsTeamOnly(core, ROOM)).toBe(false);
  });

  it('is not team-only when an agent the owner did not make is in it too', () => {
    const core = coreWith([MADE.id, SYSTEM.id, NOT_MADE.id], [MADE, SYSTEM, NOT_MADE]);
    expect(roomIsTeamOnly(core, ROOM)).toBe(false);
  });

  it('is not team-only when a member has no author record', () => {
    const core = coreWith([MADE.id, SYSTEM.id, 'a-nobody'], [MADE, SYSTEM]);
    expect(roomIsTeamOnly(core, ROOM)).toBe(false);
  });

  it('does not take a system-kind author with any other key as the voice', () => {
    const lookalike = author({ id: 'a-fake', kind: 'system', naturalKey: 'system:other' });
    const core = coreWith([MADE.id, lookalike.id], [MADE, lookalike]);
    expect(roomIsTeamOnly(core, ROOM)).toBe(false);
  });

  it('still judges the system voice as not the team when asked about one author', () => {
    const team = roomTeamOf(coreWith([MADE.id, SYSTEM.id], [MADE, SYSTEM]), ROOM);
    expect(team?.(MADE.id)).toBe(true);
    expect(team?.(SYSTEM.id)).toBe(false);
  });
});
