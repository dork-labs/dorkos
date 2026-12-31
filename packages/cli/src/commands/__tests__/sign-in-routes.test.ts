/**
 * The commands for signing in and for the computer password, by their names of
 * today and their old ones, over real settings and a real database in a temp
 * data directory. Only the account service, the browser and typed input are
 * stand-ins.
 *
 * @vitest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initConfigManager } from '../../../server/services/core/config-manager.js';
import type { ConfigStore } from '../../config-commands.js';
import { createStdinPrompt } from '../auth-commands.js';
import type { CloudFlowClient } from '../cloud-commands.js';
import { runSignInRoute } from '../sign-in-routes.js';

// Assembled from parts, so the source never contains a literal address.
const EMAIL = 'owner' + '@' + 'dork.test';
const TOKEN = 'made-up-computer-key';
/** The first run of a command loads server modules, which is slow on a busy computer. */
const SLOW = 30_000;

const homes: string[] = [];

function makeHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-sign-in-routes-'));
  homes.push(home);
  return home;
}

beforeEach(() => {
  vi.stubEnv('DORKOS_DISTRIBUTION', '');
  vi.stubEnv('DORKOS_TELEMETRY_DISABLED', '1');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  while (homes.length) fs.rmSync(homes.pop()!, { recursive: true, force: true });
});

/** An account service that says yes at once. */
function fakeClient() {
  const report = { platform: 'darwin', dorkosVersion: '0.0.0' };
  return {
    resolveCloudBaseUrl: () => 'https://account.test',
    buildInstanceDescriptor: (opts) => ({
      ...report,
      name: opts?.name ?? opts?.storedName ?? 'Mac 4F2',
    }),
    buildInstanceReport: () => report,
    linkProofForKey: (key) => `proof-of-${key}`,
    requestDeviceCode: vi.fn<CloudFlowClient['requestDeviceCode']>(async () => ({
      device_code: 'device',
      user_code: 'ABCD1234',
      verification_uri: 'https://account.test/activate',
      expires_in: 60,
      interval: 1,
    })),
    pollForToken: async () => ({ status: 'approved', accessToken: TOKEN }),
    sendHeartbeat: async () => ({ ok: true, instanceId: 'computer-1', lastSeenAt: '' }),
    revokeInstanceKey: vi.fn<CloudFlowClient['revokeInstanceKey']>(async () => true),
  } satisfies CloudFlowClient;
}

/** Run one command in `home`, with `stdin` piped in, and keep what it printed. */
async function run(home: string, words: string[], stdin = '') {
  const out: string[] = [];
  const err: string[] = [];
  const log = vi.spyOn(console, 'log').mockImplementation((line) => void out.push(String(line)));
  const error = vi
    .spyOn(console, 'error')
    .mockImplementation((line) => void err.push(String(line)));
  const client = fakeClient();
  const code = await runSignInRoute(home, words, {
    credentials: () => createStdinPrompt(stdin),
    account: { client, openUrl: () => {} },
  });
  log.mockRestore();
  error.mockRestore();
  return { code, out, err, client };
}

/** The settings these commands change. */
function settings(home: string) {
  const store = initConfigManager(home) as unknown as ConfigStore;
  return [
    'auth.enabled',
    'cloud.instanceToken',
    'cloud.instanceName',
    'cloud.previousLinkProof',
  ].map((key) => store.getDot(key));
}

const SET_FIRST = {
  words: ['computer', 'password', 'set'],
  stdin: `${EMAIL}\nfirst-password-1\n`,
};
const SIGN_IN_FIRST = { words: ['sign-in', '--name', 'Studio Mac'], stdin: '' };

describe('an old name and its new name', () => {
  it.each([
    {
      old: ['auth', 'enable'],
      now: ['computer', 'password', 'set'],
      line: '`dorkos auth enable` is now `dorkos computer password set`.',
      // The email, then the password: the other way round is refused.
      stdin: SET_FIRST.stdin,
      code: 0,
      says: `Computer password set for ${EMAIL}.`,
    },
    {
      old: ['auth', 'reset-password'],
      now: ['computer', 'password', 'reset'],
      line: '`dorkos auth reset-password` is now `dorkos computer password reset`.',
      first: SET_FIRST,
      stdin: 'second-password-2\n',
      code: 0,
      says: `Computer password reset for ${EMAIL}.`,
    },
    {
      // Nobody set a password here, so both refuse the same way.
      old: ['auth', 'reset-password'],
      now: ['computer', 'password', 'reset'],
      line: '`dorkos auth reset-password` is now `dorkos computer password reset`.',
      stdin: 'second-password-2\n',
      code: 1,
      says: 'This computer has no owner yet.',
    },
    {
      old: ['cloud', 'login', '--name', 'Studio Mac'],
      now: ['sign-in', '--name', 'Studio Mac'],
      line: '`dorkos cloud login` is now `dorkos sign-in`.',
      code: 0,
      says: 'It calls this computer "Studio Mac".',
    },
    {
      old: ['cloud', 'logout'],
      now: ['sign-out'],
      line: '`dorkos cloud logout` is now `dorkos sign-out`.',
      first: SIGN_IN_FIRST,
      code: 0,
      says: 'Signed this computer out of your DorkOS account.',
    },
    {
      old: ['cloud', 'status'],
      now: ['sign-in', '--status'],
      line: '`dorkos cloud status` is now `dorkos sign-in --status`.',
      first: SIGN_IN_FIRST,
      code: 0,
      says: 'Computer: Studio Mac',
    },
    {
      old: ['auth'],
      now: ['computer', 'password'],
      line: '`dorkos auth` is now `dorkos computer password`.',
      code: 0,
      says: 'Usage: dorkos computer password',
    },
    {
      old: ['cloud', '--help'],
      now: ['sign-in', '--help'],
      line: '`dorkos cloud` is now `dorkos sign-in`.',
      code: 0,
      says: 'Usage: dorkos sign-in',
    },
  ])(
    '$old does what $now does, after one line on stderr (exit $code)',
    async ({ old, now, line, first, stdin, code, says }) => {
      const [oldHome, newHome] = [makeHome(), makeHome()];
      if (first) {
        for (const home of [oldHome, newHome]) {
          expect((await run(home, first.words, first.stdin)).code).toBe(0);
        }
      }
      const before = await run(oldHome, old, stdin);
      const after = await run(newHome, now, stdin);

      expect(after.code).toBe(code);
      expect([...after.out, ...after.err].join('\n')).toContain(says);
      expect(before.code).toBe(after.code);
      expect(before.out).toEqual(after.out);
      expect(before.err).toEqual([line, ...after.err]);
      expect(settings(oldHome)).toEqual(settings(newHome));
    },
    SLOW
  );

  it(
    'never prints a password typed on the line',
    async () => {
      const home = makeHome();
      const secret = 's3cret-value';
      const runs = [
        await run(home, ['auth', 'enable', '--email', EMAIL, '--password', secret]),
        await run(home, ['auth', 'reset-password', '--password', secret]),
        await run(home, ['auth', secret]),
        await run(home, ['computer', 'password', secret]),
      ];
      expect(runs.map((r) => r.code)).toEqual([0, 0, 1, 1]);
      expect(JSON.stringify(runs.map((r) => [r.out, r.err]))).not.toContain(secret);
    },
    SLOW
  );

  const TYPED = 'not-a-real-secret-123';
  it.each([
    { words: ['sign-in'], usage: 'Usage: dorkos sign-in' },
    { words: ['sign-out'], usage: 'Usage: dorkos sign-out' },
    { words: ['computer'], usage: 'Usage: dorkos computer password' },
    { words: ['computer', 'password'], usage: 'Usage: dorkos computer password' },
    { words: ['computer', 'password', 'set'], usage: 'Usage: dorkos computer password set' },
    { words: ['computer', 'password', 'reset'], usage: 'Usage: dorkos computer password reset' },
    { words: ['auth'], usage: 'Usage: dorkos computer password' },
    { words: ['auth', 'enable'], usage: 'Usage: dorkos computer password set' },
    { words: ['auth', 'reset-password'], usage: 'Usage: dorkos computer password reset' },
    { words: ['cloud'], usage: 'Usage: dorkos sign-in' },
    { words: ['cloud', 'login'], usage: 'Usage: dorkos sign-in' },
  ])(
    '$words refuses a wrong word or flag without repeating it',
    async ({ words, usage }) => {
      const home = makeHome();
      for (const wrong of [[TYPED], [`--${TYPED}`], ['--nope', TYPED], [`--nope=${TYPED}`]]) {
        const { code, out, err, client } = await run(home, [...words, ...wrong]);

        expect(code).toBe(1);
        expect(out).toEqual([]);
        expect(err.at(-2)).toMatch(/^Unknown (command|word or flag)\.$/);
        expect(err.at(-1)).toContain(usage);
        expect(err.join('\n')).not.toContain(TYPED);
        expect(client.requestDeviceCode).not.toHaveBeenCalled();
        expect(client.revokeInstanceKey).not.toHaveBeenCalled();
      }
    },
    SLOW
  );
});

describe('nothing starts by accident', () => {
  it.each([
    [['sign-in', '--help'], 0],
    [['sign-in', '--name', 'Studio Mac', '-h'], 0],
    [['sign-in', '--status'], 0],
    [['sign-in', 'status'], 1],
    [['sign-in', '--nope'], 1],
    [['cloud', 'login', '--help'], 0],
    [['cloud', 'login', 'status'], 1],
    [['cloud', 'nope'], 1],
    [['sign-out', '--help'], 0],
    [['sign-out', 'now'], 1],
    [['sign-out', '--nope'], 1],
    [['cloud', 'logout', '--help'], 0],
    [['computer'], 0],
    [['computer', 'password'], 0],
    [['computer', 'password', 'set', '--help'], 0],
    [['computer', 'password', 'reset', '--help'], 0],
    [['auth', 'enable', '--help'], 0],
    [['auth', 'reset-password', '--help'], 0],
  ])(
    '%j only answers, and exits %i',
    async (words, code) => {
      const home = makeHome();
      await run(home, SIGN_IN_FIRST.words);
      const signedIn = settings(home);
      expect(signedIn).toContain(TOKEN);

      const result = await run(home, words);

      expect(result.code).toBe(code);
      expect(result.client.requestDeviceCode).not.toHaveBeenCalled();
      expect(result.client.revokeInstanceKey).not.toHaveBeenCalled();
      expect(settings(home)).toEqual(signedIn);
    },
    SLOW
  );
});
