/**
 * The owner's door onto pull requests' states (DOR-5458), over its REST path and `/invoke`: only
 * the owner of this install reaches the read, whatever level an agent or a key has.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { noopLogger } from '@dorkos/shared/logger';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import { apikey, createDb, programCallers, runMigrations } from '@dorkos/db';
import { defaultKeyHasher } from '@better-auth/api-key';

import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { getStaticLocalOrigins } from '../../lib/trusted-origins.js';
import type { AccountDecisionPolicy } from '../../lib/http/account-decision-bar.js';
import { initAuth } from '../../services/core/auth/index.js';
import type { RequestUser } from '../../services/core/auth/session-gate.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { connectionPullRequestDomain } from '../../services/connectors/pull-request-states/pull-request-state-capability.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';

const OWNER = { kind: 'local_install', installationId: 'northwind-install' } as const;
const REFS = 'example-org/northwind#1,example-org/northwind#2';
const STATES = [{ ref: 'example-org/northwind#1', state: 'merged' }];
const FOREIGN = getStaticLocalOrigins().find((origin) => origin.startsWith('http://127.0.0.1'))!;
const LEVELS = Object.entries(PROGRAM_LEVELS);

const target = swappableServer();
const read = vi.fn(async () => STATES);
let home: string;
let user: RequestUser | undefined;

beforeAll(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-pr-state-door-'));
  initConfigManager(home);
  const db = createDb(path.join(home, 'auth.db'));
  runMigrations(db);
  const auth = initAuth(db, home);
  const signUp = await auth.api.signUpEmail({
    body: { email: 'owner' + '@' + 'northwind.test', password: 'a-long-password-1', name: 'Owner' },
    asResponse: true,
  });
  const { id: referenceId } = ((await signUp.json()) as { user: { id: string } }).user;
  const at = new Date();
  for (const [name, level] of LEVELS) {
    const key = await defaultKeyHasher(`key ${name}`.replaceAll(' ', '-'));
    db.insert(apikey)
      .values({ id: name, referenceId, name, key, enabled: true, createdAt: at, updatedAt: at })
      .run();
    db.insert(programCallers)
      .values({ keyId: name, levelJson: JSON.stringify(level), updatedAt: at.toISOString() })
      .run();
  }
});
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));
beforeEach(() => {
  vi.clearAllMocks();
  user = undefined;
});

/** Ask over the REST path, then `/invoke`. */
async function ask(
  policy: Partial<AccountDecisionPolicy> = {},
  headers: Record<string, string> = {},
  refs = REFS
) {
  const deps = { connectionOwnerDeps: { pullRequestStates: { read } } as never };
  const registry = composeRegistry([connectionPullRequestDomain], {
    logger: noopLogger,
    ...deps,
  });
  const ports = {
    accountDecision: { resolveOwner: () => OWNER, loginEnabled: () => false, ...policy },
    prechecks: { 'connector-store': () => null },
  } as unknown as Parameters<typeof createCapabilitiesInvokeRoutes>[1];
  const server = target.mount(
    honoGroupListener(
      [
        {
          path: '/',
          routes: createCapabilityHttpRoutes({
            registry: () => registry,
            capabilities: connectionPullRequestDomain.capabilities,
            ports,
          }),
        },
        { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry, ports) },
      ],
      {
        before: async (c, next) => {
          if (user) c.set('user', user);
          await next();
        },
      }
    )
  );
  return [
    await request(server)
      .get('/api/connectors/pull-request-states')
      .query({ refs, chatId: 'chat-a' })
      .set(headers),
    await request(server)
      .post('/api/capabilities/connectors.pull_request_states/invoke')
      .set(headers)
      .send({ refs, chatId: 'chat-a' }),
  ];
}

describe('the pull request states door', () => {
  it.each<[string, Partial<AccountDecisionPolicy>, Record<string, string>, string]>([
    ['an agent', {}, { 'X-DorkOS-Agent': 'agent-a' }, 'person_only'],
    ['an approval token', {}, { 'X-DorkOS-Approval': 'token-a' }, 'person_only'],
    ...LEVELS.map(
      ([name]) =>
        [
          `an API key at ${name}`,
          {},
          { Authorization: `Bearer key-${name.replaceAll(' ', '-')}` },
          'person_only',
        ] as [string, Partial<AccountDecisionPolicy>, Record<string, string>, string]
    ),
    ['another site', { trustedOrigins: () => [] }, { Origin: FOREIGN }, 'origin_not_allowed'],
    ['nobody signed in, with login on', { loginEnabled: () => true }, {}, 'person_only'],
  ])('refuses %s on both paths', async (_who, policy, headers, code) => {
    for (const res of await ask(policy, headers)) {
      expect([res.status, res.body.code]).toEqual([403, code]);
    }
    expect(read).not.toHaveBeenCalled();
  });

  it('refuses a signed-in member who isn’t the owner', async () => {
    user = { userId: 'member', credential: 'cookie' } as RequestUser;
    const policy = {
      loginEnabled: () => true,
      isAccountOwner: (who: RequestUser | undefined) => who?.userId === 'owner',
    };
    for (const res of await ask(policy)) {
      expect([res.status, res.body.code]).toEqual([403, 'owner_only']);
    }
    expect(read).not.toHaveBeenCalled();
  });

  it('answers the owner: signed in on both paths, and with login off at the app’s own path', async () => {
    const [local] = await ask();
    expect([local!.status, local!.body]).toEqual([200, { states: STATES }]);
    user = { userId: 'owner', credential: 'cookie' } as RequestUser;
    for (const res of await ask({ loginEnabled: () => true, isAccountOwner: () => true })) {
      expect(res.status).toBe(200);
    }
    expect(read).toHaveBeenCalledTimes(3);
    expect(read).toHaveBeenLastCalledWith(OWNER, REFS.split(','), {
      agentId: undefined,
      chatId: 'chat-a',
    });
  });

  it('refuses more than fifty at once', async () => {
    user = { userId: 'owner', credential: 'cookie' } as RequestUser;
    const refs = Array.from({ length: 51 }, (_, i) => `example-org/northwind#${i + 1}`).join(',');
    const policy = { loginEnabled: () => true, isAccountOwner: () => true };
    for (const res of await ask(policy, {}, refs)) expect(res.status).toBe(400);
    expect(read).not.toHaveBeenCalled();
  });
});
