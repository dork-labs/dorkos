/**
 * A server where the marketplace is not running answers every
 * `/api/marketplace` call 503 with a marketplace-off code and one sentence
 * saying why (DOR-4777): Relay is off (`marketplace_needs_relay`), or the
 * marketplace failed to start (`marketplace_not_started`). `dorkos install`
 * and `dorkos update` must print that sentence once and exit non-zero, and
 * never call the server older than the CLI, which is what they said when the
 * same call was the API's bare 404.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';

import { runInstall } from '../commands/install.js';
import { runUpdate } from '../commands/update.js';

/** A fetch `Response`-like object the api-client can consume. */
function mockResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: 'mock',
    json: async () => body,
  } as unknown as Response;
}

/** What each marketplace-off code answers with. */
const OFF: Array<[string, string]> = [
  [
    'marketplace_needs_relay',
    'The marketplace needs agent messaging (Relay), which is off: turn it on in ' +
      'Settings › Advanced › Tools, then restart DorkOS.',
  ],
  [
    'marketplace_not_started',
    "The marketplace didn't start because extensions or agent messaging (Relay) " +
      'failed to start: the reason is in the DorkOS log.',
  ],
];

/** Every marketplace call on a server with the marketplace off for `code`. */
const marketplaceOff = (code: string, sentence: string) =>
  vi.fn().mockResolvedValue(
    mockResponse(503, {
      type: `urn:dorkos:problem:${code}`,
      title: 'The marketplace is off.',
      status: 503,
      code,
      detail: sentence,
    })
  );

/** A server started before this CLI: the API's bare 404 for an unknown route. */
const olderServer = () =>
  vi.fn().mockResolvedValue(mockResponse(404, { error: 'Not found', code: 'API_NOT_FOUND' }));

describe('the marketplace when it is not running', () => {
  let logSpy: MockInstance<typeof console.log>;
  let errSpy: MockInstance<typeof console.error>;

  /** Everything printed, both streams, one string per line. */
  const lines = (): string[] =>
    [...logSpy.mock.calls, ...errSpy.mock.calls].map((call) => String(call[0]));

  beforeEach(() => {
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    logSpy.mockRestore();
    errSpy.mockRestore();
    vi.unstubAllGlobals();
  });

  describe.each(OFF)('(%s)', (code, sentence) => {
    it('dorkos update <pkg> prints the one sentence and exits 1, not a "could not check" row', async () => {
      // Purpose: the one branch this needs. Without it the per-package door
      // turned the 503 into "<pkg>  could not check: …" and exited 0.
      vi.stubGlobal('fetch', marketplaceOff(code, sentence));

      const exit = await runUpdate({ name: 'demo-pkg' });

      expect(exit).toBe(1);
      expect(lines()).toEqual([`Error: ${sentence}`]);
    });

    // Regression cases: these pass through each command's generic error path
    // (the error's message is the server's sentence, and a 503 is never an
    // older server), so they pin the outcome rather than a branch of their own.
    it.each([
      ['dorkos install <pkg> --yes', () => runInstall({ name: 'demo-pkg', yes: true })],
      [
        'dorkos update <pkg> --apply --yes',
        () => runUpdate({ name: 'demo-pkg', apply: true, yes: true }),
      ],
      ['dorkos update --apply --yes', () => runUpdate({ apply: true, yes: true })],
      ['dorkos update', () => runUpdate({})],
    ])('%s prints the one sentence, exits 1, and never says older', async (_label, run) => {
      vi.stubGlobal('fetch', marketplaceOff(code, sentence));

      const exit = await run();

      expect(exit).toBe(1);
      expect(lines()).toEqual([`Error: ${sentence}`]);
      expect(lines().join('\n')).not.toMatch(/older/i);
    });
  });

  it('still tells a genuinely older server apart: dorkos update --apply says restart', async () => {
    vi.stubGlobal('fetch', olderServer());

    const exit = await runUpdate({ name: 'demo-pkg', apply: true, yes: true });

    expect(exit).toBe(1);
    expect(lines().join('\n')).toMatch(/older than this CLI.*Restart DorkOS/s);
    expect(lines().join('\n')).not.toMatch(/Relay/);
  });
});
