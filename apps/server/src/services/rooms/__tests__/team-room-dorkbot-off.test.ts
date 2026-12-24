/**
 * #team on a server with DorkBot off (spec `send-to-an-agent` §13.1): it is
 * made with the registered agents, and a default that names nobody falls back
 * to no one, not to a DorkBot that is still there.
 */
import { describe, expect, it } from 'vitest';
import { TEAM_ROOM_WELL_KNOWN, ensureTeamRoom } from '../ensure-team-room.js';
import { agentLookupFor, createRoomHarness } from './room-test-harness.js';

const DORKBOT = '/agents/dorkbot';
const NOVA = '/agents/nova';

describe('#team with DorkBot off', () => {
  it('seats the registered agents and gives nobody the fallback seat', () => {
    const harness = createRoomHarness({
      agents: agentLookupFor({
        [DORKBOT]: { name: 'dorkbot', displayName: 'DorkBot', responseMode: 'always' },
        [NOVA]: { name: 'nova', displayName: 'Nova', responseMode: 'always' },
      }),
    });

    ensureTeamRoom({
      service: harness.service,
      agents: () => [
        { name: 'dorkbot', path: DORKBOT },
        { name: 'nova', path: NOVA },
      ],
      defaultAgentName: () => 'someone-who-left',
      dorkBotOn: () => false,
    });

    const room = harness.store.findByWellKnown(TEAM_ROOM_WELL_KNOWN)!;
    const members = harness.service.getRoom(room.id, harness.viewer)!.members;
    const modeOf = (path: string, name: string) =>
      members.find((m) => m.authorId === harness.authors.resolveAgent(path, name).id)?.responseMode;
    expect(modeOf(NOVA, 'Nova')).toBe('engaged');
    expect(modeOf(DORKBOT, 'DorkBot')).toBe('engaged');
    expect(room.leadAuthorId ?? null).toBeNull();
  });
});
