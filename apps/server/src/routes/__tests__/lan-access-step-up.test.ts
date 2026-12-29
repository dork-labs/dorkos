import { beforeEach, describe, expect, it, vi } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import { createLanAccessStatus } from '@dorkos/test-utils';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { composeRegistry, StepUpRequired } from '../../services/core/capabilities/index.js';
import { createLanAccessDomain } from '../../services/core/lan-access/lan-access-capabilities.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

describe('Network access confirmation', () => {
  const status = createLanAccessStatus({ supported: true });
  const writeSetting = vi.fn();
  const domain = createLanAccessDomain({
    status: () => status,
    reconcile: async () => status,
    writeSetting,
    needsLogin: () => null,
  });
  const owner = frontDoorStepUpHarness(() => [capabilityGroup(domain)]);
  beforeEach(() => writeSetting.mockClear());

  it.each(['direct', 'own-tunnel', 'managed'] as const)(
    'holds opening from %s until the owner confirms',
    async (via) => {
      const held = await owner.call('post', '/api/lan-access', via).send({ enabled: true });
      expect(held.status).toBe(428);
      expect(writeSetting).not.toHaveBeenCalled();
      const other = await owner.confirm(held.body.heldActionId, via, true);
      expect(other.body.code).toBe('held_by_another_browser');
      expect(writeSetting).not.toHaveBeenCalled();
      const confirmed = await owner.confirm(held.body.heldActionId, via);
      expect(confirmed.body).toMatchObject({ ok: true, status: 200 });
      expect(writeSetting).toHaveBeenCalledWith(true);
    }
  );

  it('keeps the network refusal before holding or writing', async () => {
    const res = await owner.call('post', '/api/lan-access', 'lan').send({ enabled: true });
    expect(res.status).toBe(403);
    expect(writeSetting).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'changes nothing with no request behind it, enabled=%s',
    async (enabled) => {
      const registry = composeRegistry([domain], { logger: noopLogger });
      await expect(registry.invoke('lan-access.set', { enabled })).rejects.toBeInstanceOf(
        StepUpRequired
      );
      expect(writeSetting).not.toHaveBeenCalled();
    }
  );

  it('refuses to open for a request that brings no front-door bar to ask', async () => {
    const set = domain.capabilities.find(({ id }) => id === 'lan-access.set')!;
    const call = { request: {} } as never;
    await expect(async () =>
      set.stepUpHold!.when!({ enabled: true }, {} as never, call)
    ).rejects.toMatchObject({ payload: { code: 'LAN_ACCESS_NEEDS_REQUEST' } });
  });

  it('turns access off without a hold', async () => {
    const res = await owner.call('post', '/api/lan-access', 'own-tunnel').send({ enabled: false });
    expect(res.status).toBe(200);
    expect(writeSetting).toHaveBeenCalledWith(false);
  });
});
