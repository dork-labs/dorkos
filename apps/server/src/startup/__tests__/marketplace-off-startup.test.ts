/**
 * Which reason a personal computer gives when the marketplace does not start
 * (DOR-4777), driven through `startMarketplace` itself: the sentence it logs
 * and the stand-in it hands `http/hono-api.ts`, which then answers every
 * `/api/marketplace` call with it. The mount itself is pinned end to end by
 * `http/__tests__/contract/marketplace-relay-off.contract.test.ts`.
 *
 * Nothing here builds the marketplace: without both managers no install flow,
 * cache or watcher is ever constructed.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { HonoApiDeps } from '../../http/hono-api.js';
import { env } from '../../env.js';
import { logger } from '../../lib/logger.js';
import { startMarketplace, type MarketplaceStartupDeps } from '../marketplace.js';

/** Start the marketplace with nothing it needs, as a boot where it cannot start. */
async function startWithout(
  overrides: Pick<MarketplaceStartupDeps, 'relayEnabled' | 'relayOverride'> &
    Partial<MarketplaceStartupDeps>
): Promise<HonoApiDeps> {
  const honoDeps = {} as HonoApiDeps;
  await startMarketplace({
    dorkHome: '/nowhere/.dork',
    extensionManager: undefined,
    adapterManager: undefined,
    claudeRuntime: null,
    approvalService: {} as MarketplaceStartupDeps['approvalService'],
    shapeScheduleService: {} as MarketplaceStartupDeps['shapeScheduleService'],
    projectInstallRecovery: Promise.resolve(),
    legacyRecordSweep: new AbortController(),
    currentMeshCore: () => undefined,
    currentSweptProjects: () => [],
    currentCapabilityRegistry: () => undefined,
    mountedRouters: [],
    honoDeps,
    ...overrides,
  });
  return honoDeps;
}

describe('startMarketplace when the marketplace cannot start', () => {
  let warn: MockInstance;

  beforeEach(() => {
    warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
  });

  it('points at the Settings switch when the saved setting turned Relay off', async () => {
    const deps = await startWithout({ relayEnabled: false, relayOverride: undefined });

    const message =
      'The marketplace needs agent messaging (Relay), which is off: turn it on in ' +
      'Settings › Advanced › Tools, then restart DorkOS.';
    expect(deps.marketplace).toBeUndefined();
    expect(deps.marketplaceOff).toEqual({ code: 'marketplace_needs_relay', message });
    expect(warn).toHaveBeenCalledWith(`[Marketplace] ${message}`);
  });

  it('names DORKOS_RELAY_ENABLED only when it is set to false', async () => {
    const deps = await startWithout({ relayEnabled: false, relayOverride: false });

    const message =
      'The marketplace needs agent messaging (Relay), which DORKOS_RELAY_ENABLED=false ' +
      'turns off: set it to true, then restart DorkOS.';
    expect(deps.marketplaceOff).toEqual({ code: 'marketplace_needs_relay', message });
    expect(warn).toHaveBeenCalledWith(`[Marketplace] ${message}`);
  });

  it.each([
    ['nothing started', {}],
    ['extensions started, Relay did not', { extensionManager: {} as never }],
  ])(
    'says it did not start, and where to look, when Relay was on (%s)',
    async (_label, overrides) => {
      const deps = await startWithout({
        relayEnabled: true,
        relayOverride: undefined,
        ...overrides,
      });

      const message =
        "The marketplace didn't start because extensions or agent messaging (Relay) " +
        'failed to start: the reason is in the DorkOS log.';
      expect(deps.marketplace).toBeUndefined();
      expect(deps.marketplaceOff).toEqual({ code: 'marketplace_not_started', message });
      expect(warn).toHaveBeenCalledWith(`[Marketplace] ${message}`);
      expect(warn.mock.calls.flat().join('\n')).not.toMatch(/extensionManager|adapterManager/);
    }
  );

  it.each(['hub', 'agent-computer'] as const)(
    'mounts no stand-in on a %s, which never serves installs',
    async (role) => {
      const was = env.DORKOS_SERVER_ROLE;
      env.DORKOS_SERVER_ROLE = role;
      try {
        const deps = await startWithout({ relayEnabled: false, relayOverride: undefined });
        expect(deps.marketplaceOff).toBeUndefined();
      } finally {
        env.DORKOS_SERVER_ROLE = was;
      }
    }
  );
});
