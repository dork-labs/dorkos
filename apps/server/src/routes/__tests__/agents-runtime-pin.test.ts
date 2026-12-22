/**
 * A person's new agent runs on the runtime they picked (DOR-3459): creating
 * one pins what DorkOS wrote when a PERSON asked, and leaves an agent's new
 * agent unpinned, so its runtime waits for a person's card.
 *
 * Driven through the real `/api` chain and identity middleware, with only the
 * token→agent lookup and the pin itself faked: the subject is who triggers it.
 *
 * @module routes/__tests__/agents-runtime-pin
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const KNOWN_TOKEN = 'tok_known_agent';

vi.mock('../../services/core/agent-identity/agent-identity-service.js', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../services/core/agent-identity/agent-identity-service.js')
  >()),
  getAgentIdentityService: () => ({
    resolve: async (token: string) =>
      token === KNOWN_TOKEN
        ? { agentPath: '/tmp/agents/maker', displayName: 'Maker', createdAt: '2026-10-30' }
        : null,
  }),
}));

vi.mock('../../lib/boundary.js', () => ({
  validateBoundary: vi.fn(async (p: string) => p),
  validateBoundaryOrDorkHome: vi.fn(async (p: string) => p),
  expandTilde: vi.fn((p: string) => p),
  getBoundary: vi.fn(() => '/mock/home'),
  initBoundary: vi.fn().mockResolvedValue('/mock/home'),
  isWithinBoundary: vi.fn().mockResolvedValue(true),
  BoundaryError: class BoundaryError extends Error {},
}));

vi.mock('../../services/core/agent-creator.js', () => ({
  createAgentWorkspace: vi.fn(async () => ({
    manifest: { id: 'created-1', name: 'created' },
    path: '/tmp/agents/created',
  })),
  AgentCreationError: class AgentCreationError extends Error {},
}));

vi.mock('../../services/runtimes/claude-code/folder-settings/folder-config-consent.js', () => ({
  pinPersonCreatedAgent: vi.fn(() => true),
}));

vi.mock('../../lib/logger.js', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: vi.fn().mockReturnValue(null), set: vi.fn() },
}));

import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createAgentsRoutes } from '../agents.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { pinPersonCreatedAgent } from '../../services/runtimes/claude-code/folder-settings/folder-config-consent.js';
import { createAgentWorkspace } from '../../services/core/agent-creator.js';
import { countWhileRunning } from '../../services/core/turn-power/live-outsider-turns.js';

const target = swappableServer();

const ROUTES = [
  {
    name: 'POST /api/agents',
    drive: (headers: Record<string, string>) =>
      request(target.server)
        .post('/api/agents')
        .set(headers)
        .send({ name: 'created', directory: '/tmp/agents/created', runtime: 'opencode' }),
    pinned: ['created-1', '/tmp/agents/created'],
  },
];

describe.each(ROUTES)('$name pins a new agent only for a person', ({ drive, pinned }) => {
  beforeEach(() => {
    vi.clearAllMocks();
    target.mount(honoGroupListener({ path: '/api/agents', routes: createAgentsRoutes({}) }));
  });

  it("pins the person's new agent, so its runtime is honoured", async () => {
    const res = await drive({});
    expect(res.status).toBe(201);
    expect(pinPersonCreatedAgent).toHaveBeenCalledWith(...pinned);
  });

  it("leaves an agent's new agent unpinned, for a person's card", async () => {
    const res = await drive({ 'x-dorkos-agent': KNOWN_TOKEN });
    expect(res.status).toBe(201);
    expect(pinPersonCreatedAgent).not.toHaveBeenCalled();
  });

  // Spec `fewer-asks` §7.3: the owner-made record hears "a person made it" from this bar alone.
  it("tells the creator a person made it only when a person asked, never for an agent's call", async () => {
    expect((await drive({})).status).toBe(201);
    expect(createAgentWorkspace).toHaveBeenCalledOnce();
    expect(vi.mocked(createAgentWorkspace).mock.calls[0]?.[2]).toMatchObject({
      madeByPerson: true,
    });
    vi.mocked(createAgentWorkspace).mockClear();

    expect((await drive({ 'x-dorkos-agent': KNOWN_TOKEN })).status).toBe(201);
    expect(createAgentWorkspace).toHaveBeenCalledOnce();
    expect(vi.mocked(createAgentWorkspace).mock.calls[0]?.[2]?.madeByPerson).toBeUndefined();
  });

  // Security's Must: an agent's token counts only from a turn that read nothing from outside.
  it("vouches for an agent's clean turn, and not once that agent's turn read outside words", async () => {
    expect((await drive({ 'x-dorkos-agent': KNOWN_TOKEN })).status).toBe(201);
    expect(vi.mocked(createAgentWorkspace).mock.calls[0]?.[2]).toMatchObject({
      agentTurnClean: true,
    });
    vi.mocked(createAgentWorkspace).mockClear();

    // A turn of the calling agent's, marked as one that read outside words, running meanwhile.
    let end = () => {};
    const ended = new Promise<void>((resolve) => (end = resolve));
    const turn = countWhileRunning(
      { cwd: '/tmp/agents/maker' },
      { outsider: true },
      (async function* () {
        yield { type: 'text_delta', data: { text: '' } } as never;
        await ended;
      })()
    );
    await turn.next();
    try {
      expect((await drive({ 'x-dorkos-agent': KNOWN_TOKEN })).status).toBe(201);
      expect(createAgentWorkspace).toHaveBeenCalledOnce();
      expect(vi.mocked(createAgentWorkspace).mock.calls[0]?.[2]?.agentTurnClean).toBeUndefined();
    } finally {
      end();
      await turn.next();
    }
  });
});
