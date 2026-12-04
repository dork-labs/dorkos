/**
 * @vitest-environment node
 *
 * A container's first sign-up uses the setup code (ADR 261015-125850 rule 11),
 * through real Better Auth and the real chain, with the container flag set the
 * way the image sets it. A browser at the published port arrives from Docker's
 * bridge gateway with an IP `Host`; the `dorkos` command inside the container
 * arrives on loopback.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RequestListener } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { loadCeilingMs } from '@dorkos/shared/test-budget';
import { apikey, createDb, runMigrations, user, type Db } from '@dorkos/db';

// `env.js` reads the flag once, when it loads, so it is set before anything imports it.
vi.stubEnv('DORKOS_ALLOW_INSECURE_BIND', 'true');

const { getAuth, hasAnyUser, initAuth } = await import('../index.js');
const { initConfigManager } = await import('../../config-manager.js');
const { createApiApp } = await import('../../../../http/api-chain.js');
const { mountBetterAuth } = await import('../../../../http/better-auth.js');
const { frontDoorListener } = await import('../../../../http/front-door.js');
const { MainRequestAdmission } = await import('../../lifecycle/main-request-admission.js');
const { publishSetupCodeAtBoot, resetSetupCodeForTests } = await import('../setup-code.js');
const { isContainerPortClass } = await import('../gate-policy.js');
const { classifyRequest } = await import('../../../../lib/request-classifier.js');
await import('../../../../startup/__tests__/wire-person-gate.js');

const target = swappableServer();
const PORT_HOST = '192.168.1.5:4242';
const BRIDGE_PEER = '172.17.0.1';
/** Test-only: the request is a browser at the published port. */
const PORT_HEADER = 'x-test-container-port';
const MULTI_HASH_TIMEOUT_MS = Math.min(60_000, loadCeilingMs(5_000));

/** The real chain; a request marked as the port appears to come from the bridge gateway. */
function buildApp(): RequestListener {
  const app = createApiApp({
    admission: new MainRequestAdmission(),
    beforeBodyParsing: (early) => mountBetterAuth(early, { auth: getAuth()!, maxAttempts: 1000 }),
  });
  app.post('/api/sessions', (c) => c.json({ ok: true }));
  const chain = frontDoorListener(app);
  return (req, res) => {
    const peer = req.headers[PORT_HEADER] ? BRIDGE_PEER : '127.0.0.1';
    Object.defineProperty(req.socket, 'remoteAddress', { value: peer, configurable: true });
    chain(req, res);
  };
}

/** A request from a browser at the container's published port. */
function fromPort(method: 'get' | 'post', url: string) {
  return request(target.server)
    [method](url)
    .set(PORT_HEADER, '1')
    .set('Host', PORT_HOST)
    .set('Origin', `http://${PORT_HOST}`);
}

/** A request from the `dorkos` command inside the container. */
function fromInside(method: 'get' | 'post', url: string) {
  return request(target.server)[method](url).set('Host', 'localhost:4242');
}

const signUpBody = {
  email: 'owner' + '@' + 'dork.test',
  password: 'correct-horse-battery-staple',
  name: 'Owner',
};

describe('a container’s first sign-up', () => {
  let tmpDir: string;
  let db: Db;
  let printed: string[];

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-container-'));
    vi.stubEnv('DORK_HOME', tmpDir);
    initConfigManager(tmpDir);
  });

  beforeEach(() => {
    // A data folder an earlier build left running with no owner: a migrated
    // database, no account, no setup code yet.
    db = createDb(path.join(tmpDir, `auth-${Math.random().toString(36).slice(2)}.db`));
    runMigrations(db);
    initAuth(db, tmpDir);
    target.mount(buildApp());
    resetSetupCodeForTests();
    fs.rmSync(path.join(tmpDir, 'setup-code'), { force: true });
    printed = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      printed.push(String(chunk));
      return true;
    });
  });

  afterAll(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('sees the port as a container port, so every case below is about one', () => {
    const facts = {
      headers: { host: PORT_HOST },
      peerAddress: BRIDGE_PEER,
      ingress: 'direct' as const,
    };
    expect(isContainerPortClass(classifyRequest(facts, 'computer'))).toBe(true);
  });

  /** Boot this build over the data folder, as startup does. */
  function boot(): string | undefined {
    publishSetupCodeAtBoot({ insecureBind: true, hasOwner: hasAnyUser() });
    const file = path.join(tmpDir, 'setup-code');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : undefined;
  }

  it(
    'prints a setup code at boot, and the port gets in only with it',
    async () => {
      const code = boot();
      expect(code).toMatch(/^\w{5}-\w{5}$/);
      expect(printed.join('')).toContain(code);
      expect(fs.statSync(path.join(tmpDir, 'setup-code')).mode & 0o777).toBe(0o600);

      expect((await fromPort('post', '/api/sessions')).status).toBe(401);
      // No API key before an owner exists: there is nobody to make it for.
      const keyBefore = await fromPort('post', '/api/auth/api-key/create').send({ name: 'Early' });
      expect(keyBefore.status).toBe(401);
      expect(db.select().from(apikey).all()).toHaveLength(0);

      const noCode = await fromPort('post', '/api/auth/sign-up/email').send(signUpBody);
      expect(noCode.status).toBe(403);
      expect(noCode.body.code).toBe('SETUP_CODE_REQUIRED');
      expect(db.select().from(user).all()).toHaveLength(0);

      const withCode = await fromPort('post', '/api/auth/sign-up/email')
        .set('X-DorkOS-Setup-Code', code!)
        .send(signUpBody);
      expect(withCode.status).toBe(200);
      expect(db.select().from(user).get()?.role).toBe('owner');
    },
    MULTI_HASH_TIMEOUT_MS
  );

  it('counts the dorkos command inside the container as this computer', async () => {
    boot();
    expect((await fromInside('post', '/api/sessions')).status).toBe(200);
    const key = await fromInside('post', '/api/auth/api-key/create').send({ name: 'Early' });
    expect(key.status).toBe(401);
    expect(db.select().from(apikey).all()).toHaveLength(0);
  });

  it(
    'leaves an owned container as it was: no code at boot, sign-up closed, the port needs a sign-in',
    async () => {
      expect((await fromInside('post', '/api/auth/sign-up/email').send(signUpBody)).status).toBe(
        200
      );
      printed = [];
      expect(boot()).toBeUndefined();
      expect(printed).toEqual([]);
      expect((await fromPort('post', '/api/sessions')).status).toBe(401);
      const second = await fromPort('post', '/api/auth/sign-up/email').send({
        ...signUpBody,
        email: 'second' + '@' + 'dork.test',
      });
      expect(second.body.code).toBe('REGISTRATION_CLOSED');
    },
    MULTI_HASH_TIMEOUT_MS
  );
});
