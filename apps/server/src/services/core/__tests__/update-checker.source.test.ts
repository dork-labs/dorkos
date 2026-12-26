import os from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Which published version an install is measured against. npm can be ahead of
 * the app files, so the Mac and Windows apps must never read npm's.
 *
 * No module of ours is mocked: a release build is one with `__CLI_VERSION__`,
 * and the launcher says the rest through the environment.
 */

const fetchMock = vi.fn();

/** Load the checker as a release build, and read once its refresh has landed. */
async function latestFor(launcher: string, platform: NodeJS.Platform): Promise<string | null> {
  vi.stubEnv('DORKOS_DISTRIBUTION', launcher);
  vi.spyOn(os, 'platform').mockReturnValue(platform);
  const { getLatestVersion, settleRefresh } = await import('../update-checker.js');
  await getLatestVersion();
  await settleRefresh();
  return getLatestVersion();
}

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('__CLI_VERSION__', '1.0.0');
  vi.stubGlobal('fetch', fetchMock);
  for (const name of [
    'DORKOS_UPDATE_CHECK_DISABLED',
    'DO_NOT_TRACK',
    'DORKOS_TELEMETRY_DISABLED',
    'DORKOS_SERVER_ROLE',
  ]) {
    vi.stubEnv(name, undefined);
  }
  fetchMock.mockReset().mockImplementation(async (url: string) => {
    if (url.startsWith('https://registry.npmjs.org/')) return Response.json({ version: '3.0.0' });
    const version = url.endsWith('/latest-mac.yml') ? '2.0.0' : '2.1.0';
    return new Response(`version: ${version}\nfiles:\n  - url: DorkOS.zip\n    size: 1\n`);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('the update source', () => {
  it.each<[string, NodeJS.Platform, string, string]>([
    ['desktop', 'darwin', '/releases/latest/download/latest-mac.yml', '2.0.0'],
    ['desktop', 'win32', '/releases/latest/download/latest.yml', '2.1.0'],
    ['npm', 'darwin', 'registry.npmjs.org/dorkos/latest', '3.0.0'],
    ['homebrew', 'darwin', 'registry.npmjs.org/dorkos/latest', '3.0.0'],
    ['docker', 'linux', 'registry.npmjs.org/dorkos/latest', '3.0.0'],
  ])('for %s on %s is %s', async (launcher, platform, url, version) => {
    expect(await latestFor(launcher, platform)).toBe(version);
    expect(fetchMock.mock.calls.map(([asked]) => asked)).toEqual([expect.stringContaining(url)]);
  });

  it('is unknown, never npm’s, while the app files are not out', async () => {
    fetchMock.mockResolvedValue(new Response('Not Found', { status: 404 }));
    expect(await latestFor('desktop', 'darwin')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
