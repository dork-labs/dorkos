import { describe, it, expect, vi } from 'vitest';

import { registerMarketplaceTools } from './register-marketplace-tools.js';
import type { MarketplaceMcpDeps } from '../marketplace-mcp-tools.js';

/**
 * Build a stub `McpServer`-like object that records `registerTool()`
 * registrations so later phases can assert against the dispatch table
 * without pulling in the real `@modelcontextprotocol/sdk` runtime.
 */
function createStubMcpServer() {
  const registerTool = vi.fn();
  const stub = {
    registerTool,
  } as unknown as Parameters<typeof registerMarketplaceTools>[0];
  return { stub, registerTool };
}

/**
 * Build a deps bundle with vi.fn()-backed stubs for every collaborator. The
 * stub objects are intentionally cast through `unknown` because phase 1 only
 * exercises the wiring scaffold — phase 2/3 handlers will pass real services.
 */
function createStubDeps(): MarketplaceMcpDeps {
  return {
    dorkHome: '/tmp/.dork-test',
    installer: {} as MarketplaceMcpDeps['installer'],
    sourceManager: {} as MarketplaceMcpDeps['sourceManager'],
    fetcher: {} as MarketplaceMcpDeps['fetcher'],
    cache: {} as MarketplaceMcpDeps['cache'],
    uninstallFlow: {} as MarketplaceMcpDeps['uninstallFlow'],
    updateFlow: {} as MarketplaceMcpDeps['updateFlow'],
    confirmationProvider: {} as MarketplaceMcpDeps['confirmationProvider'],
    onPluginsChanged: vi.fn(),
    consent: { settle: vi.fn(async () => {}), removed: vi.fn() },
    logger: {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    },
  };
}

describe('registerMarketplaceTools', () => {
  it('marks the read-only marketplace lookups readOnlyHint: true', () => {
    const { stub, registerTool } = createStubMcpServer();
    const deps = createStubDeps();

    registerMarketplaceTools(stub, deps);

    const byName = new Map(
      registerTool.mock.calls.map((call) => [
        call[0] as string,
        call[1] as { annotations: Record<string, boolean> },
      ])
    );
    for (const name of [
      'marketplace_search',
      'marketplace_get',
      'marketplace_list_marketplaces',
      'marketplace_list_installed',
      'marketplace_recommend',
    ]) {
      expect(byName.get(name)?.annotations.readOnlyHint, name).toBe(true);
    }
    for (const name of [
      'marketplace_install',
      'marketplace_update',
      'marketplace_uninstall',
      'marketplace_create_package',
    ]) {
      expect(byName.get(name)?.annotations.readOnlyHint, name).toBe(false);
    }
  });
});
