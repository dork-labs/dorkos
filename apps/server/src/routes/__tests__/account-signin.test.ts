/**
 * The person's Claude sign-in list on the capability mount (DOR-3245, DOR-4978): only the
 * person, in the app, may confirm a sign-in, keep a changed one, or change the Never use lists.
 * An agent, an API key and a teammate get 403, on the REST path and on `/invoke` alike. At this
 * computer with login off, the person confirms with their session once an owner exists: the app
 * is asked for the one password step-up first (DOR-3330). With no owner yet there is nobody to
 * sign in as, and the person confirms with no session.
 */
import { Hono } from 'hono';
import { noopLogger } from '@dorkos/shared/logger';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ApiEnv } from '../../http/api-chain.js';
import { AccountSigninPolicy } from '../../services/health/account-signin-policy.js';
import { personSessionRefusal } from '../../http/person-session-refusal.js';
import { PERSON_SESSION_REQUIRED_CODE } from '@dorkos/shared/person-session';
import { accountSigninPort } from '../account-signin.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import {
  setSigninPort,
  signinCapabilities,
} from '../../services/core/runtime-doors/signin-capabilities.js';

const registry = composeRegistry([{ name: 'runtimes', capabilities: signinCapabilities }], {
  logger: noopLogger,
});
const SIGNINS = '/api/runtimes/claude-code/signins';

/** Whether the install has an owner; the step-up is asked for only once one does. */
const install = vi.hoisted(() => ({ hasOwner: true }));

vi.mock('../../services/core/auth/index.js', async (original) => ({
  ...(await original<typeof import('../../services/core/auth/index.js')>()),
  readOwnerAccount: () => (install.hasOwner ? { id: 'owner' } : null),
}));
vi.mock('../../services/core/auth/install-owner.js', () => ({
  isInstallOwner: (user?: { userId: string }) => user?.userId === 'owner',
}));
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: () => ({ enabled: false }) },
}));
vi.mock('../../services/telemetry/index.js', () => ({ noteSigninRepaired: vi.fn() }));

const ACCOUNT = '11111111-1111-4111-8111-111111111111';
const ORG = '33333333-3333-4333-8333-333333333333';
const DENIED = '22222222-2222-4222-8222-222222222222';
const identity = { accountUuid: ACCOUNT, organizationUuid: ORG, maskedEmail: 'd…@example.com' };
let home: string;
let policy: AccountSigninPolicy;
const metadata = vi.fn<(root: string) => typeof identity>(() => identity);
/** Keeps a newly confirmed account out of automatic moves (DOR-3418). */
const keepOut = vi.fn();
const FIVE = { accountId: 'five', path: '/fake/five', name: 'Claude5' };
/** The account registry the port reads; one account unless a test lists more. */
let rows = [FIVE];

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dork-signin-route-'));
  policy = new AccountSigninPolicy(home);
  policy.seed([], new Date('2026-10-30T00:00:00Z'));
  vi.clearAllMocks();
  metadata.mockReturnValue(identity);
  keepOut.mockReset();
  install.hasOwner = true;
  rows = [FIVE];
  setSigninPort(
    accountSigninPort({ policy: () => policy, accounts: () => rows, metadata, keepOut })
  );
});
afterEach(() => {
  setSigninPort(undefined);
  fs.rmSync(home, { recursive: true, force: true });
});

type Actor = 'owner' | 'teammate' | 'agent' | 'key' | 'here' | 'here-signed-in';

/**
 * One request as `actor`: the owner's browser session, a teammate's, an
 * agent (its header on the owner's session), an API key, the person at this
 * computer with login off and no credential at all (`here`, from an app window),
 * or that person after their one step-up (`here-signed-in`, the session it left).
 * `invoke` sends the same call to the capability's `/invoke` door instead, with the
 * path's id in the body.
 */
async function call(
  actor: Actor,
  endpoint: string,
  body: object = {},
  method = 'POST',
  invoke?: { id: string; input: object }
) {
  const app = new Hono<ApiEnv>();
  app.use('*', async (c, next) => {
    if (actor !== 'here')
      c.set('user', {
        userId: actor === 'teammate' ? 'other' : 'owner',
        credential: actor === 'key' ? 'api-key' : 'cookie',
        ...(actor === 'key' && { credentialId: 'key-1' }),
      });
    c.set('body', invoke ? invoke.input : body);
    await next();
  });
  // The chain step that turns a person bar's refusal into the app's step-up ask.
  app.use('*', personSessionRefusal());
  app.route(
    '/',
    createCapabilityHttpRoutes({ registry: () => registry, capabilities: signinCapabilities })
  );
  app.route('/api/capabilities', createCapabilitiesInvokeRoutes(registry));
  const here = actor === 'here' || actor === 'here-signed-in';
  const headers: Record<string, string> =
    actor === 'agent'
      ? { 'x-dorkos-agent': 'agent' }
      : here
        ? { host: 'localhost', 'x-client-id': 'window-1' }
        : {};
  const url = invoke ? `/api/capabilities/${invoke.id}/invoke` : SIGNINS + endpoint;
  return app.request(
    url,
    { method: invoke ? 'POST' : method, headers },
    {
      incoming: {
        headers,
        socket: here
          ? { remoteAddress: '127.0.0.1' }
          : { remoteAddress: '192.0.2.1', encrypted: true },
      } as unknown as IncomingMessage,
      outgoing: {} as ServerResponse,
    }
  );
}

/** Every sign-in call, by its REST path and by its capability id with the same input. */
const DOORS: ReadonlyArray<[string, string, object, string, object]> = [
  ['GET', '', {}, 'runtimes.claude_signins', {}],
  [
    'POST',
    '/organizations',
    { orgId: DENIED, label: 'Excluded' },
    'runtimes.add_never_use_organization',
    { orgId: DENIED, label: 'Excluded' },
  ],
  [
    'DELETE',
    `/organizations/${DENIED}`,
    {},
    'runtimes.remove_never_use_organization',
    { id: DENIED },
  ],
  [
    'POST',
    '/folders',
    { accountId: 'five' },
    'runtimes.add_never_use_folder',
    { accountId: 'five' },
  ],
  ['DELETE', '/folders/five', {}, 'runtimes.remove_never_use_folder', { id: 'five' }],
  ['PUT', '/five/confirmation', {}, 'runtimes.confirm_signin', { id: 'five' }],
];

describe('the sign-in routes take the person bar', () => {
  it.each(['agent', 'key', 'teammate'] as const)(
    'refuses %s on every call, on the REST path and on /invoke, in the one sentence',
    async (actor) => {
      for (const [method, endpoint, body, id, input] of DOORS) {
        for (const invoke of [undefined, { id, input }]) {
          const res = await call(actor, endpoint, body, method, invoke);
          expect([id, invoke ? 'invoke' : 'rest', res.status]).toEqual([
            id,
            invoke ? 'invoke' : 'rest',
            403,
          ]);
          expect(res.headers.get('content-type')).toMatch(/^application\/problem\+json/);
          const answer = (await res.json()) as { code: string; detail: string };
          expect(answer.code).toBe(actor === 'teammate' ? 'owner_only' : 'person_only');
          expect(answer.detail).toBe('Only you can change Claude sign-ins, in the app.');
        }
      }
      expect(metadata).not.toHaveBeenCalled();
      expect(policy.snapshot()).toEqual({ deniedOrganizations: [], folders: [] });
      expect(policy.assess('/fake/five', identity).state).toBe('unconfirmed');
    }
  );

  it('answers the owner on every call with no caching, and says when checks are not ready', async () => {
    const res = await call('owner', '', {}, 'GET');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    setSigninPort(accountSigninPort({ policy: () => undefined }));
    for (const [method, endpoint, body] of DOORS) {
      const refused = await call('owner', endpoint, body, method);
      expect([endpoint, refused.status]).toEqual([endpoint, 503]);
      expect(((await refused.json()) as { detail: string }).detail).toBe(
        'Sign-in checks are not ready. Try again.'
      );
    }
  });

  it('refuses a malformed request with its own sentence, and the issues where it sent them', async () => {
    const badOrg = await call('owner', '/organizations', { orgId: 'nope', label: '' });
    expect(badOrg.status).toBe(400);
    const orgAnswer = (await badOrg.json()) as { detail: string; issues?: unknown };
    expect(orgAnswer.detail).toBe('Enter an organization ID and a label.');
    expect(orgAnswer.issues).toBeDefined();
    const badId = await call('owner', '/organizations/not-a-uuid', {}, 'DELETE');
    expect(badId.status).toBe(400);
    const idAnswer = (await badId.json()) as { detail: string; issues?: unknown };
    expect(idAnswer).toMatchObject({ detail: 'Choose an organization from this list.' });
    expect(idAnswer.issues).toBeUndefined();
    const extra = await call('owner', '/five/confirmation', { surprise: true }, 'PUT');
    expect(extra.status).toBe(400);
    expect(((await extra.json()) as { detail: string }).detail).toBe(
      'Choose a sign-in from this list.'
    );
  });

  it('the owner confirms a new sign-in with no password, and it starts kept out of automatic moves', async () => {
    expect((await call('owner', '/five/confirmation', {}, 'PUT')).status).toBe(200);
    expect(policy.assess('/fake/five', identity).state).toBe('confirmed');
    expect(keepOut).toHaveBeenCalledExactlyOnceWith('five');
  });

  it('the owner keeps a changed sign-in, which keeps the rule its folder had', async () => {
    await call('owner', '/five/confirmation', {}, 'PUT');
    const changed = { ...identity, accountUuid: DENIED };
    metadata.mockReturnValue(changed);
    expect(policy.assess('/fake/five', changed).state).toBe('changed');
    expect((await call('owner', '/five/confirmation', {}, 'PUT')).status).toBe(200);
    expect(policy.assess('/fake/five', changed).state).toBe('confirmed');
    // Only the first confirmation, of the new folder, kept it out.
    expect(keepOut).toHaveBeenCalledOnce();
  });

  it('confirms nothing when a new account cannot be kept out of automatic moves', async () => {
    keepOut.mockImplementation(() => {
      throw new Error('disk full');
    });
    expect((await call('owner', '/five/confirmation', {}, 'PUT')).status).toBe(500);
    expect(policy.assess('/fake/five', identity).state).toBe('unconfirmed');
  });

  it('the person at this computer with login off confirms after their one step-up', async () => {
    const res = await call('here-signed-in', '/five/confirmation', {}, 'PUT');
    expect(res.status).toBe(200);
    expect(policy.assess('/fake/five', identity).state).toBe('confirmed');
  });

  it('asks the app at this computer for the step-up first, and changes nothing', async () => {
    const res = await call('here', '/five/confirmation', {}, 'PUT');
    expect(res.status).toBe(401);
    expect(((await res.json()) as { code: string }).code).toBe(PERSON_SESSION_REQUIRED_CODE);
    expect(policy.assess('/fake/five', identity).state).toBe('unconfirmed');
  });

  it('with no owner yet, the person at this computer confirms with no session', async () => {
    install.hasOwner = false;
    const res = await call('here', '/five/confirmation', {}, 'PUT');
    expect(res.status).toBe(200);
    expect(policy.assess('/fake/five', identity).state).toBe('confirmed');
  });

  it('refuses a denied organization even for the owner, and shows no identity', async () => {
    policy.addOrganization(DENIED, 'Ruled out');
    metadata.mockReturnValue({ ...identity, organizationUuid: DENIED });
    expect((await call('owner', '/five/confirmation', {}, 'PUT')).status).toBe(409);
    expect(keepOut).not.toHaveBeenCalled();
    const res = await call('owner', '', {}, 'GET');
    expect((await res.json()).accounts[0].identity).toEqual({ state: 'blocked' });
  });

  it('uses its own registry and never reads a never-use folder', async () => {
    expect(
      (await call('owner', '/folders', { accountId: 'five', path: '/etc/passwd' })).status
    ).toBe(400);
    expect((await call('owner', '/folders', { accountId: 'unknown' })).status).toBe(404);
    expect((await call('owner', '/folders', { accountId: 'five' })).status).toBe(200);
    expect((await call('owner', '/five/confirmation', {}, 'PUT')).status).toBe(409);
    await call('owner', '', {}, 'GET');
    expect(metadata).not.toHaveBeenCalled();
  });
});

describe('two folders on one Claude login (DOR-3115)', () => {
  it('share one opaque login key that names neither the account nor the organization', async () => {
    const OTHER = '44444444-4444-4444-8444-444444444444';
    rows = [
      FIVE,
      { accountId: 'six', path: '/fake/six', name: 'Claude6' },
      { accountId: 'seven', path: '/fake/seven', name: 'Claude7' },
    ];
    metadata.mockImplementation((root: string) =>
      root === '/fake/seven' ? { ...identity, accountUuid: OTHER } : identity
    );
    const body = await (await call('owner', '', {}, 'GET')).json();
    const [five, six, seven] = body.accounts.map((row: { login?: string }) => row.login);
    expect(five).toMatch(/^[0-9a-f]{16}$/);
    expect(six).toBe(five);
    expect(seven).not.toBe(five);
    expect(JSON.stringify(body)).not.toContain(ACCOUNT);
    expect(JSON.stringify(body)).not.toContain(ORG);
  });

  it('gives no key to a folder whose sign-in is not read', async () => {
    policy.addFolder({ accountId: 'five', path: '/fake/five', label: 'Claude5' });
    const body = await (await call('owner', '', {}, 'GET')).json();
    expect(body.accounts[0]).not.toHaveProperty('login');
  });
});
