import { beforeEach, describe, expect, it, vi } from 'vitest';
import { extensionDoorRoutes } from '../../services/extensions/http-capabilities/__tests__/extension-doors-fixture.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

describe('trusted source confirmation', () => {
  const trustSource = vi.fn(async () => 'added' as const);
  const untrustSource = vi.fn(async () => true);
  const owner = frontDoorStepUpHarness(() => [
    // Both are on the capability mount (DOR-4978).
    { path: '/', routes: extensionDoorRoutes({ trustSource, untrustSource }) },
  ]);
  beforeEach(() => vi.clearAllMocks());

  it.each(['direct', 'own-tunnel', 'managed'] as const)('holds trusting from %s', async (via) => {
    const held = await owner
      .call('post', '/api/extensions/trusted-sources', via)
      .send({ source: 'northwind/tools' });
    expect(held.status).toBe(428);
    expect(trustSource).not.toHaveBeenCalled();
    expect((await owner.confirm(held.body.heldActionId, via, true)).body.code).toBe(
      'held_by_another_browser'
    );
    expect(trustSource).not.toHaveBeenCalled();
    expect((await owner.confirm(held.body.heldActionId, via)).body).toMatchObject({
      ok: true,
      status: 200,
    });
    expect(trustSource).toHaveBeenCalledWith('northwind/tools');
  });
  it('keeps the network refusal', async () => {
    expect(
      (
        await owner
          .call('post', '/api/extensions/trusted-sources', 'lan')
          .send({ source: 'northwind/tools' })
      ).status
    ).toBe(403);
    expect(trustSource).not.toHaveBeenCalled();
  });
  it('does not hold removing trust', async () => {
    expect(
      (
        await owner
          .call('delete', '/api/extensions/trusted-sources', 'own-tunnel')
          .send({ source: 'northwind/tools' })
      ).status
    ).toBe(200);
    expect(untrustSource).toHaveBeenCalledWith('northwind/tools');
  });
});
