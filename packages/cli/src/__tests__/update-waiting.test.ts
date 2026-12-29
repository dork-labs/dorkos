import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import { parseUpdateArgs, runUpdate } from '../commands/update.js';

const DISCLOSED = {
  hooks: [{ event: 'PreToolUse', matcher: null, command: 'x', source: null }],
  schedules: [],
  mcpServers: [],
  lspServers: [],
  monitors: [],
  executables: [],
  skillTools: [],
  skillCommands: [],
};

const CHECK = {
  packageName: 'flow',
  installedVersion: '1.0.0',
  latestVersion: '2.0.0',
  hasUpdate: true,
  marketplace: 'dorkos-community',
  status: 'update-available',
  installedVersionSource: 'package',
  latestVersionSource: 'package',
  installPath: '/made-up/plugins/flow',
  scope: 'global',
  disclosed: DISCLOSED,
  contentHash: 'sha256:made-up',
};

/** What a script's key gets while a person decides whether it may install packages. */
const permissionAsk = (approvalToken: string) => ({
  status: 'approval_required',
  approvalId: 'made-up-approval',
  approvalToken,
  message: '"Install a package" is set to ask a person first. DorkOS has asked them.',
  retry: { instructions: 'Send the same request again with the "X-DorkOS-Approval" header.' },
});

/** What it gets while a person decides about what the new versions run. */
const packageAsk = (confirmationToken: string) => ({
  status: 'requires_confirmation',
  confirmationToken,
  message: 'A person must approve these updates in DorkOS.',
});

describe('an update that waits for a person', () => {
  let errSpy: MockInstance<typeof console.error>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** Run the command as typed, with the server answering the apply this way. */
  async function run(argv: string[], status: number, answer: unknown) {
    fetchMock.mockReset();
    errSpy.mockClear();
    const reply = (code: number, body: unknown) => ({
      ok: code < 300,
      status: code,
      statusText: 'mock',
      json: async () => body,
    });
    fetchMock
      .mockResolvedValueOnce(reply(200, { checks: [CHECK] }))
      .mockResolvedValueOnce(reply(status, answer));
    const code = await runUpdate(parseUpdateArgs(argv));
    const sent = fetchMock.mock.calls[1]![1];
    const lines = errSpy.mock.calls.map((call) => String(call[0]));
    const retry = lines.find((line) => line.startsWith('Retry with: '));
    return {
      code,
      lines,
      permission: sent.headers['X-DorkOS-Approval'],
      approval: JSON.parse(sent.body).confirmationToken,
      retry: retry?.replace('Retry with: dorkos marketplace update ', ''),
    };
  }

  it('says nothing was updated, that a person has to say yes, and where they answer', async () => {
    const res = await run(['--apply', '--yes'], 202, permissionAsk('ask-1'));

    expect(res.code).toBe(1);
    expect(res.lines).toEqual([
      "Nothing was updated yet. It is waiting for a person's yes.",
      '"Install a package" is set to ask a person first. DorkOS has asked them.',
      'To answer, open the DorkOS app and look under "Needs you".',
      'Retry with: dorkos marketplace update --apply --yes --permission ask-1',
    ]);
  });

  it('finishes by running each printed line, through every yes the server wants', async () => {
    // Purpose: the server takes the two yeses in different places and uses each up, so the
    // printed lines alone have to carry a script from the first ask to the update.
    const first = await run(['flow', '--apply', '--yes'], 202, permissionAsk('ask-1'));
    expect([first.permission, first.approval]).toEqual([undefined, undefined]);

    const second = await run(first.retry!.split(' '), 202, packageAsk('package-1'));
    expect([second.permission, second.approval]).toEqual(['ask-1', undefined]);

    const third = await run(second.retry!.split(' '), 202, permissionAsk('ask-2'));
    expect([third.permission, third.approval]).toEqual([undefined, 'package-1']);

    const last = await run(third.retry!.split(' '), 200, { checks: [] });
    expect([last.permission, last.approval]).toEqual(['ask-2', 'package-1']);
    expect([last.code, last.lines]).toEqual([0, []]);
  });

  it('keeps the project in the retry line, quoted for a shell', async () => {
    const argv = ['--apply', '--yes', '--project', '/made-up/my web'];
    const res = await run(argv, 202, permissionAsk('ask-1'));

    expect(res.retry).toBe("--apply --yes --project '/made-up/my web' --permission ask-1");
  });
});
