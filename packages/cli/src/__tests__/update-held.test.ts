import { describe, it, expect, vi, afterEach } from 'vitest';

import { runUpdate } from '../commands/update.js';

/** Build a fetch `Response`-like object that the api-client can consume. */
function mockResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: 'mock',
    json: async () => body,
  } as unknown as Response;
}

describe('runUpdate with an update held for a newer DorkOS (DOR-4254)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('says it needs a newer DorkOS, never "up to date"', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        mockResponse(200, {
          checks: [
            {
              packageName: 'flow',
              installedVersion: '0.98.0',
              latestVersion: '0.99.0',
              hasUpdate: false,
              marketplace: 'dorkos-community',
              status: 'current',
              installedVersionSource: 'package',
              latestVersionSource: 'package',
              needsDorkosVersion: '0.200.0',
              note: '0.99.0 needs DorkOS 0.200.0 or newer, and this computer has 0.150.0. Update DorkOS to get it.',
            },
          ],
        })
      )
    );

    expect(await runUpdate({ name: 'flow' })).toBe(0);

    const out = logSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(out).toContain('flow  needs DorkOS 0.200.0 to update');
    expect(out).toContain('1 needs a newer DorkOS.');
    expect(out).not.toContain('up to date');
  });
});
