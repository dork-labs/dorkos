/**
 * Security S7 on DOR-4355 M3: turning a chat connection back on lets its people
 * reach your agents again, so the owner confirms it's them first, and no agent
 * turns one on over HTTP. One that is already on answers at once. Served by the
 * capability mount (`relay.turn_on_connection`, DOR-4978) through the hand route's
 * own hold helper.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdapterManager } from '../../services/relay/adapter-manager.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { relaySetupReadDomain } from '../../services/relay/setup-reads/relay-setup-read-capabilities.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

const adapter = vi.hoisted(() => ({ enabled: false }));
const manager = {
  enable: vi.fn(async () => undefined),
  resolveAdapterName: vi.fn(() => 'Northwind Telegram'),
  getAdapter: vi.fn(() => ({
    config: { id: 'tg', type: 'telegram', enabled: adapter.enabled, config: {} },
    status: { state: adapter.enabled ? 'connected' : 'disabled' },
  })),
  getManifest: vi.fn(() => undefined),
};
const owner = frontDoorStepUpHarness(() => [
  capabilityGroup(relaySetupReadDomain, {
    relaySetupReadDeps: { adapterManager: manager as unknown as AdapterManager },
  }),
]);

beforeEach(() => {
  adapter.enabled = false;
  manager.enable.mockClear();
});

describe('turning a chat connection back on', () => {
  it('holds the owner’s enable, names the connection, and runs it once confirmed', async () => {
    const held = await owner.call('put', '/api/relay/adapters/tg/enabled', 'own-tunnel');
    expect(held.status).toBe(428);
    expect(manager.enable).not.toHaveBeenCalled();
    const view = await owner.call('get', `/api/step-up/${held.body.heldActionId}`, 'own-tunnel');
    expect(view.body.reason).toBe(
      'Turn “Northwind Telegram” back on, so its people can reach your agents again.'
    );
    const done = await owner.confirm(held.body.heldActionId, 'own-tunnel');
    expect(done.body).toMatchObject({ ok: true, status: 200 });
    expect(manager.enable).toHaveBeenCalledExactlyOnceWith('tg');
  });

  it('refuses an agent it cannot identify, and turns nothing on', async () => {
    const res = await owner
      .call('put', '/api/relay/adapters/tg/enabled', 'own-tunnel')
      .set('X-DorkOS-Agent', 'made-up-unknown-token');
    expect(res.status).toBe(403);
    expect(res.body.heldActionId).toBeUndefined();
    expect(manager.enable).not.toHaveBeenCalled();
  });

  // Security's nit on be29563e91: an "already on" answer changes nothing, so a call that
  // lands just after the person turns it off can't switch it back on.
  it('answers at once for a connection that is already on, and changes nothing', async () => {
    adapter.enabled = true;
    const res = await owner.call('put', '/api/relay/adapters/tg/enabled', 'own-tunnel');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(manager.enable).not.toHaveBeenCalled();
  });
});
