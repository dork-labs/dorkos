/**
 * `marketplace_update` tells the update who said yes on its card, and only
 * then (DOR-5660): that is what lets an update keep its mini apps approved.
 * A call that skipped the card updates without it, and its mini apps ask in
 * Activity.
 *
 * @vitest-environment node
 */
import { describe, expect, it, vi } from 'vitest';
import type { MarketplaceMcpDeps } from '../marketplace-mcp-tools.js';
import type { MarketplaceConfirmationContext } from '../confirmation-provider.js';
import { createUpdateHandler } from '../tool-update.js';

const INSTALL = '/sample/.dork/plugins/alpha';

/** One stale installation, ready to apply. */
const CHECK = {
  status: 'update-available',
  packageName: 'alpha',
  installPath: INSTALL,
  type: 'plugin',
  scope: 'global',
  installedVersion: '1.0.0',
  latestVersion: '2.0.0',
  hasUpdate: true,
  disclosed: null,
  contentHash: `sha256:${'a'.repeat(64)}`,
};

/** Apply the one update, and say what `applyPlan` was handed. */
async function applyWith(context?: MarketplaceConfirmationContext) {
  const applyPlan = vi.fn(async () => ({ checks: [] }));
  const deps = {
    dorkHome: '/sample/.dork',
    updateFlow: {
      planInstallations: vi.fn(async () => ({ checks: [CHECK], steps: [] })),
      applyPlan,
    },
    listAgentScopes: () => [],
    onPluginsChanged: vi.fn(),
    logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
    consent: { settle: vi.fn() },
    confirmationProvider: {
      requestInstallConfirmation: vi.fn(),
      resolveToken: vi.fn(async () => ({ status: 'approved', decidedByUserId: 'user-sam' })),
    },
  } as unknown as MarketplaceMcpDeps;
  await createUpdateHandler(deps)({ apply: true, confirmationToken: 'token-1' }, context);
  return applyPlan.mock.calls as unknown[][];
}

describe('marketplace_update and the card’s yes', () => {
  it('names the person who said yes on the card', async () => {
    const [call] = await applyWith();

    expect(call?.[3]).toMatchObject({ accountId: 'user-sam', kind: 'person' });
  });

  it('names nobody for a call that showed no card', async () => {
    const [call] = await applyWith({ preApproved: true });

    expect(call).toBeDefined();
    expect(call?.[3]).toBeUndefined();
  });
});
