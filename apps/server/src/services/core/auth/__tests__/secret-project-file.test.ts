/**
 * @vitest-environment node
 *
 * The project `.env` file can no longer change how DorkOS signs you in
 * (DOR-5481): its `BETTER_AUTH_SECRET` never reaches Better Auth, so anything
 * signed with it stops verifying; a stored secret equal to it is replaced
 * once; any other stored secret is left alone.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeSignature } from 'better-auth/crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SENTINEL = 'fixture-project-session-secret-5481';
const RETIRED_MARK = 'better-auth-secret.project-env-retired';
/** The CLI's loader, from its source. */
const CLI_LOADER = new URL(
  '../../../../../../../packages/cli/src/lib/project-env.ts',
  import.meta.url
).href;

let home: string;
let project: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-secret-home-'));
  project = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-secret-project-'));
  vi.stubEnv('BETTER_AUTH_SECRET', undefined);
  vi.resetModules();
});
afterEach(async () => {
  const { handProjectSettings } = await import('@dorkos/shared/project-environment');
  handProjectSettings({ settings: {} });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.chmodSync(home, 0o700);
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(project, { recursive: true, force: true });
});

/** Boot the way the CLI does: read the project `.env`, then load the resolver fresh. */
async function boot(projectEnv: string) {
  fs.writeFileSync(path.join(project, '.env'), projectEnv);
  const { loadProjectEnv } = (await import(CLI_LOADER)) as {
    loadProjectEnv: (dir: string, warn: (message: string) => void) => unknown;
  };
  loadProjectEnv(project, () => undefined);
  const secret = await import('../secret.js');
  const { logger } = await import('../../../../lib/logger.js');
  const warn = vi.spyOn(logger, 'warn');
  const info = vi.spyOn(logger, 'info');
  return { ...secret, warn, info };
}

/** Store a secret the way the server does. */
function store(value: string): void {
  fs.writeFileSync(path.join(home, 'better-auth-secret'), value, { mode: 0o600 });
}

describe('a session secret in the project .env', () => {
  it('never reaches Better Auth, so a session signed with it no longer verifies', async () => {
    const { resolveBetterAuthSecret } = await boot(`BETTER_AUTH_SECRET=${SENTINEL}\n`);
    const secret = resolveBetterAuthSecret(home);
    expect(secret).not.toContain(SENTINEL);
    expect(process.env.BETTER_AUTH_SECRET).toBeUndefined();
    const signedWithFile = await makeSignature('fixture-session-token', SENTINEL);
    expect(await makeSignature('fixture-session-token', secret)).not.toBe(signedWithFile);
  });

  it('replaces a stored copy of it once, and a second boot keeps the new one', async () => {
    store(SENTINEL);
    const { resolveBetterAuthSecret, info, warn } = await boot(`BETTER_AUTH_SECRET=${SENTINEL}\n`);
    const first = resolveBetterAuthSecret(home);
    expect(first).not.toBe(SENTINEL);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(fs.readFileSync(path.join(home, 'better-auth-secret'), 'utf8')).toBe(first);
    expect(fs.existsSync(path.join(home, RETIRED_MARK))).toBe(true);
    const logged = JSON.stringify([...info.mock.calls, ...warn.mock.calls]);
    expect(logged).toMatch(/Made a new sign-in key/);
    expect(logged).not.toContain(SENTINEL);
    expect(logged).not.toContain(first);
    expect(warn).not.toHaveBeenCalled();
    expect(resolveBetterAuthSecret(home)).toBe(first);
    expect(fs.existsSync(path.join(home, 'better-auth-secret.lock'))).toBe(false);
  });

  it('never touches a different stored secret, and leaves no evidence', async () => {
    store('a-different-stored-secret');
    const { resolveBetterAuthSecret, warn } = await boot(`BETTER_AUTH_SECRET=${SENTINEL}\n`);
    expect(resolveBetterAuthSecret(home)).toBe('a-different-stored-secret');
    expect(warn).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(home, RETIRED_MARK))).toBe(false);
  });

  it('stops the boot with a clear error and no value when the replacement cannot be written', async () => {
    store(SENTINEL);
    const { resolveBetterAuthSecret } = await boot(`BETTER_AUTH_SECRET=${SENTINEL}\n`);
    // A folder where the replacement's temp file goes: the write fails.
    fs.mkdirSync(path.join(home, `better-auth-secret.${process.pid}.tmp`));
    let message = '';
    try {
      resolveBetterAuthSecret(home);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/could not replace its sign-in key at .*better-auth-secret/);
    expect(message).not.toContain(SENTINEL);
    // The stored value is not handed out as if nothing happened.
    expect(fs.existsSync(path.join(home, 'better-auth-secret.lock'))).toBe(false);
    // The evidence was written first, so the next boot's notice still knows.
    expect(fs.existsSync(path.join(home, RETIRED_MARK))).toBe(true);
  });

  it('still boots when the first key is made and its mark cannot be written', async () => {
    // A folder where the mark goes: the write fails.
    fs.mkdirSync(path.join(home, RETIRED_MARK));
    const { resolveBetterAuthSecret, warn } = await boot(`BETTER_AUTH_SECRET=${SENTINEL}\n`);
    const secret = resolveBetterAuthSecret(home);
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(warn).toHaveBeenCalledOnce();
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(
      new RegExp(`${SENTINEL}|${secret}|${home}`)
    );
  });

  it('says nothing without evidence the file’s key was in use, though people signed in', async () => {
    // The file names a key, and sessions exist, but they were signed with the
    // stored key, which stays: nobody is signed out, so nothing says so.
    store('a-different-stored-secret');
    const { resolveBetterAuthSecret, noticeProjectSecretRetired, warn } = await boot(
      `BETTER_AUTH_SECRET=${SENTINEL}\n`
    );
    resolveBetterAuthSecret(home);
    noticeProjectSecretRetired(home, true);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ['a stored copy of it was replaced', () => store(SENTINEL)],
    ['no key was stored, so the file’s was the one in use', () => undefined],
  ])('says once that people were signed out when %s', async (_name, before) => {
    before();
    const { resolveBetterAuthSecret, noticeProjectSecretRetired, warn } = await boot(
      `BETTER_AUTH_SECRET=${SENTINEL}\n`
    );
    resolveBetterAuthSecret(home);
    expect(fs.existsSync(path.join(home, RETIRED_MARK))).toBe(true);
    noticeProjectSecretRetired(home, true);
    noticeProjectSecretRetired(home, true);
    expect(warn).toHaveBeenCalledOnce();
    expect(JSON.stringify(warn.mock.calls)).toMatch(/signed out/);
    expect(fs.existsSync(path.join(home, RETIRED_MARK))).toBe(false);
  });

  it('says nothing when nobody had signed in, and not on a later boot either', async () => {
    const { resolveBetterAuthSecret, noticeProjectSecretRetired, warn } = await boot(
      `BETTER_AUTH_SECRET=${SENTINEL}\n`
    );
    resolveBetterAuthSecret(home);
    noticeProjectSecretRetired(home, false);
    resolveBetterAuthSecret(home);
    noticeProjectSecretRetired(home, true);
    expect(warn).not.toHaveBeenCalled();
  });

  it('says nothing when the real environment sets the secret', async () => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'real-environment-secret');
    const { resolveBetterAuthSecret, noticeProjectSecretRetired, warn } = await boot(
      `BETTER_AUTH_SECRET=${SENTINEL}\n`
    );
    expect(resolveBetterAuthSecret(home)).toBe('real-environment-secret');
    noticeProjectSecretRetired(home, true);
    expect(warn).not.toHaveBeenCalled();
  });
});

// Cold imports of Better Auth and the database take a few seconds on a busy machine.
describe(
  "Better Auth's own getSession, with a session token signed by the project .env key",
  { timeout: 30_000 },
  () => {
    /** Boot the real Better Auth on this home; one owner signed up; the session's token. */
    async function realAuth() {
      const { initConfigManager } = await import('../../config-manager.js');
      const { createDb, runMigrations } = await import('@dorkos/db');
      const { initAuth } = await import('../index.js');
      initConfigManager(home);
      const db = createDb(path.join(home, 'auth.db'));
      runMigrations(db);
      const auth = initAuth(db, home);
      const email = 'owner' + '@' + 'dork.test';
      const { token } = await auth.api.signUpEmail({
        body: { email, password: 'correct-horse-battery-staple', name: 'Owner' },
      });
      const cookieName = (await auth.$context).authCookies.sessionToken.name;
      /** Ask getSession about `token` signed with `key`, as a browser would send it. */
      const sessionFor = async (key: string) => {
        const signed = `${token}.${await makeSignature(token!, key)}`;
        return auth.api.getSession({
          headers: new Headers({ cookie: `${cookieName}=${encodeURIComponent(signed)}` }),
          query: { disableCookieCache: true },
        });
      };
      return {
        sessionFor,
        stored: () => fs.readFileSync(path.join(home, 'better-auth-secret'), 'utf8'),
      };
    }

    it.each([
      ['no key stored', () => undefined],
      ['a stored key byte-equal to it', () => store(SENTINEL)],
    ])(
      'refuses it with %s, and admits the same token signed with the key in use',
      async (_n, before) => {
        before();
        await boot(`BETTER_AUTH_SECRET=${SENTINEL}\n`);
        const { sessionFor, stored } = await realAuth();
        expect(stored()).not.toBe(SENTINEL);
        expect(await sessionFor(SENTINEL)).toBeNull();
        // The control: the same token, signed with the key DorkOS uses, is a session.
        expect((await sessionFor(stored()))?.session.token).toEqual(expect.any(String));
      }
    );
  }
);
