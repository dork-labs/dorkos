import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import tunnelRouter, { closeOwnTunnel } from '../tunnel.js';
import { tunnelManager } from '../../services/core/tunnel-manager.js';
import { configManager } from '../../services/core/config-manager.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { tunnelCloseDomain } from '../../services/core/runtime-doors/tunnel-close-capability.js';

describe('tunnel confirmation', () => {
  // Stopping it is `tunnel.close_tunnel` on the capability mount (DOR-4978).
  const owner = frontDoorStepUpHarness(() => [
    capabilityGroup(tunnelCloseDomain, { tunnelCloseDeps: { close: closeOwnTunnel } }),
    { path: '/api/tunnel', routes: tunnelRouter },
  ]);
  beforeEach(() => {
    configManager.set('tunnel', {
      ...configManager.get('tunnel'),
      enabled: false,
      authtoken: 'made-up-ngrok-token',
    });
    vi.spyOn(tunnelManager, 'start').mockResolvedValue('https://northwind.example.test');
    vi.spyOn(tunnelManager, 'stopOwnTunnel').mockResolvedValue(undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it.each(['direct', 'own-tunnel', 'managed'] as const)('holds opening from %s', async (via) => {
    const held = await owner.call('put', '/api/tunnel', via).send({});
    expect(held.status).toBe(428);
    expect(tunnelManager.start).not.toHaveBeenCalled();
    expect(configManager.get('tunnel').enabled).toBe(false);
    expect((await owner.confirm(held.body.heldActionId, via, true)).body.code).toBe(
      'held_by_another_browser'
    );
    expect(tunnelManager.start).not.toHaveBeenCalled();
    expect((await owner.confirm(held.body.heldActionId, via)).body).toMatchObject({
      ok: true,
      status: 200,
    });
    expect(tunnelManager.start).toHaveBeenCalledOnce();
    expect(configManager.get('tunnel').enabled).toBe(true);
  });
  it('refuses a tunnel whose settings changed while held', async () => {
    const held = await owner.call('put', '/api/tunnel').send({});
    expect(held.status).toBe(428);
    configManager.set('tunnel', { ...configManager.get('tunnel'), authtoken: 'made-up-new-token' });
    const confirmed = await owner.confirm(held.body.heldActionId);
    expect(confirmed.body).toMatchObject({
      status: 412,
      result: { code: 'precondition_failed' },
    });
    expect(tunnelManager.start).not.toHaveBeenCalled();
    expect(configManager.get('tunnel').enabled).toBe(false);
  });
  it('keeps the network refusal', async () => {
    expect((await owner.call('put', '/api/tunnel', 'lan').send({})).status).toBe(403);
    expect(tunnelManager.start).not.toHaveBeenCalled();
  });
  it('does not hold stopping the tunnel', async () => {
    expect((await owner.call('delete', '/api/tunnel', 'own-tunnel').send({})).status).toBe(200);
    expect(tunnelManager.stopOwnTunnel).toHaveBeenCalledOnce();
  });
});
