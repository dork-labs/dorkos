/**
 * `marketplace_update` with `revert: true` (DOR-4852): one installation at a
 * time. The undo itself is tested on the real installer
 * (`marketplace/__tests__/revert-update.integration.test.ts`).
 *
 * @vitest-environment node
 */
import { describe, expect, it, vi } from 'vitest';
import type { MarketplaceMcpDeps } from '../marketplace-mcp-tools.js';
import { createUpdateHandler } from '../tool-update.js';

const INSTALL = '/sample/.dork/plugins/my-notes';

/** The handler over this installer; nothing else is reached before the refusal. */
function handler(installer: Partial<MarketplaceMcpDeps['installer']>) {
  const deps = {
    dorkHome: '/sample/.dork',
    updateFlow: { planInstallations: vi.fn(), applyPlan: vi.fn() },
    listAgentScopes: () => [],
    onPluginsChanged: vi.fn(),
    logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
    installer,
    consent: { settle: vi.fn() },
    confirmationProvider: { requestInstallConfirmation: vi.fn(), resolveToken: vi.fn() },
  } as unknown as MarketplaceMcpDeps;
  return createUpdateHandler(deps);
}

/** The tool's JSON answer. */
const parse = (result: { content: { text: string }[] }) => JSON.parse(result.content[0]!.text);

describe('marketplace_update revert', () => {
  it('undoes one installation at a time', async () => {
    const previewRevert = vi.fn();
    const result = await handler({ previewRevert })({
      revert: true,
      installPaths: [INSTALL, `${INSTALL}-2`],
    });
    expect(parse(result).code).toBe('REVERT_NEEDS_ONE_INSTALLATION');
    expect(previewRevert).not.toHaveBeenCalled();
  });
});
