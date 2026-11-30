/**
 * Connecting an account, signing one back in and turning one back on wait for
 * the owner to confirm it's them (DOR-4355). Pausing one stays immediate.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import { env } from '../../env.js';
import {
  createConnectorResourcesRoutes,
  type ConnectorResourcesRouterDeps,
} from '../connector-resources.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';
import { withOwnerDoors } from './connector-owner-doors.js';

const OWNER = { kind: 'local_install', installationId: 'northwind-install' } as const;
const ORIGIN = `http://localhost:${env.DORKOS_PORT}`;
const CONNECTION = '/api/connectors/connections/connection-a';
/** An address this server starts or stops serving while a hold waits (a tunnel). */
const TUNNEL = 'https://northwind-tunnel.example.test';

describe('connection confirmation', () => {
  let served: string[] = [ORIGIN];
  const authentication = {
    start: vi.fn(async (_owner: unknown, _start: object) => ({
      flowId: 'flow-a',
      state: 'pending',
    })),
    reconnect: vi.fn(async (_owner: unknown, _id: string, _key: string, _options: object) => ({
      flowId: 'flow-b',
      state: 'pending',
    })),
    poll: vi.fn(),
  };
  const lifecycle = {
    rename: vi.fn(),
    pause: vi.fn(async () => ({ connectionId: 'connection-a', lifecycle: 'paused' })),
    resume: vi.fn(async () => ({ connectionId: 'connection-a', lifecycle: 'connected' })),
    disconnect: vi.fn(),
    remove: vi.fn(),
  };
  // Pausing is on the capability mount beside the hand group (DOR-4978).
  const owner = frontDoorStepUpHarness(() =>
    withOwnerDoors(createConnectorResourcesRoutes, {
      resolveOwner: () => OWNER,
      loginEnabled: () => true,
      trustedOrigins: () => [ORIGIN],
      servedOrigins: () => served,
      query: {},
      logos: { get: vi.fn() },
      authentication,
      lifecycle,
      actions: { list: vi.fn() },
      signIns: { refreshOnDemand: vi.fn() },
      sessionAccess: { setAccess: vi.fn() },
    } as unknown as ConnectorResourcesRouterDeps)
  );
  beforeEach(() => {
    vi.clearAllMocks();
    served = [ORIGIN];
  });

  const raises: [string, string, object, Mock, number][] = [
    [
      'connecting an account',
      '/api/connectors/connections',
      { providerInstanceId: 'provider-a', toolkit: 'gmail', idempotencyKey: 'connect-a' },
      authentication.start,
      201,
    ],
    [
      'signing one back in',
      `${CONNECTION}/reconnect`,
      { idempotencyKey: 'reconnect-a' },
      authentication.reconnect,
      201,
    ],
    ['turning one back on', `${CONNECTION}/resume`, {}, lifecycle.resume, 200],
  ];

  it.each(raises)('holds %s until the owner confirms', async (_name, url, body, write, status) => {
    const held = await owner.call('post', url, 'own-tunnel').send(body);
    expect(held.status).toBe(428);
    expect(write).not.toHaveBeenCalled();
    expect((await owner.confirm(held.body.heldActionId, 'own-tunnel', true)).body.code).toBe(
      'held_by_another_browser'
    );
    expect(write).not.toHaveBeenCalled();
    expect((await owner.confirm(held.body.heldActionId, 'own-tunnel')).body).toMatchObject({
      ok: true,
      status,
    });
    expect(write).toHaveBeenCalledOnce();
  });

  // The way back is decided when the owner asks, and the confirm runs exactly
  // that: an address served only once the sheet was up is not forwarded, and
  // one that stopped being served is still the one the hold named.
  const wayBack: [string, string[], string[], string | undefined][] = [
    ['served only after the ask', [ORIGIN], [ORIGIN, TUNNEL], undefined],
    ['no longer served at the confirm', [ORIGIN, TUNNEL], [ORIGIN], `${TUNNEL}/connections`],
  ];

  it.each(wayBack)(
    'connects with the way back the ask kept, for an address %s',
    async (_name, atAsk, atConfirm, kept) => {
      served = atAsk;
      const held = await owner.call('post', '/api/connectors/connections', 'own-tunnel').send({
        providerInstanceId: 'provider-a',
        toolkit: 'gmail',
        idempotencyKey: 'connect-way-back',
        returnTo: `${TUNNEL}/connections`,
      });
      expect(held.status).toBe(428);
      served = atConfirm;
      expect((await owner.confirm(held.body.heldActionId, 'own-tunnel')).body.status).toBe(201);
      const start = authentication.start.mock.calls[0]?.[1] as { returnTo?: string } | undefined;
      expect(start).toMatchObject({ idempotencyKey: 'connect-way-back' });
      expect(start?.returnTo).toBe(kept);
    }
  );

  it.each(wayBack)(
    'signs back in with the way back the ask kept, for an address %s',
    async (_name, atAsk, atConfirm, kept) => {
      served = atAsk;
      const held = await owner
        .call('post', `${CONNECTION}/reconnect`, 'own-tunnel')
        .send({ idempotencyKey: 'reconnect-way-back', returnTo: `${TUNNEL}/connections` });
      expect(held.status).toBe(428);
      served = atConfirm;
      expect((await owner.confirm(held.body.heldActionId, 'own-tunnel')).body.status).toBe(201);
      const options = authentication.reconnect.mock.calls[0]?.[3] as
        { returnTo?: string } | undefined;
      expect(authentication.reconnect.mock.calls[0]?.[2]).toBe('reconnect-way-back');
      expect(options?.returnTo).toBe(kept);
    }
  );

  it('keeps connecting an account from Wi-Fi refused', async () => {
    const res = await owner
      .call('post', '/api/connectors/connections', 'wifi')
      .send({ providerInstanceId: 'provider-a', toolkit: 'gmail', idempotencyKey: 'connect-b' });
    expect(res.status).toBe(403);
    expect(res.body.heldActionId).toBeUndefined();
    expect(authentication.start).not.toHaveBeenCalled();
  });

  it('pauses one at once', async () => {
    const res = await owner.call('post', `${CONNECTION}/pause`, 'own-tunnel').send({});
    expect(res.status).toBe(200);
    expect(res.body.heldActionId).toBeUndefined();
    expect(lifecycle.pause).toHaveBeenCalledOnce();
  });
});
