import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Logger } from '@dorkos/shared/logger';
import { PackageFetcher } from '../package-fetcher.js';
import type { MarketplaceSource } from '../types.js';

const logger: Logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const source: MarketplaceSource = {
  name: 'dorkos-community',
  source: 'https://github.com/dorkos/marketplace.git',
  enabled: true,
  addedAt: '2026-01-01T00:00:00.000Z',
};
// A remote sidecar read touches neither the cache nor git.
const fetcher = new PackageFetcher({} as never, {} as never, logger);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('reading a remote dorkos.json (DOR-3069)', () => {
  // Purpose: the update check keeps the last known security fixes only when a
  // marketplace's sidecar couldn't be read, never when the marketplace has none.
  it('reads a 404 as no sidecar at all', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('nope', { status: 404 })));
    expect(await fetcher.readDorkosSidecar(source)).toEqual({ kind: 'absent' });
  });

  it('reads a server error, a network failure and invalid JSON as unreadable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('down', { status: 503 })));
    expect(await fetcher.readDorkosSidecar(source)).toEqual({ kind: 'unreadable' });

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));
    expect(await fetcher.readDorkosSidecar(source)).toEqual({ kind: 'unreadable' });

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{ not json')));
    expect(await fetcher.readDorkosSidecar(source)).toEqual({ kind: 'unreadable' });
  });

  it('reads a valid sidecar as found, and fetchDorkosSidecar still answers it or null', async () => {
    const body = JSON.stringify({ schemaVersion: 1, plugins: {} });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () => new Response(body))
    );
    expect((await fetcher.readDorkosSidecar(source)).kind).toBe('found');
    expect(await fetcher.fetchDorkosSidecar(source)).toEqual({ schemaVersion: 1, plugins: {} });

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('down', { status: 503 })));
    expect(await fetcher.fetchDorkosSidecar(source)).toBeNull();
  });
});
