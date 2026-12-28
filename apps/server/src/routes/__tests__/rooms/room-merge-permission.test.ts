/**
 * An agent's call to `rooms.merge_work` is decided as `rooms.merge`: the choice saved on that row
 * covers the app's merge path, on REST and on `/invoke`. A person's call reads no permission.
 *
 * @vitest-environment node
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { noopLogger } from '@dorkos/shared/logger';
import type { AgentPermissions, PermissionState } from '@dorkos/shared/permissions';
import { ApprovalService } from '../../../services/core/approvals/index.js';
import {
  composeRegistry,
  type CapabilityDomain,
} from '../../../services/core/capabilities/index.js';
import {
  initPermissionGate,
  resetPermissionGate,
} from '../../../services/core/capabilities/permission-enforcement.js';
import {
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../../services/core/capabilities/tier-enforcement.js';
import { eventFanOut } from '../../../services/core/event-fan-out.js';
import { getRoomService, setRoomMergeService } from '../../../services/rooms/index.js';
import { viewerOf } from '../../../services/rooms/__tests__/room-viewers.js';
import { roomMergeDoor } from '../../../services/rooms/doors/room-merge-door.js';
import { createCapabilitiesInvokeRoutes } from '../../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../../capability-http.js';
import { ANA_PATH, roomAuthorInstall, type CallerKind } from '../room-author-harness.js';

const install = roomAuthorInstall(() => {
  const domains: CapabilityDomain[] = [{ name: 'rooms', capabilities: [roomMergeDoor] }];
  const registry = composeRegistry(domains, {
    logger: noopLogger,
    roomDeps: { rooms: getRoomService() } as never,
  });
  return [
    {
      path: '/',
      routes: createCapabilityHttpRoutes({
        registry: () => registry,
        capabilities: [roomMergeDoor],
      }),
    },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
  ];
});

const MERGED = {
  commit: 'a'.repeat(40),
  branch: 'agent/ana',
  files: 1,
  insertions: 2,
  deletions: 0,
  seq: 7,
};
const BODY = { summary: 'Add the checklist' };

let roomId = '';
let merges = 0;
let approvals: ApprovalService;
/** The agent's own saved choices, and everyone's. */
let own: AgentPermissions;
let everyone: { areas: Record<string, PermissionState>; actions: Record<string, PermissionState> };

beforeAll(() => {
  const service = getRoomService();
  const owner = service.authorRegistry.bindOwner(install.ownerId()).id;
  roomId = service.createRoom(
    { kind: 'channel', title: 'Release train', members: [], agentPaths: [ANA_PATH] },
    viewerOf(service, owner)
  ).id;
});

beforeEach(() => {
  merges = 0;
  own = {};
  everyone = { areas: {}, actions: {} };
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
  approvals = new ApprovalService(createTestDb());
  initCapabilityTierGate({ approvals });
  initPermissionGate({
    readConfig: () => ({ preset: null, defaults: everyone }),
    readAgentPermissions: async (agentPath) => (agentPath === ANA_PATH ? own : undefined),
  });
  // Stands in for the git work alone.
  setRoomMergeService({
    merge: async () => {
      merges += 1;
      return MERGED;
    },
  } as never);
});

afterEach(() => {
  resetCapabilityTierGate();
  resetPermissionGate();
  vi.restoreAllMocks();
});

const DOORS = {
  rest: (kind: CallerKind, token?: string, more = {}) => {
    const req = install.as(kind, 'post', `/api/rooms/${roomId}/repo/merge`);
    if (token) req.set('X-DorkOS-Approval', token);
    return req.send({ ...BODY, ...more });
  },
  invoke: (kind: CallerKind, token?: string, more = {}) => {
    const req = install.as(kind, 'post', '/api/capabilities/rooms.merge_work/invoke');
    if (token) req.set('X-DorkOS-Approval', token);
    return req.send({ roomId, ...BODY, ...more });
  },
};

describe.each(['rest', 'invoke'] as const)('merging on the %s path', (door) => {
  const call = DOORS[door];

  it.each([
    ['its own row', () => (own = { actions: { 'rooms.merge': 'blocked' } })],
    ['its own area', () => (own = { areas: { rooms: 'blocked' } })],
    ['everyone’s row', () => (everyone.actions['rooms.merge'] = 'blocked')],
  ])('refuses an agent with Block on %s', async (_where, save) => {
    save();
    expect((await call('verified agent')).status).toBe(403);
    expect(merges).toBe(0);
    expect(approvals.listPending()).toEqual([]);
  });

  it('asks for an agent set to Ask, and merges once with the yes', async () => {
    own = { actions: { 'rooms.merge': 'ask' } };
    const asked = await call('verified agent');
    expect(asked.status).toBe(202);
    expect(merges).toBe(0);
    expect(approvals.listPending()).toMatchObject([{ capabilityId: 'rooms.merge' }]);

    approvals.grant(asked.body.approvalId);
    const merged = await call('verified agent', asked.body.approvalToken);
    expect([merged.status, merged.body]).toEqual([200, MERGED]);
    expect(merges).toBe(1);
  });

  it('asks again when the retry changes what was approved', async () => {
    own = { actions: { 'rooms.merge': 'ask' } };
    const asked = await call('verified agent');
    approvals.grant(asked.body.approvalId);
    const other = { summary: 'Add something else' };
    const retried = await call('verified agent', asked.body.approvalToken, other);
    expect(retried.status).toBe(202);
    expect(merges).toBe(0);
  });

  it('asks nobody about an agent’s merge that names a working copy', async () => {
    own = { actions: { 'rooms.merge': 'ask' } };
    const refused = await call('verified agent', undefined, { worktree: 'ben' });
    expect([refused.status, refused.body.code]).toEqual([403, 'operator_only']);
    expect(merges).toBe(0);
    expect(approvals.listPending()).toEqual([]);
  });

  it('merges for an agent set to Allow, over an area that asks', async () => {
    own = { areas: { rooms: 'ask' }, actions: { 'rooms.merge': 'allowed' } };
    expect((await call('verified agent')).status).toBe(200);
    expect(merges).toBe(1);
  });

  it('merges for the person, whatever is saved for agents', async () => {
    own = { actions: { 'rooms.merge': 'blocked' } };
    everyone.actions['rooms.merge'] = 'blocked';
    expect((await call('person, login on')).status).toBe(200);
    expect(merges).toBe(1);
    expect(approvals.listPending()).toEqual([]);
  });
});
