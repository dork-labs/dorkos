/** @vitest-environment node */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserConfigSchema, type UserConfig } from '@dorkos/shared/config-schema';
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
import { createOnboardingRoutes } from '../onboarding.js';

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

const server = listeningServer(
  honoGroupListener(
    {
      path: '/api/onboarding',
      routes: createOnboardingRoutes({ firstRun: firstRunDeps, welcome: welcomeDeps }),
    },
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
