/**
 * @vitest-environment node
 *
 * A program key at the capability doors: the real `/mcp` route and
 * `POST /api/capabilities/:id/invoke`, with a real key, held to the answers the
 * same action's own HTTP path gives.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import {
  composeRegistry,
  type CapabilityRegistry,
} from '../../services/core/capabilities/index.js';
import { createExternalMcpServer } from '../../services/core/mcp-server.js';
import type { AgentToolDeps } from '../../services/core/agent-tool-kit/agent-tool-kit.js';
import { roomsDomain } from '../../services/rooms/room-capabilities.js';
import type { RoomTurnRequest } from '../../services/rooms/room-turn-port.js';
import {
  agentLookupFor,
  createRoomHarness,
  recordingRunner,
  viewerOf,
  type RoomHarness,
} from '../../services/rooms/__tests__/room-test-harness.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createMcpRoutes } from '../mcp.js';
import { toolCall } from './room-capabilities-unverified-agent.fixtures.js';
import { ANA_PATH, roomAuthorInstall } from './room-author-harness.js';

const install = roomAuthorInstall(() => []);

let harness: RoomHarness;
let registry: CapabilityRegistry;
let roomId: string;
let woken: RoomTurnRequest[];

beforeAll(() => {
  install.serve([
    {
      path: '/mcp',
      routes: createMcpRoutes((caller) =>
        createExternalMcpServer(
          { defaultCwd: '/tmp/test', dorkHome: '/tmp/test-home' } as AgentToolDeps,
          undefined,
          registry,
          caller.identity,
          caller,
          caller.agentIdentityPresented
        )
      ),
    },
    {
      path: '/api/capabilities',
      routes: createCapabilitiesInvokeRoutes({
        get: (id: string) => registry.get(id),
        invoke: (...args: Parameters<CapabilityRegistry['invoke']>) => registry.invoke(...args),
      } as CapabilityRegistry),
    },
  ]);
});

beforeEach(() => {
  woken = [];
  harness = createRoomHarness({
    agents: agentLookupFor({
      [ANA_PATH]: { name: 'ana', displayName: 'Ana', responseMode: 'always' },
    }),
    runner: recordingRunner(woken),
    ownerUserId: install.ownerId(),
  });
  registry = composeRegistry([roomsDomain], {
    logger: noopLogger,
    roomDeps: { rooms: harness.service },
  });
  roomId = harness.service.createRoom(
    { kind: 'channel', title: 'Backend', members: [], agentPaths: [ANA_PATH] },
    viewerOf(harness.service, harness.human)
  ).id;
});

const TEXT = 'Please look at the Northwind order.';

describe.each(['this computer', 'the network'] as const)(
  'a key writing in a room, from %s',
  (from) => {
    beforeEach(() => everyKeyReachesAll());
    afterEach(() => installProgramReach(null));

    const asKey = (url: string) => {
      const req = install.as('program key', 'post', url);
      return from === 'the network' ? req.set('x-test-ingress', 'lan') : req;
    };

    it.each(['/mcp', '/invoke'] as const)('does not post in a room over %s', async (door) => {
      const res =
        door === '/mcp'
          ? await asKey('/mcp')
              .set('Accept', 'application/json, text/event-stream')
              .send(toolCall('post_to_room', { roomId, text: TEXT }))
          : await asKey('/api/capabilities/rooms.post/invoke').send({ roomId, text: TEXT });
      await harness.service.triggersIdle();
      expect(woken).toEqual([]);
      expect(res.text).toMatch(/person_only|not_from_network/);
    });
  }
);
