/** Whether the app can manage a space: the owner reads two flags, and no agent reaches them. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { configManager } from '../../services/core/config-manager.js';
import type { SpaceOwnerSettings } from '../../services/communities/doors/space-owner-settings.js';
import { spacesDomain } from '../../services/communities/doors/spaces-domain.js';
import { RemoteConnectionNotFoundError } from '../../services/communities/remote/connection-store.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { createRoomSubsystem, setRoomService } from '../../services/rooms/index.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

const REF = 'remote_0123456789abcdef0123456789abcdef';
const path = (ref: string) => `/api/community-connections/${ref}/administer`;

describe('GET /api/community-connections/:ref/administer', () => {
  const state = vi.fn<ReturnType<SpaceOwnerSettings['administer']>['state']>();
  const owner = frontDoorStepUpHarness(() => {
    configManager.set('spaces', { enabled: true, official: { url: '' } });
    setRoomService(createRoomSubsystem({ db: owner.db() }).service);
    return [
      capabilityGroup(spacesDomain, { spaceOwnerSettings: { administer: () => ({ state }) } }),
    ];
  });
  beforeEach(() => {
    state.mockReset();
    state.mockResolvedValue({ canAdminister: false, administerAvailable: true });
  });

  it('answers the owner with the two flags and nothing else', async () => {
    const response = await owner.call('get', path(REF));
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ canAdminister: false, administerAvailable: true });
    expect(state).toHaveBeenCalledWith(REF, expect.any(String));
  });

  it('refuses an agent before reading anything', async () => {
    // Purpose: fails if an agent's request reaches the manage credentials at all (rule 3).
    const response = await owner.call('get', path(REF)).set('x-dorkos-agent', 'agent-1');
    expect(response.status).toBe(403);
    expect(state).not.toHaveBeenCalled();
  });

  it('answers 404 for a bad ref or another owner’s connection', async () => {
    state.mockRejectedValue(new RemoteConnectionNotFoundError());
    expect((await owner.call('get', path('not.a.ref'))).status).toBe(404);
    expect(state).not.toHaveBeenCalled();
    expect((await owner.call('get', path(REF))).status).toBe(404);
  });
});
