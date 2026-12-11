/**
 * DOR-2393: `dorkos update --apply` names the npm libraries each new version
 * downloads before it asks, marked New or Changed against the installed copy.
 * The server sends the installed list only when the install vouches for its
 * package.json, so a missing list marks every library New.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';

import { runUpdate } from '../commands/update.js';

function mockResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: 'mock',
    json: async () => body,
  } as unknown as Response;
}

const NOTHING = {
  hooks: [],
  schedules: [],
  mcpServers: [],
  lspServers: [],
  monitors: [],
  executables: [],
  skillTools: [],
  skillCommands: [],
};

function check(installedNpmDependencies?: Array<{ name: string; range: string }>) {
  return {
    packageName: 'flow',
    installedVersion: '1.0.0',
    latestVersion: '1.1.0',
    hasUpdate: true,
    marketplace: 'dorkos-community',
    status: 'update-available',
    installPath: '/home/.dork/plugins/flow',
    type: 'plugin',
    scope: 'global',
    disclosed: NOTHING,
    contentHash: 'sha256:x',
    npmDependencies: [
      { name: 'zod', range: '^4.1.0' },
      { name: 'left-pad', range: '1.3.0' },
      { name: 'chalk', range: '^5.0.0' },
    ],
    ...(installedNpmDependencies && { installedNpmDependencies }),
  };
}

async function printed(body: unknown): Promise<string> {
  const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(mockResponse(200, body))
      .mockResolvedValueOnce(mockResponse(200, { checks: [] }))
  );
  await runUpdate({ name: 'flow', apply: true, yes: true });
  return logSpy.mock.calls.map((c) => String(c[0])).join('\n');
}

describe('dorkos update --apply: npm libraries (DOR-2393)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('marks a new library New, a moved range Changed, and counts the rest', async () => {
    const out = await printed({
      checks: [
        check([
          { name: 'zod', range: '^4.0.0' },
          { name: 'chalk', range: '^5.0.0' },
        ]),
      ],
    });

    expect(out).toContain('    downloads the new npm library "left-pad" (version "1.3.0")');
    expect(out).toContain('    downloads the npm library "zod" (version "^4.1.0", was "^4.0.0")');
    expect(out).toContain('    1 npm library it already downloads stays the same');
  });

  it('marks every library New when the server sent no installed list', async () => {
    const out = await printed({ checks: [check()] });

    expect(out).toContain('downloads the new npm library "zod" (version "^4.1.0")');
    expect(out).toContain('downloads the new npm library "chalk" (version "^5.0.0")');
    expect(out).not.toContain('stays the same');
  });

  it('says when the new version changes which library versions npm fetches', async () => {
    const line = '    The new version also changes which exact library versions npm fetches.';
    expect(await printed({ checks: [{ ...check(), npmResolutionChanged: true }] })).toContain(line);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    expect(await printed({ checks: [{ ...check(), npmResolutionChanged: false }] })).not.toContain(
      line.trim()
    );
  });
});
