/**
 * Choosing what a runtime's new work runs on (`cloud.set_default_credits`), on its path and on
 * `/invoke`, with a real owner and a real "Confirm it's you". Who the bar refuses is pinned in
 * `cloud-owner-bar.test.ts`, and each refused choice in `cloud.test.ts`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { peekHeldStepUp } from '../../services/core/auth/step-up/step-up-holds.js';
import { creditsIsDefaultFor } from '../../services/core/cloud/credits-defaults.js';
import { setDefaultCreditsCapability } from '../../services/core/cloud/doors/credits-default-capability.js';
import { configManager } from '../../services/core/config-manager.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import type { RequestIngress } from '../../services/core/remote/ingress-mark.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

const RUNTIME = 'claude-code';
/** Whether the runtime moves as a whole, and is in the middle of a reply. */
let busy = false;
const runtime = Object.assign(new FakeAgentRuntime(RUNTIME), { hasRunningTurns: () => busy });
const declared = runtime.getCapabilities();
vi.spyOn(runtime, 'getCapabilities').mockImplementation(() => ({
  ...declared,
  credits: { protocol: 'anthropic-messages', scope: busy ? 'runtime' : 'conversation' },
}));
runtimeRegistry.register(runtime);

const domain = { name: 'cloud', capabilities: [setDefaultCreditsCapability] };
const registry = composeRegistry([domain], { logger: noopLogger });
const harness = frontDoorStepUpHarness(() => [
  capabilityGroup(domain),
  { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
]);

/** Link this computer with a made-up key, and set credits to nothing chosen. */
function link(instanceToken: string) {
  configManager.set('cloud', {
    ...configManager.get('cloud'),
    instanceToken,
    credits: { defaults: {}, offer: 'none', agents: [], linkedTo: null },
  });
}

beforeEach(() => {
  busy = false;
  link('made-up-instance-key');
});

const byPath = (useCredits: boolean, via?: RequestIngress) =>
  harness.call('put', '/api/cloud/credits/default', via).send({ runtime: RUNTIME, useCredits });
const byId = (useCredits: boolean, via?: RequestIngress) =>
  harness
    .call('post', '/api/capabilities/cloud.set_default_credits/invoke', via)
    .send({ runtime: RUNTIME, useCredits });
const DOORS = [
  ['its path', byPath],
  ['/invoke', byId],
] as const;

describe('choosing what a runtime runs on', () => {
  it.each(DOORS)('holds turning credits on at %s until the person confirms', async (_d, ask) => {
    const asked = await ask(true);
    expect(asked.status).toBe(428);
    const hold = peekHeldStepUp(asked.body.heldActionId)!;
    expect([hold.statement.kind, hold.reason]).toEqual([
      'cloud.credits',
      'Run new work on DorkOS credits.',
    ]);
    // The hold is bound to the link, and never shows the key it read.
    expect(JSON.stringify([asked.body, hold.statement])).not.toContain('made-up-instance-key');
    expect(creditsIsDefaultFor(RUNTIME)).toBe(false);

    expect((await harness.confirm(asked.body.heldActionId)).status).toBe(200);
    expect(creditsIsDefaultFor(RUNTIME)).toBe(true);
    // Going back asks for nothing.
    expect((await ask(false)).status).toBe(200);
    expect(creditsIsDefaultFor(RUNTIME)).toBe(false);
  });

  it('refuses turning credits on from the network', async () => {
    const res = await byPath(true, 'lan');
    expect([res.status, res.body.code]).toEqual([403, 'operator_only']);
    expect(creditsIsDefaultFor(RUNTIME)).toBe(false);
  });

  it('refuses turning credits on from the network on /invoke', async () => {
    const res = await byId(true, 'lan');
    expect([res.status, res.body.code]).toEqual([403, 'operator_only']);
    expect(creditsIsDefaultFor(RUNTIME)).toBe(false);
  });

  it.each(DOORS)('lets the owner go back from the network on %s', async (_d, ask) => {
    const asked = await byPath(true);
    await harness.confirm(asked.body.heldActionId);
    expect((await ask(false, 'lan')).status).toBe(200);
    expect(creditsIsDefaultFor(RUNTIME)).toBe(false);
  });

  it('refuses the confirm once the account link changed', async () => {
    const asked = await byPath(true);
    link('made-up-other-key');
    const refused = await harness.confirm(asked.body.heldActionId);
    expect(refused.body).toMatchObject({
      status: 412,
      result: { code: 'precondition_failed', detail: 'The account link changed. Try again.' },
    });
    expect(creditsIsDefaultFor(RUNTIME)).toBe(false);
  });

  it('asks again on the confirm whether the runtime is in the middle of a reply', async () => {
    const asked = await byPath(true);
    busy = true;
    const refused = await harness.confirm(asked.body.heldActionId);
    expect(refused.body.result).toMatchObject({
      code: 'runtime_busy',
      detail: 'Claude Code is in the middle of a reply. Switch once it finishes.',
    });
    expect(creditsIsDefaultFor(RUNTIME)).toBe(false);
  });
});
