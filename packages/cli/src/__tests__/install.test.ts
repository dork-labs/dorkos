import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';

import { parseInstallArgs, runInstall } from '../commands/install.js';

/**
 * Build a fetch `Response`-like object that the api-client can consume.
 * Returns a tuple of (status, json) so each test can specify what the
 * mocked endpoint should yield.
 */
function mockResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: 'mock',
    json: async () => body,
  } as unknown as Response;
}

const PREVIEW_BODY = {
  manifest: { name: 'demo-pkg', version: '1.2.3' },
  packagePath: '/tmp/demo-pkg',
  preview: {
    fileChanges: [{ path: 'foo.ts', action: 'create' as const }],
    extensions: [],
    hooks: [],
    unreadableHooks: [],
    mcpServers: [],
    lspServers: [],
    monitors: [],
    executables: [],
    skillTools: [],
    skillCommands: [],
    skippedLinks: [],
    unreadableDeclarations: [],
    npmDependencies: [],
    schedules: [],
    secrets: [],
    externalHosts: [],
    requires: [],
    conflicts: [],
  },
};

const INSTALL_BODY = {
  ok: true,
  packageName: 'demo-pkg',
  version: '1.2.3',
  type: 'plugin',
  installPath: '/home/user/.dork/plugins/demo-pkg',
  warnings: [],
};

describe('parseInstallArgs', () => {
  it('parses a bare name with no options', () => {
    const args = parseInstallArgs(['demo-pkg']);
    expect(args.name).toBe('demo-pkg');
    expect(args.force).toBe(false);
    expect(args.yes).toBe(false);
  });

  it('parses --force, --yes, --project, --marketplace, --source', () => {
    const args = parseInstallArgs([
      'demo-pkg',
      '--force',
      '--yes',
      '--project',
      '/tmp/web',
      '--marketplace',
      'dorkos-community',
      '--source',
      'https://github.com/example/repo',
    ]);
    expect(args).toEqual({
      name: 'demo-pkg',
      force: true,
      yes: true,
      projectPath: '/tmp/web',
      marketplace: 'dorkos-community',
      source: 'https://github.com/example/repo',
    });
  });

  it('splits <name>@<marketplace> shorthand', () => {
    const args = parseInstallArgs(['demo-pkg@dorkos-community']);
    expect(args.name).toBe('demo-pkg');
    expect(args.marketplace).toBe('dorkos-community');
  });

  it('prefers explicit --marketplace over the @<marketplace> shorthand', () => {
    const args = parseInstallArgs(['demo-pkg@stale', '--marketplace', 'fresh']);
    // Explicit flag wins; the raw @stale segment is left in the name.
    expect(args.marketplace).toBe('fresh');
    expect(args.name).toBe('demo-pkg@stale');
  });

  it('throws on missing name', () => {
    expect(() => parseInstallArgs([])).toThrow(/Missing required <name>/);
  });

  it('throws on unknown option', () => {
    expect(() => parseInstallArgs(['demo-pkg', '--nope'])).toThrow(
      /Unknown option for 'marketplace install': --nope/
    );
  });
});

describe('runInstall', () => {
  let logSpy: MockInstance<typeof console.log>;
  let errSpy: MockInstance<typeof console.error>;
  let originalIsTTY: boolean | undefined;

  beforeEach(() => {
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    originalIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true });
  });

  afterEach(() => {
    logSpy.mockRestore();
    errSpy.mockRestore();
    Object.defineProperty(process.stdin, 'isTTY', { value: originalIsTTY, configurable: true });
    vi.unstubAllGlobals();
  });

  it('happy path: previews, prompts via --yes, installs, prints summary', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(mockResponse(200, PREVIEW_BODY))
      .mockResolvedValueOnce(mockResponse(200, INSTALL_BODY));
    vi.stubGlobal('fetch', fetchMock);

    const code = await runInstall({ name: 'demo-pkg', yes: true });

    expect(code).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [previewUrl] = fetchMock.mock.calls[0];
    const [installUrl] = fetchMock.mock.calls[1];
    expect(previewUrl).toContain('/api/marketplace/packages/demo-pkg/previews');
    expect(installUrl).toContain('/api/marketplace/packages/demo-pkg/install');

    const allLogs = logSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(allLogs).toContain('demo-pkg@1.2.3');
    expect(allLogs).toContain('Installed demo-pkg@1.2.3 to /home/user/.dork/plugins/demo-pkg');
  });

  it('holds the install to what it printed, by sending the preview\u2019s disclosure back', async () => {
    // Purpose: the person approves what the preview printed; the server
    // installs only a package that still runs exactly that (DOR-2306).
    const disclosed = {
      hooks: [{ event: 'Stop', matcher: null, command: 'echo hi', source: null }],
      schedules: [],
      mcpServers: [],
      lspServers: [],
      monitors: [],
      executables: [],
      skillTools: [],
      skillCommands: [],
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(mockResponse(200, { ...PREVIEW_BODY, disclosed }))
      .mockResolvedValueOnce(mockResponse(200, INSTALL_BODY));
    vi.stubGlobal('fetch', fetchMock);

    await runInstall({ name: 'demo-pkg', yes: true });

    const [, installInit] = fetchMock.mock.calls[1];
    expect(JSON.parse(installInit.body).approvedDisclosure).toEqual(disclosed);
    // The preview request itself never carries one.
    const [, previewInit] = fetchMock.mock.calls[0];
    expect(JSON.parse(previewInit.body)).not.toHaveProperty('approvedDisclosure');
  });

  it('sends the preview\u2019s content hash, and prints how to retry when a person must approve', async () => {
    // Purpose: an agent's global install that runs things waits on a card
    // (DOR-2306); the CLI says so and names the retry instead of claiming success.
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        mockResponse(200, { ...PREVIEW_BODY, disclosed: { hooks: [] }, contentHash: 'sha256:s' })
      )
      .mockResolvedValueOnce(
        mockResponse(202, {
          status: 'requires_confirmation',
          confirmationToken: 'tok-7',
          message: 'A person must approve this install in DorkOS first.',
        })
      );
    vi.stubGlobal('fetch', fetchMock);

    const code = await runInstall({ name: 'demo-pkg', yes: true });

    expect(code).toBe(1);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).approvedContentHash).toBe('sha256:s');
    const errors = errSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(errors).toContain(
      'Retry with: dorkos marketplace install demo-pkg --yes --approval tok-7'
    );
  });

  it('waits when a person must allow the install, and the printed line finishes it', async () => {
    // Purpose: this yes goes back in a header, not the body, and the retry has to
    // install the same package from the same place or it is a different request.
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(mockResponse(200, PREVIEW_BODY))
      .mockResolvedValueOnce(
        mockResponse(202, {
          status: 'approval_required',
          approvalId: 'made-up-approval',
          approvalToken: 'ask-1',
          message: 'DorkOS has asked a person.',
        })
      )
      .mockResolvedValueOnce(mockResponse(200, PREVIEW_BODY))
      .mockResolvedValueOnce(mockResponse(200, INSTALL_BODY));
    vi.stubGlobal('fetch', fetchMock);
    const argv = ['demo-pkg@made-up', '--force', '--yes', '--project', '/made-up/web'];

    expect(await runInstall(parseInstallArgs(argv))).toBe(1);
    expect(logSpy.mock.calls.flat().join('\n')).not.toContain('Installed');
    const lines = errSpy.mock.calls.map((c) => String(c[0]));
    expect(lines.slice(0, 3)).toEqual([
      "Nothing was installed yet. It is waiting for a person's yes.",
      'DorkOS has asked a person.',
      'To answer, open the DorkOS app and look under "Needs you".',
    ]);
    const start = 'Retry with: dorkos marketplace install ';
    expect(lines[3]).toBe(
      `${start}demo-pkg --marketplace made-up --force --yes --project /made-up/web --permission ask-1`
    );

    const retry = parseInstallArgs(lines[3]!.replace(start, '').split(' '));
    expect(await runInstall(retry)).toBe(0);
    const [, asked, , retried] = fetchMock.mock.calls;
    expect(asked![1].headers['X-DorkOS-Approval']).toBeUndefined();
    expect(retried![1].headers['X-DorkOS-Approval']).toBe('ask-1');
    expect(JSON.parse(retried![1].body)).toEqual(JSON.parse(asked![1].body));
  });

  it('non-TTY without --yes treats the prompt as a decline and cancels', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(mockResponse(200, PREVIEW_BODY));
    vi.stubGlobal('fetch', fetchMock);

    const code = await runInstall({ name: 'demo-pkg' });

    expect(code).toBe(0);
    // Only the preview call — install was never made.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const allLogs = logSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(allLogs).toContain('Install cancelled.');
  });

  it('prints the server refusal for an address DorkOS will not install from (DOR-1799)', async () => {
    // `dorkos install 'x@ext::sh -c id'` — parsed into name `x` + "marketplace"
    // `ext::sh -c id`, which the server resolves as a direct address and
    // refuses at the git seam. The sentence is written for the person reading
    // it, so the CLI prints it as sent rather than summarising it.
    const refusal =
      "That address isn't one DorkOS can install a package from. Use an https://, ssh:// or " +
      'git@host:path address for a git repository, or a file:// path to a folder on this machine.';
    const fetchMock = vi.fn().mockResolvedValueOnce(
      mockResponse(400, {
        title: 'Refused.',
        status: 400,
        code: 'invalid_request',
        detail: refusal,
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const code = await runInstall({ name: 'x', marketplace: "ext::sh -c 'id'", yes: true });

    expect(code).toBe(1);
    // The refusal came from the PREVIEW call — nothing was installed, and no
    // second request was made.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const allErr = errSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(allErr).toBe(`Error: ${refusal}`);
  });

  it('blocks install on error-level conflicts unless --force', async () => {
    const previewWithConflict = {
      ...PREVIEW_BODY,
      preview: {
        ...PREVIEW_BODY.preview,
        conflicts: [
          {
            level: 'error' as const,
            type: 'package-name',
            description: 'Already installed',
            conflictingPackage: 'demo-pkg',
          },
        ],
      },
    };
    const fetchMock = vi.fn().mockResolvedValueOnce(mockResponse(200, previewWithConflict));
    vi.stubGlobal('fetch', fetchMock);

    const code = await runInstall({ name: 'demo-pkg', yes: true });

    expect(code).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const allErr = errSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(allErr).toContain('blocked by error-level conflicts');
  });

  it('proceeds past error-level conflicts when --force is set', async () => {
    const previewWithConflict = {
      ...PREVIEW_BODY,
      preview: {
        ...PREVIEW_BODY.preview,
        conflicts: [
          {
            level: 'error' as const,
            type: 'package-name',
            description: 'Already installed',
          },
        ],
      },
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(mockResponse(200, previewWithConflict))
      .mockResolvedValueOnce(mockResponse(200, INSTALL_BODY));
    vi.stubGlobal('fetch', fetchMock);

    const code = await runInstall({ name: 'demo-pkg', yes: true, force: true });

    expect(code).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('renders structured conflicts on HTTP 409 from install endpoint', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(mockResponse(200, PREVIEW_BODY))
      .mockResolvedValueOnce(
        mockResponse(409, {
          title: 'Refused.',
          status: 409,
          code: 'conflict',
          detail: 'Conflict detected',
          conflicts: [{ description: 'slot already bound to other-pkg' }],
        })
      );
    vi.stubGlobal('fetch', fetchMock);

    const code = await runInstall({ name: 'demo-pkg', yes: true });

    expect(code).toBe(1);
    const allErr = errSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(allErr).toContain('Conflict detected');
    expect(allErr).toContain('slot already bound to other-pkg');
  });

  it('forwards --project, --marketplace, --force in the request body', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(mockResponse(200, PREVIEW_BODY))
      .mockResolvedValueOnce(mockResponse(200, INSTALL_BODY));
    vi.stubGlobal('fetch', fetchMock);

    await runInstall({
      name: 'demo-pkg',
      yes: true,
      force: true,
      marketplace: 'dorkos-community',
      projectPath: '/tmp/web',
    });

    const [, previewInit] = fetchMock.mock.calls[0];
    const body = JSON.parse(previewInit.body);
    expect(body).toEqual({
      marketplace: 'dorkos-community',
      force: true,
      yes: true,
      projectPath: '/tmp/web',
    });
  });
});
