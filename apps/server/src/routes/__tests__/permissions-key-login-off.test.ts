/**
 * With login off and an owner present, a real API key is a program, never the person: the three
 * permission writes on the capability mount refuse it on their own paths and on `/invoke`, and
 * write nothing (Security on #6210, DOR-4978).
 */
import { describe, expect, it } from 'vitest';
import { readOwnerAccount } from '../../services/core/auth/index.js';
import { configManager } from '../../services/core/config-manager.js';
import { permissionDoors } from './permission-write-mount.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';
import {
  TWO_AGENTS,
  createPermissionWorld,
} from '../../services/core/permissions/__tests__/permission-fixtures.js';

describe('a real API key with login off', () => {
  const world = createPermissionWorld({ preset: 'careful', agents: TWO_AGENTS });
  const owner = frontDoorStepUpHarness(() =>
    permissionDoors({ permissions: world.service, isLoginEnabled: () => false })
  );

  it.each([
    ['put', '/api/permissions/preset', { preset: 'trusted', surface: 'settings' }],
    ['patch', '/api/permissions/defaults', { areas: { rooms: 'blocked' }, surface: 'settings' }],
    ['post', '/api/permissions/history/evt-1/reversal', {}],
    [
      'post',
      '/api/capabilities/permissions.set_preset/invoke',
      { preset: 'trusted', surface: 'settings' },
    ],
    [
      'post',
      '/api/capabilities/permissions.set_defaults/invoke',
      { areas: { rooms: 'blocked' }, surface: 'settings' },
    ],
    ['post', '/api/capabilities/permissions.undo_change/invoke', { eventId: 'evt-1' }],
  ] as const)('is refused on %s %s', async (method, path, body) => {
    const userId = readOwnerAccount()!.id;
    const { key } = await owner.auth()!.api.createApiKey({ body: { userId, name: 'made-up key' } });
    configManager.set('auth', { enabled: false });
    try {
      const res = await owner
        .call(method, path)
        .unset('Cookie')
        .set('Authorization', `Bearer ${key}`)
        .send(body);
      expect([res.status, res.body.code]).toEqual([403, 'person_only']);
      expect(res.body.heldActionId).toBeUndefined();
    } finally {
      configManager.set('auth', { enabled: true });
    }
    expect(world.events).toEqual([]);
  });
});
