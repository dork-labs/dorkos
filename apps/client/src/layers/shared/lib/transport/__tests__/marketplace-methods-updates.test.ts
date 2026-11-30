import { afterEach, describe, expect, it, vi } from 'vitest';

import { createMarketplaceMethods } from '../marketplace-methods';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

/** One target that runs nothing on its own. */
const TARGET = {
  installPath: '/x',
  latestVersion: '2.0.0',
  disclosed: null,
  contentHash: 'sha256:a',
};

describe('createMarketplaceMethods().applyMarketplaceUpdates', () => {
  it('refuses to pass off a waiting approval as a result', async () => {
    // Purpose: a 202 means nothing was reinstalled; the app must say so, not
    // report an apply with no checks as done.
    globalThis.fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ status: 'requires_confirmation', confirmationToken: 't' }), {
          status: 202,
        })
    ) as unknown as typeof fetch;

    await expect(
      createMarketplaceMethods('/api').applyMarketplaceUpdates({ targets: [TARGET] })
    ).rejects.toThrow(/These updates wait for approval/);
  });

  it('rejects with the server error rather than resolving a half-result', async () => {
    // Purpose: a refused batch (404 for an unknown path, 403 for approval) must
    // reach the person as an error, never as "nothing changed".
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            title: 'That doesn’t exist here.',
            status: 404,
            code: 'not_found',
            detail: 'Package not installed: flow',
          }),
          { status: 404 }
        )
    ) as unknown as typeof fetch;

    await expect(
      createMarketplaceMethods('/api').applyMarketplaceUpdates({
        targets: [{ ...TARGET, installPath: '/nope' }],
      })
    ).rejects.toThrow(/not installed/);
  });
});
