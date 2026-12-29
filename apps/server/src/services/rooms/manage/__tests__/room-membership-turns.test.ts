/**
 * The turns `rooms.open` and `rooms.seat_member` start (DOR-4978): the introductions of the agents
 * they bring in, each at the runtime's default level, and no other. Through the real room service
 * and dispatcher; only the turn runner stands in.
 */
import { describe, expect, it } from 'vitest';
import type { CapabilityDeps } from '../../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../../core/capabilities/registry.js';
import {
  agentLookupFor,
  createRoomHarness,
  scriptedRunner,
  settleUntil,
} from '../../__tests__/room-test-harness.js';
import { introductionPrompt } from '../../introductions/introducer.js';
import { roomMembershipCapabilities } from '../room-membership-capabilities.js';

const ANA = '/agents/ana';
const BO = '/agents/bo';

/** Both answer everything, so a turn nobody asked for would show. */
const agents = agentLookupFor({
  [ANA]: { name: 'ana', displayName: 'Ana', responseMode: 'always' },
  [BO]: { name: 'bo', displayName: 'Bo', responseMode: 'always' },
});

describe('the turns opening a room and adding a member start', () => {
  it('are the introductions, at the runtime default, and nothing else', async () => {
    const harness = createRoomHarness({
      agents,
      runner: scriptedRunner(() => 'Hello.'),
      introduceAgents: true,
    });
    const author = harness.authors.getById(harness.human)!;
    const context = {
      roomCaller: { author, viewer: () => harness.viewer },
    } as unknown as CapabilityHandlerContext;
    const deps = { roomDeps: { rooms: harness.service } } as unknown as CapabilityDeps;
    const run = (id: string, input: object) =>
      roomMembershipCapabilities
        .find((capability) => capability.id === id)!
        .invoke(deps, input as never, context);

    const room = (await run('rooms.open', {
      kind: 'channel',
      title: 'Backend',
      members: [],
      agentPaths: [ANA],
    })) as { id: string };
    await settleUntil(() => harness.runner.turns.length === 1, 'Ana introduces herself');
    await run('rooms.seat_member', { roomId: room.id, agentPath: BO });
    await settleUntil(() => harness.runner.turns.length === 2, 'Bo introduces himself');
    await run('rooms.change_settings', { roomId: room.id, topic: 'Launch week' });
    await harness.service.triggersIdle();

    expect(harness.runner.turns.map((turn) => turn.agentPath)).toEqual([ANA, BO]);
    for (const turn of harness.runner.turns) {
      expect(turn.permissionCeiling).toBe('runtime-default');
      expect(turn.prompt).toContain(introductionPrompt(room.id).slice(0, 60));
    }
  });
});
