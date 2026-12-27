/**
 * "Confirm it's you" on starting managed setup and choosing a mode, now `remote-access.start_setup`
 * and `remote-access.select_mode` on the capability mount (DOR-4978): the same holds the hand
 * routes made, through the same helper (`runFrontDoorWrite`).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import { createRemoteAccessReport } from '@dorkos/test-utils';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { createRemoteAccessDomains } from '../../services/core/remote/reads/remote-access-report-capability.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

describe('Remote Access confirmation', () => {
  const coordinator = {
    report: async () => createRemoteAccessReport(),
    startEnrolment: vi.fn(async () => ({ ok: true as const })),
    selectMode: vi.fn(async () => ({ ok: true as const })),
    withdraw: vi.fn(async () => undefined),
    close: vi.fn(),
  };
  const stopOwnTunnel = vi.fn(async () => undefined);
  const [domain] = createRemoteAccessDomains(
    coordinator.report,
    async () => coordinator,
    () => ({ canExpose: () => true, stopOwnTunnel })
  );
  const registry = composeRegistry([domain], { logger: noopLogger });
  const owner = frontDoorStepUpHarness(() => [
    {
      path: '/',
      routes: createCapabilityHttpRoutes({
        registry: () => registry,
        capabilities: domain.capabilities,
      }),
    },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
  ]);
  beforeEach(() => vi.clearAllMocks());

  describe.each([
    ['/enrolment', {}, coordinator.startEnrolment],
    ['/mode', { mode: 'managed' }, coordinator.selectMode],
    ['/mode', { mode: 'byo' }, coordinator.selectMode],
  ] as const)('%s %j', (path, body, effect) => {
    it.each(['direct', 'own-tunnel', 'managed'] as const)(
      'holds the change from %s',
      async (via) => {
        const held = await owner.call('post', `/api/remote-access${path}`, via).send(body);
        expect(held.status).toBe(428);
        expect(effect).not.toHaveBeenCalled();
        expect((await owner.confirm(held.body.heldActionId, via, true)).body.code).toBe(
          'held_by_another_browser'
        );
        expect(effect).not.toHaveBeenCalled();
        expect((await owner.confirm(held.body.heldActionId, via)).body).toMatchObject({
          ok: true,
          status: 200,
        });
        expect(effect).toHaveBeenCalledOnce();
      }
    );
    it('keeps the network refusal', async () => {
      expect((await owner.call('post', `/api/remote-access${path}`, 'lan').send(body)).status).toBe(
        403
      );
      expect(effect).not.toHaveBeenCalled();
    });
  });

  // Withdrawing and closing are on the capability mount now; front-door-bar.test.ts and
  // front-door-closes.test.ts hold their own-tunnel rows.
  it('does not hold turning access off', async () => {
    expect(
      (await owner.call('post', '/api/remote-access/mode', 'own-tunnel').send({ mode: 'off' }))
        .status
    ).toBe(200);
    expect(coordinator.selectMode).toHaveBeenCalledWith('off');
    expect(stopOwnTunnel).toHaveBeenCalledOnce();
  });
  it('holds a choice through /invoke as on the REST path', async () => {
    const held = await owner
      .call('post', '/api/capabilities/remote-access.select_mode/invoke', 'direct')
      .send({ mode: 'byo' });
    expect(held.status).toBe(428);
    expect(coordinator.selectMode).not.toHaveBeenCalled();
  });
});
