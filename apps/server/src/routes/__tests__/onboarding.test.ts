/**
 * The first run's pick on both of its doors, its path and `/invoke`: who it refuses, what it
 * answers, and that a key a person typed turns up nowhere but the key store.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UserConfigSchema, type UserConfig } from '@dorkos/shared/config-schema';
import { noopLogger } from '@dorkos/shared/logger';
import request from '@dorkos/test-utils/supertest';
import { listeningServer } from '@dorkos/test-utils/listening-server';
import type { RequestUser } from '../../services/core/auth/session-gate.js';

// The session gate lets every request through: these cases are about the
// routes' own bars, and each one sets the user the gate would have proved
// (`before` below).
vi.mock('../../services/core/auth/session-gate.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/core/auth/session-gate.js')>()),
  decideSessionGate: vi.fn(async () => ({ allowed: true })),
}));
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: vi.fn(), set: vi.fn() },
}));
// A first run at this computer, before anyone has created the owner account.
// With an owner, a change here needs the owner's browser session (DOR-3330).
vi.mock('../../services/core/auth/index.js', async (original) => ({
  ...(await original<typeof import('../../services/core/auth/index.js')>()),
  readOwnerAccount: () => null,
}));
vi.mock('../../services/core/operator/config-write.js', async (original) => ({
  ...(await original<typeof import('../../services/core/operator/config-write.js')>()),
  logConfigWrite: vi.fn(),
}));

import { configManager } from '../../services/core/config-manager.js';
import type { FirstRunDeps } from '../../services/core/onboarding/first-run.js';
import type { WelcomeDeps } from '../../services/core/onboarding/welcome.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { onboardingDomain } from '../../services/core/onboarding/welcome-capability.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { installOnboarding } from '../onboarding.js';
import { watchForSecrets, type SecretWatch } from './secret-watch.js';

let config: UserConfig;
const setDorkBotRuntime = vi.fn(async () => {});
const storeCredential = vi.fn();
const fetchList = vi.fn();

const firstRunDeps = (): FirstRunDeps => ({
  config: {
    get: (key) => config[key],
    set: (key, value) => {
      config = { ...config, [key]: value };
    },
  },
  setDorkBotRuntime,
  storeCredential,
  fetch: fetchList,
  linked: () => false,
  isRuntime: () => true,
});

const welcomeDeps = (): WelcomeDeps => ({
  config: firstRunDeps().config,
  rooms: {
    findWellKnownRoom: () => null,
    listAgentMembers: () => [],
    postAgentGreeting: vi.fn(),
    hasEntry: () => false,
  },
  dorkbotPath: '/dork/agents/dorkbot',
  personName: () => null,
});

installOnboarding({ firstRun: firstRunDeps, welcome: welcomeDeps });

let watch: SecretWatch | undefined;
const registry = composeRegistry(
  [onboardingDomain],
  {
    logger: noopLogger,
  },
  (invocation) => watch?.observer(invocation)
);
const server = listeningServer(
  honoGroupListener(
    [
      {
        path: '/',
        routes: createCapabilityHttpRoutes({
          registry: () => registry,
          capabilities: onboardingDomain.capabilities,
        }),
      },
      { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
    ],
    {
      before: async (c, next) => {
        const kind = c.req.header('x-fixture-user');
        if (kind) {
          c.set('user', {
            userId: kind === 'member-cookie' ? 'member' : 'owner',
            credential: kind === 'owner-api-key' ? 'api-key' : 'cookie',
            ...(kind === 'owner-api-key' && { credentialId: 'key-1' }),
          } satisfies RequestUser);
        }
        await next();
      },
    }
  )
);

beforeEach(() => {
  vi.clearAllMocks();
  config = UserConfigSchema.parse({ version: 1 });
  vi.mocked(configManager.get).mockImplementation((key) => config[key] as never);
});

/** What both owner refusals say, as the hand route always said them. */
const SETUP = 'Only the owner can set up DorkOS.';

describe('POST /api/onboarding/first-run', () => {
  for (const header of ['X-DorkOS-Agent', 'X-DorkOS-Approval']) {
    it(`refuses ${header} before any write, even on loopback with login off`, async () => {
      const res = await request(server)
        .post('/api/onboarding/first-run')
        .set(header, 'present')
        .send({ path: 'dorkos' });
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ code: 'person_only', detail: SETUP });
      expect(config.runtimes.default).toBe('claude-code');
      expect(setDorkBotRuntime).not.toHaveBeenCalled();
    });
  }

  // With login on and no owner account yet, a key is not a person and a cookie owns nothing.
  for (const [user, code] of [
    ['owner-api-key', 'person_only'],
    ['member-cookie', 'owner_only'],
  ] as const) {
    it(`refuses ${user} under login before any write`, async () => {
      config.auth.enabled = true;
      const res = await request(server)
        .post('/api/onboarding/first-run')
        .set('X-Fixture-User', user)
        .send({ path: 'dorkos' });
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ code, detail: SETUP });
      expect(config.onboarding.firstRunPath).toBeNull();
    });
  }

  it('lets a program key on this computer through with login off, as before (DOR-505)', async () => {
    const res = await request(server)
      .post('/api/onboarding/first-run')
      .set('Authorization', 'Bearer made-up-program-key')
      .send({ path: 'dorkos' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ path: 'dorkos', runtime: 'doe' });
  });

  it('applies the pick for the local operator and answers what it set up', async () => {
    const res = await request(server).post('/api/onboarding/first-run').send({ path: 'dorkos' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ path: 'dorkos', runtime: 'doe' });
    expect(setDorkBotRuntime).toHaveBeenCalledWith('doe');
  });

  it('refuses a body that names no known path', async () => {
    const res = await request(server)
      .post('/api/onboarding/first-run')
      .send({ path: 'own', choice: { kind: 'openai' } });
    expect(res.status).toBe(400);
    expect(storeCredential).not.toHaveBeenCalled();
  });

  it('answers 409 with its code once the first run is finished', async () => {
    config.onboarding.completedAt = '2026-10-01T00:00:00.000Z';
    const res = await request(server).post('/api/onboarding/first-run').send({ path: 'none' });
    expect(res.status).toBe(409);
    expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(res.body).toMatchObject({
      code: 'already_resolved',
      detail: 'Setup is already finished.',
    });
  });
});

/** The two doors, each with the pick as that door takes it. */
const DOORS = [
  ['its path', '/api/onboarding/first-run', (pick: unknown) => pick],
  ['/invoke', '/api/capabilities/onboarding.apply_first_run/invoke', (pick: unknown) => ({ pick })],
] as const;

describe.each(DOORS)('the pick through %s', (_door, url, bodyOf) => {
  const send = (pick: unknown) =>
    request(server)
      .post(url)
      .send(bodyOf(pick) as object);

  it('is applied for the owner', async () => {
    const res = await send({ path: 'dorkos' });
    expect([res.status, res.body]).toEqual([200, { path: 'dorkos', runtime: 'doe' }]);
  });

  it('is refused to an agent, whatever it sends', async () => {
    const res = await send({ path: 'nowhere' }).set('X-DorkOS-Agent', 'made-up-token');
    expect([res.status, res.body.code, res.body.detail]).toEqual([403, 'person_only', SETUP]);
  });

  it.each([{ path: 'nowhere' }, { path: 'none', extra: true }, [1], 'none', undefined])(
    'answers one fixed sentence to a pick it does not know: %j',
    async (pick) => {
      const res = await send(pick);
      expect([res.status, res.body.code, res.body.detail]).toEqual([
        400,
        'invalid_request',
        'Choose how your agents run.',
      ]);
    }
  );

  it('says a model on this computer did not answer', async () => {
    fetchList.mockRejectedValue(new Error('made-up refusal'));
    const res = await send({ path: 'own', choice: { kind: 'local' } });
    expect([res.status, res.body.code]).toEqual([502, 'upstream_unavailable']);
    expect(res.body.detail).toMatch(/^Couldn't reach .+ Check that it is running\.$/);
  });

  describe('with a key', () => {
    const KEY = 'sk-made-up-northwind-key-7731';
    const INFERENCE = {
      source: 'api-key',
      provider: 'northwind',
      protocol: 'openai-chat-completions',
      endpoint: 'http://127.0.0.1:9/v1',
      model: 'northwind-model',
      contextWindow: 32_000,
      maxOutputTokens: 4_000,
    } as const;
    const typed = { path: 'own', choice: { kind: 'custom', inference: INFERENCE, apiKey: KEY } };
    const hosted = { path: 'own', choice: { kind: 'openai', apiKey: KEY } };

    beforeEach(() => {
      watch = watchForSecrets();
    });
    afterEach(() => {
      watch?.stop();
      watch = undefined;
    });

    /** Send a pick, keep its answer, and say where the key turned up. */
    const leaks = async (pick: unknown, status: number) => {
      const res = watch!.saw(await send(pick));
      expect(res.status).toBe(status);
      return watch!.places(KEY);
    };

    it('hands the key to the key store and nothing else', async () => {
      storeCredential.mockResolvedValue(INFERENCE);
      expect(await leaks(typed, 200)).toEqual([]);
      expect(storeCredential).toHaveBeenCalledWith(expect.anything(), KEY);
    });

    it('keeps it out when the key store fails, and logs which door failed', async () => {
      storeCredential.mockRejectedValue(new Error(`could not write ${KEY}`));
      expect(await leaks(typed, 500)).toEqual([]);
      expect(watch!.written().answers).toContain('Couldn’t finish setup. Try again.');
      expect(watch!.written().log).toContain('onboarding.apply_first_run');
    });

    it('keeps it out when the service says the key is bad', async () => {
      fetchList.mockResolvedValue(new Response(`no such key: ${KEY}`, { status: 401 }));
      expect(await leaks(hosted, 400)).toEqual([]);
      expect(watch!.written().answers).toContain("didn't accept the key.");
    });

    it.each([
      ['a kind it does not know', { path: 'own', choice: { kind: KEY } }],
      ['the key as a field’s name', { path: 'own', choice: { kind: 'openai', [KEY]: 'x' } }],
      ['the key as the path', { path: KEY }],
    ])('does not repeat it when the pick is wrong: %s', async (_what, pick) => {
      expect(await leaks(pick, 400)).toEqual([]);
      expect(storeCredential).not.toHaveBeenCalled();
    });
  });
});
