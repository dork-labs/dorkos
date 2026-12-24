/**
 * Security S7 on DOR-4355 M3: turning a chat connection back on lets its people
 * reach your agents again, so the owner confirms it's them first, and no agent
 * turns one on over HTTP. One that is already on answers at once. The capability
 * mount serves it (`relay.turn_on_connection`, DOR-4978), the same on its REST
 * path and on `/invoke`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import { AdapterError } from '../../services/relay/adapter-error.js';
import { relayConnectionDoorsDomain } from '../../services/relay/bus-doors/relay-connection-doors.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

const adapter = vi.hoisted(() => ({ enabled: false }));
const manager = {
  enable: vi.fn(async (_id: string) => undefined),
  reload: vi.fn(async () => undefined),
  disable: vi.fn(async () => undefined),
  resolveAdapterName: vi.fn(() => 'Northwind Telegram'),
  getAdapter: vi.fn(() => ({
    config: { id: 'tg', type: 'telegram', enabled: adapter.enabled, config: {} },
    status: { state: adapter.enabled ? 'connected' : 'disabled' },
  })),
};
const registry = composeRegistry([relayConnectionDoorsDomain], {
  logger: noopLogger,
  relayConnectionDoorDeps: { adapterManager: manager as never },
});
const owner = frontDoorStepUpHarness(() => [
  {
    path: '/',
    routes: createCapabilityHttpRoutes({
      registry: () => registry,
      capabilities: relayConnectionDoorsDomain.capabilities,
    }),
  },
  { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
]);

const DOORS = {
  rest: { method: 'put', url: '/api/relay/adapters/tg/enabled', body: undefined },
  invoke: {
    method: 'post',
    url: '/api/capabilities/relay.turn_on_connection/invoke',
    body: { id: 'tg' },
  },
} as const;

/** Ask to turn `tg` back on through one door. */
function ask(door: keyof typeof DOORS) {
  const { method, url, body } = DOORS[door];
  const req = owner.call(method, url, 'own-tunnel');
  return body ? req.send(body) : req;
}

beforeEach(() => {
  adapter.enabled = false;
  manager.enable.mockReset();
  manager.enable.mockResolvedValue(undefined);
});

describe.each(['rest', 'invoke'] as const)('turning a chat connection back on (%s)', (door) => {
  it('holds the owner’s enable, names the connection, and runs it once confirmed', async () => {
    const held = await ask(door);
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
    const res = await ask(door).set('X-DorkOS-Agent', 'made-up-unknown-token');
    expect(res.status).toBe(403);
    expect(res.body.heldActionId).toBeUndefined();
    expect(manager.enable).not.toHaveBeenCalled();
  });

  // Security's nit on be29563e91: an "already on" answer changes nothing, so a call that
  // lands just after the person turns it off can't switch it back on.
  it('answers at once for a connection that is already on, and changes nothing', async () => {
    adapter.enabled = true;
    const res = await ask(door);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(manager.enable).not.toHaveBeenCalled();
  });

  it('answers a connection that went missing with the hand route’s 404', async () => {
    manager.enable.mockRejectedValue(new AdapterError('Adapter not found: tg', 'NOT_FOUND', 'tg'));
    const held = await ask(door);
    const done = await owner.confirm(held.body.heldActionId, 'own-tunnel');
    expect(done.body).toMatchObject({ status: 404 });
    expect(done.body.result).toMatchObject({
      code: 'not_found',
      detail: 'That connection doesn’t exist.',
    });
  });
});
