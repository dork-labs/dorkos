import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  AgentIdentityService,
  initAgentIdentityService,
  resetAgentIdentityService,
} from '../agent-identity-service.js';
import {
  resolveAgentTokenEnv,
  ensureInSessionAgentIdentity,
  createInSessionContextResolver,
} from '../agent-token-env.js';
import { AGENT_TOKEN_ENV_VAR } from '@dorkos/shared/agent-facts';
import { resolveAgentHome } from '../agent-home.js';
import { logger } from '../../../../lib/logger.js';
import { clearTestHomes, registerEveryFolderAsHome } from './agent-home-fixture.js';

// Every scratch folder counts as a registered home here, so this suite's
// mocked mesh decides who is an agent, as it did before homes (DOR-2355).
beforeEach(() => registerEveryFolderAsHome());
afterEach(() => clearTestHomes());

vi.mock('../../../../lib/logger.js', () => ({
  logger: { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

const AGENT_PATH = '/projects/researcher';

async function writeAgentManifest(agentDir: string, displayName = 'New Agent'): Promise<void> {
  await writeFile(
    path.join(agentDir, '.dork', 'agent.json'),
    JSON.stringify({
      id: '01JQXYZAGENTNEW00000000000',
      name: 'new-agent',
      displayName,
      description: '',
      runtime: 'opencode',
      capabilities: [],
      behavior: { responseMode: 'always' },
      registeredAt: '2026-09-08T00:00:00.000Z',
      registeredBy: 'test',
    })
  );
}

/** Every argument the logger mock has seen, flattened for substring scanning. */
function allLoggedText(): string {
  const mocked = logger as unknown as Record<string, { mock: { calls: unknown[][] } }>;
  return Object.values(mocked)
    .flatMap((fn) => fn.mock.calls)
    .map((call) => JSON.stringify(call))
    .join('\n');
}

describe('resolveAgentTokenEnv', () => {
  beforeEach(() => {
    resetAgentIdentityService();
  });

  afterEach(() => {
    resetAgentIdentityService();
  });

  it('mints a token and returns it as the spawn-env fragment', async () => {
    const service = initAgentIdentityService(createTestDb());

    const env = await resolveAgentTokenEnv(AGENT_PATH, 'Researcher');

    expect(Object.keys(env)).toEqual([AGENT_TOKEN_ENV_VAR]);
    // The value handed to the spawned process is a real, resolvable identity.
    const identity = await service.resolve(env[AGENT_TOKEN_ENV_VAR]!);
    expect(identity).toMatchObject({ agentPath: AGENT_PATH, displayName: 'Researcher' });
  });

  it('mints a FRESH token per spawn without invalidating the previous one', async () => {
    const service = initAgentIdentityService(createTestDb());

    const first = await resolveAgentTokenEnv(AGENT_PATH, 'Researcher');
    const second = await resolveAgentTokenEnv(AGENT_PATH, 'Researcher');

    expect(first[AGENT_TOKEN_ENV_VAR]).not.toBe(second[AGENT_TOKEN_ENV_VAR]);
    // Concurrent sessions for one agent must both keep working.
    expect(await service.resolve(first[AGENT_TOKEN_ENV_VAR]!)).toBeDefined();
    expect(await service.resolve(second[AGENT_TOKEN_ENV_VAR]!)).toBeDefined();
  });

  it('falls back to the agent path when no display name is given', async () => {
    const service = initAgentIdentityService(createTestDb());

    const env = await resolveAgentTokenEnv(AGENT_PATH, '   ');

    const identity = await service.resolve(env[AGENT_TOKEN_ENV_VAR]!);
    expect(identity?.displayName).toBe(AGENT_PATH);
  });

  it('returns {} when the directory hosts no registered agent', async () => {
    initAgentIdentityService(createTestDb());

    expect(await resolveAgentTokenEnv(undefined, 'Researcher')).toEqual({});
  });

  it('returns {} when the service was never initialized', async () => {
    expect(await resolveAgentTokenEnv(AGENT_PATH, 'Researcher')).toEqual({});
  });

  it('returns {} instead of throwing when minting fails', async () => {
    const service = initAgentIdentityService(createTestDb());
    vi.spyOn(AgentIdentityService.prototype, 'mint').mockRejectedValueOnce(new Error('db down'));

    // A session that cannot be attributed must still spawn.
    await expect(resolveAgentTokenEnv(AGENT_PATH, 'Researcher')).resolves.toEqual({});
    expect(service).toBeDefined();
    vi.restoreAllMocks();
  });

  it('never writes the token into a log line', async () => {
    initAgentIdentityService(createTestDb());
    vi.clearAllMocks();

    const env = await resolveAgentTokenEnv(AGENT_PATH, 'Researcher');
    const token = env[AGENT_TOKEN_ENV_VAR]!;

    // The token is a live credential: it must not reach logs, which ship to
    // files and error reporters.
    expect(token).toBeTruthy();
    expect(allLoggedText()).not.toContain(token);
  });

  it('logs the agent but no token material when minting fails', async () => {
    initAgentIdentityService(createTestDb());
    vi.clearAllMocks();
    vi.spyOn(AgentIdentityService.prototype, 'mint').mockRejectedValueOnce(
      new Error('SQLITE_BUSY: database is locked')
    );

    await resolveAgentTokenEnv(AGENT_PATH, 'Researcher');

    // The failure is debuggable (which agent, which error) without the log
    // ever being handed a credential — `mint` throws from the insert, before
    // any token is in this function's scope.
    const logged = allLoggedText();
    expect(logged).toContain(AGENT_PATH);
    expect(logged).toContain('SQLITE_BUSY');
    expect(logged).not.toMatch(/[0-9a-f]{32}/);
    vi.restoreAllMocks();
  });
});

describe('createInSessionContextResolver', () => {
  beforeEach(() => {
    resetAgentIdentityService();
  });

  afterEach(() => {
    resetAgentIdentityService();
    vi.restoreAllMocks();
  });

  it('resolves the identity of the agent whose session it is', async () => {
    initAgentIdentityService(createTestDb());
    await resolveAgentTokenEnv(AGENT_PATH, 'Researcher');

    const context = await createInSessionContextResolver(resolveAgentHome(AGENT_PATH))();

    expect(context?.identity).toMatchObject({
      agentPath: AGENT_PATH,
      displayName: 'Researcher',
    });
  });

  it('describes a brand-new registered agent without minting an unused bearer', async () => {
    const agentDir = await mkdtemp(path.join(tmpdir(), 'in-session-identity-'));
    try {
      await mkdir(path.join(agentDir, '.dork'));
      await writeAgentManifest(agentDir);
      const service = initAgentIdentityService(createTestDb());
      expect(await service.describeAgent(agentDir)).toBeUndefined();

      const resolved = await ensureInSessionAgentIdentity(agentDir);

      expect(resolved).toEqual({
        agentPath: agentDir,
        displayName: 'New Agent',
        createdAt: '2026-09-08T00:00:00.000Z',
      });
      expect(await service.describeAgent(agentDir)).toBeUndefined();
    } finally {
      await rm(agentDir, { recursive: true, force: true });
    }
  });

  it('takes a later turn name from the manifest instead of an older token record', async () => {
    const agentDir = await mkdtemp(path.join(tmpdir(), 'in-session-identity-'));
    try {
      await mkdir(path.join(agentDir, '.dork'));
      await writeAgentManifest(agentDir, 'Old Name');
      const service = initAgentIdentityService(createTestDb());
      await service.mint({ agentPath: agentDir, displayName: 'Old Name' });

      await writeAgentManifest(agentDir, 'New Agent');

      await expect(ensureInSessionAgentIdentity(agentDir)).resolves.toMatchObject({
        displayName: 'New Agent',
      });
      await expect(service.describeAgent(agentDir)).resolves.toMatchObject({
        displayName: 'Old Name',
      });
    } finally {
      await rm(agentDir, { recursive: true, force: true });
    }
  });

  it('never replaces a recorded revocation with an active manifest identity', async () => {
    const agentDir = await mkdtemp(path.join(tmpdir(), 'in-session-identity-'));
    try {
      await mkdir(path.join(agentDir, '.dork'));
      await writeAgentManifest(agentDir);
      const service = initAgentIdentityService(createTestDb());
      await service.mint({ agentPath: agentDir, displayName: 'New Agent' });
      await service.revoke(agentDir);

      await expect(ensureInSessionAgentIdentity(agentDir)).resolves.toMatchObject({
        inactive: 'revoked',
      });
    } finally {
      await rm(agentDir, { recursive: true, force: true });
    }
  });

  it('memoizes so many tool calls in one session cost one lookup', async () => {
    initAgentIdentityService(createTestDb());
    await resolveAgentTokenEnv(AGENT_PATH, 'Researcher');
    const spy = vi.spyOn(AgentIdentityService.prototype, 'describeAgent');

    const resolve = createInSessionContextResolver(resolveAgentHome(AGENT_PATH));
    await Promise.all([resolve(), resolve(), resolve()]);

    expect(spy).toHaveBeenCalledOnce();
  });

  it('resolves undefined when the session has no agent path', async () => {
    initAgentIdentityService(createTestDb());

    expect(await createInSessionContextResolver(undefined)()).toBeUndefined();
  });

  // Changed on purpose (C9b-5): an empty context reads as the person, and a session whose
  // folder is an agent's never should. A lookup that finds nobody, or fails, presents an
  // identity that is nobody's, as a refused anchor does.
  it('presents nobody, never the person, when the agent holds no live token', async () => {
    initAgentIdentityService(createTestDb());

    expect(
      await createInSessionContextResolver(resolveAgentHome('/projects/never-minted'))()
    ).toEqual({ agentIdentityPresented: true });
  });

  it('resolves a REVOKED context after the agent is revoked, not an empty one', async () => {
    // Changed on purpose (DOR-486). An empty context reads as "unidentified" at
    // the capability gate, and an unidentified caller is decided on the
    // install's defaults — so answering `undefined` here meant revoking a
    // narrowed agent mid-session WIDENED what its in-session tools could reach.
    // The context now names the agent and its state, and the gate Blocks it.
    const service = initAgentIdentityService(createTestDb());
    await resolveAgentTokenEnv(AGENT_PATH, 'Researcher');
    await service.revoke(AGENT_PATH);

    const context = await createInSessionContextResolver(resolveAgentHome(AGENT_PATH))();

    expect(context?.identity).toMatchObject({ agentPath: AGENT_PATH, inactive: 'revoked' });
  });

  it('presents nobody, never the person, when the service was never initialized', async () => {
    expect(await createInSessionContextResolver(resolveAgentHome(AGENT_PATH))()).toEqual({
      agentIdentityPresented: true,
    });
  });

  it('presents nobody instead of throwing when the lookup fails', async () => {
    initAgentIdentityService(createTestDb());
    vi.spyOn(AgentIdentityService.prototype, 'describeAgent').mockRejectedValueOnce(
      new Error('db down')
    );

    // Attribution must never fail the agent's tool call, nor read it as the person (C9b-5).
    await expect(createInSessionContextResolver(resolveAgentHome(AGENT_PATH))()).resolves.toEqual({
      agentIdentityPresented: true,
    });
  });

  it('asks again after a lookup that failed, and keeps what it finds then', async () => {
    initAgentIdentityService(createTestDb());
    await resolveAgentTokenEnv(AGENT_PATH, 'Researcher');
    const spy = vi
      .spyOn(AgentIdentityService.prototype, 'describeAgent')
      .mockRejectedValueOnce(new Error('db busy'));
    const resolve = createInSessionContextResolver(resolveAgentHome(AGENT_PATH));

    // The failed call reads as nobody's, never the person; the failure is not kept.
    expect(await resolve()).toEqual({ agentIdentityPresented: true });
    expect((await resolve())?.identity).toMatchObject({ agentPath: AGENT_PATH });
    expect((await resolve())?.identity).toMatchObject({ agentPath: AGENT_PATH });
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('keeps a clean "nobody": one lookup across two calls', async () => {
    initAgentIdentityService(createTestDb());
    const spy = vi
      .spyOn(AgentIdentityService.prototype, 'describeAgent')
      .mockResolvedValue(undefined);
    const resolve = createInSessionContextResolver(resolveAgentHome(AGENT_PATH));

    expect(await resolve()).toEqual({ agentIdentityPresented: true });
    expect(await resolve()).toEqual({ agentIdentityPresented: true });
    expect(spy).toHaveBeenCalledOnce();
  });
});
