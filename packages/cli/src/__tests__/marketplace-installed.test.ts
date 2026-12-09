import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';

import {
  parseMarketplaceInstalledArgs,
  renderInstalledTable,
  runMarketplaceInstalled,
} from '../commands/marketplace-installed.js';

/** Build a fetch `Response`-like object that the api-client can consume. */
function mockResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: 'mock',
    json: async () => body,
  } as unknown as Response;
}

const GLOBAL_FLOW = {
  name: 'flow',
  version: '0.7.3',
  type: 'plugin' as const,
  installPath: '/home/u/.dork/plugins/flow',
  scope: 'global' as const,
};

const ALPHA_FLOW = {
  name: 'flow',
  version: '0.7.2',
  type: 'plugin' as const,
  installPath: '/work/alpha/.dork/plugins/flow',
  scope: 'agent-local' as const,
  agentPath: '/work/alpha',
  agentId: 'a1',
  agentName: 'Alpha',
};

/** Everything printed to stdout through console.log, one string. */
function printed(spy: MockInstance<typeof console.log>): string {
  return spy.mock.calls.map((c) => String(c[0])).join('\n');
}

describe('parseMarketplaceInstalledArgs', () => {
  it('defaults to every scope and human output', () => {
    expect(parseMarketplaceInstalledArgs([])).toEqual({
      projectPath: undefined,
      json: false,
      verify: false,
    });
  });

  it('parses --project and --json', () => {
    expect(
      parseMarketplaceInstalledArgs(['--project', '/work/alpha', '--json', '--verify'])
    ).toEqual({
      projectPath: '/work/alpha',
      json: true,
      verify: true,
    });
  });

  it('names the command on an unknown option', () => {
    expect(() => parseMarketplaceInstalledArgs(['--all'])).toThrow(
      /Unknown option for 'marketplace installed': --all/
    );
  });
});

describe('renderInstalledTable', () => {
  it('shows each installation on its own row, with where it lives', () => {
    // Purpose: the same package in two scopes is two rows, told apart by
    // place: `global`, or the agent's name.
    const lines = renderInstalledTable([GLOBAL_FLOW, ALPHA_FLOW]).split('\n');

    expect(lines[0]).toMatch(/^NAME\s+VERSION\s+TYPE\s+WHERE$/);
    expect(lines[2]).toMatch(/^flow\s+0\.7\.3\s+plugin\s+global$/);
    expect(lines[3]).toMatch(/^flow\s+0\.7\.2\s+plugin\s+Alpha$/);
  });

  it("falls back to the project path when an install's agent has no name", () => {
    const { agentName: _drop, ...unnamed } = ALPHA_FLOW;

    expect(renderInstalledTable([unnamed])).toMatch(/plugin\s+\/work\/alpha$/m);
  });

  it('flags linked, overriding and incomplete installs in a NOTES column', () => {
    // Purpose: a linked working copy is never updated in place, so the listing
    // must say which installs are linked (DOR-2193).
    const table = renderInstalledTable([
      { ...GLOBAL_FLOW, name: 'dev', linked: true },
      { ...ALPHA_FLOW, scope: 'override' },
      { ...GLOBAL_FLOW, name: 'mcp-thing', dependencyWarnings: ['npm install failed'] },
    ]);

    expect(table.split('\n')[0]).toMatch(/WHERE\s+NOTES$/);
    expect(table).toMatch(/^dev\s+.*global\s+linked$/m);
    expect(table).toMatch(/^flow\s+.*Alpha\s+overrides global$/m);
    expect(table).toMatch(/^mcp-thing\s+.*global\s+libraries incomplete$/m);
  });

  it('tells audit findings apart from libraries that did not install (DOR-2395)', () => {
    const finding =
      "npm lists known security problems in 1 of this package's libraries (1 high). Most serious: bad-lib (high).";
    const table = renderInstalledTable([
      { ...GLOBAL_FLOW, name: 'audited', dependencyWarnings: [finding] },
      { ...GLOBAL_FLOW, name: 'both', dependencyWarnings: ['npm install failed', finding] },
    ]);

    expect(table).toMatch(/^audited\s+.*global\s+known library problems$/m);
    expect(table).toMatch(/^both\s+.*global\s+libraries incomplete, known library problems$/m);
  });

  // DOR-2696: a dev link names its folder, and says when the folder is gone.
  it('marks dev links with their folder, and a missing folder', () => {
    const table = renderInstalledTable([
      { ...GLOBAL_FLOW, devLink: { path: '/code/flow', state: 'active', parked: false } },
      {
        ...GLOBAL_FLOW,
        name: 'fmt',
        version: 'unknown',
        devLink: { path: '/code/fmt', state: 'folder-missing', parked: true },
      },
    ]);

    expect(table).toMatch(/^flow\s+.*global\s+dev link → \/code\/flow$/m);
    expect(table).toMatch(/^fmt\s+.*global\s+dev link → \/code\/fmt \(folder missing\)$/m);
  });

  it('leaves the NOTES column out when no row has a note', () => {
    expect(renderInstalledTable([GLOBAL_FLOW])).not.toContain('NOTES');
  });
});

describe('runMarketplaceInstalled', () => {
  let logSpy: MockInstance<typeof console.log>;
  let errSpy: MockInstance<typeof console.error>;
  let writeSpy: MockInstance<typeof process.stdout.write>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    logSpy.mockRestore();
    errSpy.mockRestore();
    writeSpy.mockRestore();
    vi.unstubAllGlobals();
  });

  // Purpose (DOR-4982): the list comes in pages; the command reads every page
  // and keeps the server's order.
  it('lists every scope from every page of GET /installed and exits 0', async () => {
    fetchMock
      .mockResolvedValueOnce(mockResponse(200, { packages: [ALPHA_FLOW], nextCursor: 'c1' }))
      .mockResolvedValueOnce(mockResponse(200, { packages: [GLOBAL_FLOW], nextCursor: null }));

    const code = await runMarketplaceInstalled({ json: false, verify: false });

    expect(code).toBe(0);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/marketplace\/installed\?limit=200$/);
    expect(init.method).toBe('GET');
    expect(fetchMock.mock.calls[1]?.[0]).toMatch(/\?cursor=c1&limit=200$/);
    const rows = printed(logSpy)
      .split('\n')
      .filter((line) => line.startsWith('flow'));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatch(/Alpha$/);
    expect(rows[1]).toMatch(/global$/);
  });

  // Purpose (DOR-2696): the footer's unlink line must work when pasted. A
  // project's dev link is unlinked with its project; without --project the
  // command looks in the global slot and says nothing is linked there.
  it("names a project dev link's project in the unlink hint", async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse(200, {
        packages: [
          {
            ...ALPHA_FLOW,
            agentName: undefined,
            agentPath: '/work/my alpha',
            devLink: { path: '/code/flow', state: 'active', parked: false },
          },
        ],
      })
    );

    await runMarketplaceInstalled({ json: false, verify: false });

    expect(printed(logSpy)).toContain(
      "To switch back, run: dorkos marketplace unlink flow --project '/work/my alpha'"
    );
  });

  it('gives a global dev link a bare unlink hint', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse(200, {
        packages: [
          { ...GLOBAL_FLOW, devLink: { path: '/code/flow', state: 'active', parked: false } },
        ],
      })
    );

    await runMarketplaceInstalled({ json: false, verify: false });

    expect(printed(logSpy)).toContain('To switch back, run: dorkos marketplace unlink flow');
  });

  it("forwards --project as the projectPath query, for that project's view", async () => {
    fetchMock.mockResolvedValueOnce(mockResponse(200, { packages: [] }));

    await runMarketplaceInstalled({ projectPath: '/work/my app', json: false, verify: false });

    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url).toMatch(/\/api\/marketplace\/installed\?projectPath=%2Fwork%2Fmy\+app&limit=200$/);
  });

  // Purpose (DOR-2197): --verify asks the server to verify, shows a FILES
  // column, and says what an older install needs.
  it('--verify asks for integrity and shows a FILES column', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse(200, {
        packages: [
          { ...GLOBAL_FLOW, integrity: { status: 'clean', customized: [] } },
          {
            ...ALPHA_FLOW,
            integrity: {
              status: 'modified',
              changed: ['a.md', 'b.md'],
              missing: ['c.md'],
              added: [],
              customized: [],
            },
          },
          {
            ...GLOBAL_FLOW,
            name: 'old',
            integrity: { status: 'unknown', reason: 'no-record', check: { source: 'fetchable' } },
          },
          {
            ...GLOBAL_FLOW,
            name: 'from-folder',
            integrity: { status: 'unknown', reason: 'no-record', check: { source: 'local' } },
          },
        ],
      })
    );

    await runMarketplaceInstalled({ json: false, verify: true });

    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url).toMatch(/\/api\/marketplace\/installed\?verify=true&limit=200$/);
    const out = printed(logSpy);
    expect(out.split('\n')[0]).toMatch(/WHERE\s+FILES$/);
    expect(out).toMatch(/flow\s+0\.7\.3\s+plugin\s+global\s+as installed/);
    expect(out).toMatch(/Alpha\s+changed \(3\)/);
    expect(out).toMatch(/old\s.*\s+unknown/);
    expect(out).toMatch(/dorkos marketplace check-files old/);
    // A package installed from a folder has nothing to compare with: reinstall.
    expect(out).toMatch(/from-folder.*reinstall/i);
    expect(out).not.toMatch(/check-files from-folder/);
  });

  // Purpose (DOR-2322): a guessed record reads as unknown, like an older
  // install, and files an update kept unproven show in FILES with what to do.
  it('--verify shows guessed records as unknown and counts unsorted kept files', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse(200, {
        packages: [
          {
            ...GLOBAL_FLOW,
            integrity: {
              status: 'clean',
              customized: [],
              unproven: {
                files: ['a.md', 'skills/b/SKILL.md'],
                running: ['skills/b/SKILL.md'],
                check: { source: 'fetchable' },
                keepKey: 'sha256:kept',
              },
            },
          },
          {
            ...GLOBAL_FLOW,
            name: 'guessed',
            integrity: { status: 'unknown', reason: 'inferred', check: { source: 'fetchable' } },
          },
        ],
      })
    );

    await runMarketplaceInstalled({ json: false, verify: true });

    const out = printed(logSpy);
    expect(out).toMatch(/flow\s.*\s+as installed, 2 kept \(1 still runs\)/);
    expect(out).toMatch(/guessed\s.*\s+unknown/);
    expect(out).toMatch(/dorkos marketplace check-files guessed/);
    expect(out).toMatch(
      /kept: files an update kept because DorkOS couldn't tell whether they were yours\. Some still run\. Run 'dorkos marketplace check-files flow' to sort them\./
    );
  });

  it('explains a linked install beneath the table', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse(200, { packages: [{ ...GLOBAL_FLOW, linked: true }] })
    );

    await runMarketplaceInstalled({ json: false, verify: false });

    expect(printed(logSpy)).toMatch(/linked:.*update .*source/i);
  });

  it('says so when nothing is installed', async () => {
    fetchMock.mockResolvedValueOnce(mockResponse(200, { packages: [] }));

    const code = await runMarketplaceInstalled({ json: false, verify: false });

    expect(code).toBe(0);
    expect(printed(logSpy)).toContain('No packages installed.');
  });

  it('--json writes { installed } with the server rows untouched, and nothing else', async () => {
    // Purpose: the JSON shape is a contract scripts read: an object, like
    // outdated's, holding the API's own rows.
    fetchMock.mockResolvedValueOnce(mockResponse(200, { packages: [GLOBAL_FLOW, ALPHA_FLOW] }));

    const code = await runMarketplaceInstalled({ json: true, verify: false });

    expect(code).toBe(0);
    expect(writeSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(writeSpy.mock.calls[0]?.[0]))).toEqual({
      installed: [GLOBAL_FLOW, ALPHA_FLOW],
    });
    expect(logSpy).not.toHaveBeenCalled();
  });

  it('exits 1 with the reason on stderr when the server cannot be reached', async () => {
    fetchMock.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));

    const code = await runMarketplaceInstalled({ json: true, verify: false });

    expect(code).toBe(1);
    expect(writeSpy).not.toHaveBeenCalled();
    expect(errSpy.mock.calls.map((c) => String(c[0])).join('\n')).toMatch(
      /Cannot reach DorkOS server/
    );
  });
});
