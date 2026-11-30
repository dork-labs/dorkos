import { afterEach, describe, expect, it, vi } from 'vitest';

import { createMarketplaceMethods } from '../marketplace-methods';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('createMarketplaceMethods().listInstalledPackages (DOR-2197)', () => {
  // Purpose: the list comes in pages (DOR-4982); the app reads every page and
  // keeps the server's order, so the installs show as they did before paging.
  it('reads every page, in the order the server sent them', async () => {
    const pages = [
      { packages: [{ name: 'zeta' }, { name: 'alpha' }], nextCursor: 'c1' },
      { packages: [{ name: 'mid' }], nextCursor: null },
    ];
    const fetchMock = vi.fn(
      async (_url: unknown) => new Response(JSON.stringify(pages.shift()), { status: 200 })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const rows = await createMarketplaceMethods('/api').listInstalledPackages();

    expect(rows.map((row) => row.name)).toEqual(['zeta', 'alpha', 'mid']);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      '/api/marketplace/installed?limit=200',
      '/api/marketplace/installed?cursor=c1&limit=200',
    ]);
  });
});
