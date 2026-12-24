import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DEFAULT_TRAITS } from '@dorkos/shared/trait-renderer';
// What DorkOS credits cover for an agent on them (DOR-2636): `opus` is not.
vi.mock('../../services/core/cloud/credits-model-gate.js', () => ({
  creditsAgentModelRefusal: vi.fn(async (opts: { model: string }) =>
    opts.model === 'opus'
      ? 'DorkOS credits don’t cover that model. Pick one from the model menu.'
      : null
  ),
}));
vi.mock('../../lib/boundary.js', () => ({
  validateBoundary: vi.fn(async (p: string) => p),
  validateBoundaryOrDorkHome: vi.fn(async (p: string) => p),
  resolveAgentsRoot: vi.fn(async () => '/mock-data/agents'),
  resolveCanonicalPath: vi.fn(async (p: string) => (p === '~' ? '/mock-home' : p)),
  expandTilde: vi.fn((p: string) => p),
  getBoundary: vi.fn(() => '/mock/home'),
  initBoundary: vi.fn().mockResolvedValue('/mock/home'),
  isWithinBoundary: vi.fn().mockResolvedValue(true),
  BoundaryError: class BoundaryError extends Error {
    code: string;
    constructor(message: string, code: string) {
      super(message);
      this.name = 'BoundaryError';
      this.code = code;
    }
  },
}));

const mockReadManifest = vi.fn();
const mockWriteManifest = vi.fn();

vi.mock('@dorkos/shared/manifest', () => ({
  readManifest: (...args: unknown[]) => mockReadManifest(...args),
  writeManifest: (...args: unknown[]) => mockWriteManifest(...args),
  MANIFEST_DIR: '.dork',
  MANIFEST_FILE: 'agent.json',
}));

const mockReadConventionFile = vi.fn().mockResolvedValue(null);
const mockWriteConventionFile = vi.fn().mockResolvedValue(undefined);

// Spread over the original, the way the `trait-renderer` mock below does: the
// module also carries the character budgets `UpdateAgentConventionsSchema` is
// built from, and a mock that drops them leaves the schema with no maximum.
vi.mock('@dorkos/shared/convention-files', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@dorkos/shared/convention-files')>()),
  buildSoulContent: vi.fn(
    (traitBlock: string, prose: string) =>
      `<!-- TRAITS:START -->\n${traitBlock}\n<!-- TRAITS:END -->\n\n${prose}`
  ),
  defaultSoulTemplate: vi.fn(
    (name: string) => `<!-- TRAITS:START -->\ntraits\n<!-- TRAITS:END -->\n\nYou are ${name}`
  ),
  defaultNopeTemplate: vi.fn(() => '# Safety Boundaries'),
}));

vi.mock('@dorkos/shared/convention-files-io', () => ({
  readConventionFile: (...args: unknown[]) => mockReadConventionFile(...args),
  writeConventionFile: (...args: unknown[]) => mockWriteConventionFile(...args),
  writeConventionFileIfAbsent: async (...args: unknown[]) => {
    mockWriteConventionFile(...args);
    return true;
  },
}));

vi.mock('@dorkos/shared/trait-renderer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@dorkos/shared/trait-renderer')>()),
  renderTraits: vi.fn(() => 'rendered-traits'),
}));

vi.mock('ulidx', async (importOriginal) => ({
  // The real factory: the agents route now reaches modules that mint ids with it.
  monotonicFactory: (await importOriginal<typeof import('ulidx')>()).monotonicFactory,
  ulid: vi.fn(() => 'MOCK_ULID_001'),
  // The PATCH route's caller check (lib/caller-authority) reaches the capability
  // registry, whose relay imports build a monotonic ULID factory at load.
  monotonicFactory: vi.fn(() => vi.fn(() => 'MOCK_ULID_001')),
}));

const mockDorkbotTemplate = vi.fn(() => '# DorkBot\n\nYou are DorkBot.');

vi.mock('@dorkos/shared/dorkbot-templates', () => ({
  DORKBOT_OFF_MESSAGE: 'DorkBot is off on this server.',
  dorkbotClaudeMdTemplate: (...args: unknown[]) => mockDorkbotTemplate(...args),
}));

// DOR-142: createAgentWorkspace now scaffolds instructions via @dorkos/harness
// (synchronous node:fs), not the mocked fs/promises. Mock the collaborator so the
// route test asserts the wiring rather than real sync-fs writes against /mock paths.
const mockScaffoldInstructions = vi.fn(() => ({ created: [], skipped: [], createdDirs: [] }));

vi.mock('@dorkos/harness', () => ({
  scaffoldInstructions: (...args: unknown[]) => mockScaffoldInstructions(...args),
}));

vi.mock('../../services/core/config-manager.js', () => ({
  configManager: {
    get: vi.fn((key: string) => {
      if (key === 'agents') return { defaultDirectory: '/mock/agents', defaultAgent: 'dorkbot' };
      return undefined;
    }),
    set: vi.fn(),
    getAll: vi.fn(),
  },
}));

// Mock fs/promises for the creation pipeline (stat, mkdir, rm, writeFile, readFile)
const mockStat = vi.fn();
const mockMkdir = vi.fn().mockResolvedValue(undefined);
const mockRm = vi.fn().mockResolvedValue(undefined);
const mockFsWriteFile = vi.fn().mockResolvedValue(undefined);
const mockFsReadFile = vi.fn().mockRejectedValue(new Error('ENOENT'));

vi.mock('fs/promises', async () => {
  const actual = await vi.importActual<typeof import('fs/promises')>('fs/promises');
  return {
    ...actual,
    default: {
      ...actual,
      stat: (...args: unknown[]) => mockStat(...args),
      mkdir: (...args: unknown[]) => mockMkdir(...args),
      rm: (...args: unknown[]) => mockRm(...args),
      writeFile: (...args: unknown[]) => mockFsWriteFile(...args),
      readFile: (...args: unknown[]) => mockFsReadFile(...args),
    },
  };
});

import request from '@dorkos/test-utils/supertest';
import { listeningServer } from '@dorkos/test-utils/listening-server';
import { createAgentsRoutes } from '../agents.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { setOnAgentCreated } from '../../services/core/agent-created-hook.js';
import { validateBoundaryOrDorkHome, BoundaryError } from '../../lib/boundary.js';
import { UNFIT_AGENT_FOLDER_MESSAGE } from '../../lib/fs/agent-folder.js';

const mockSyncFromDisk = vi.fn().mockResolvedValue(true);
const mockMeshCore = { syncFromDisk: mockSyncFromDisk };

const testServer = listeningServer(
  honoGroupListener({
    path: '/api/agents',
    routes: createAgentsRoutes({ meshCore: mockMeshCore }),
  })
);

describe('POST /api/agents', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockReadManifest.mockResolvedValue(null);
    mockWriteManifest.mockResolvedValue(undefined);
    // Default: directory does not exist (ENOENT)
    mockStat.mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
    mockMkdir.mockResolvedValue(undefined);
    mockFsWriteFile.mockResolvedValue(undefined);
  });

  it('creates agent with full pipeline — 201 + manifest with correct fields', async () => {
    const res = await request(testServer).post('/api/agents').send({ name: 'my-agent' });

    expect(res.status).toBe(201);
    expect(res.body.id).toBe('MOCK_ULID_001');
    expect(res.body.name).toBe('my-agent');
    expect(res.body.runtime).toBe('claude-code');
    expect(res.body.registeredBy).toBe('dorkos-ui');
    expect(res.body.personaEnabled).toBe(true);
    expect(res.body.traits).toEqual({
      verbosity: 3,
      autonomy: 3,
      chaos: 3,
      creativity: 3,
      humor: 3,
      spice: 3,
    });
    expect(res.body.conventions).toEqual({
      soul: true,
      nope: true,
      memory: true,
      dorkosKnowledge: true,
    });
  });

  it('refuses a new agent a model DorkOS credits do not cover when it will run on them (DOR-2636)', async () => {
    const res = await request(testServer)
      .post('/api/agents')
      .send({ name: 'my-agent', model: 'opus' });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'invalid_request' });
    expect(mockWriteManifest).not.toHaveBeenCalled();
  });

  it('creates directory structure: parent (recursive) + agent dir + .dork/', async () => {
    await request(testServer).post('/api/agents').send({ name: 'my-agent' });

    const mkdirCalls = mockMkdir.mock.calls;
    // Parent directory created recursively
    expect(mkdirCalls[0]).toEqual(['/mock/agents', { recursive: true }]);
    // Agent directory created (non-recursive)
    expect(mkdirCalls[1]).toEqual(['/mock/agents/my-agent']);
    // .dork/ subdirectory created non-recursively (DOR-507): the call either
    // creates it or fails with EEXIST, which is how the creator knows whether
    // the directory is its own to remove if the scaffold fails. An existing
    // `.dork/` is still fine, as in the marketplace install pipeline where the
    // package may already ship one.
    expect(mkdirCalls[2]).toEqual(['/mock/agents/my-agent/.dork']);
  });

  it('scaffolds SOUL.md and NOPE.md via writeConventionFile', async () => {
    await request(testServer).post('/api/agents').send({ name: 'my-agent' });

    expect(mockWriteConventionFile).toHaveBeenCalledWith(
      '/mock/agents/my-agent',
      'SOUL.md',
      expect.any(String)
    );
    expect(mockWriteConventionFile).toHaveBeenCalledWith(
      '/mock/agents/my-agent',
      'NOPE.md',
      expect.any(String)
    );
  });

  it('DorkBot creation scaffolds instructions with its orientation template', async () => {
    await request(testServer).post('/api/agents').send({ name: 'dorkbot' });

    expect(mockDorkbotTemplate).toHaveBeenCalled();
    // DOR-142: scaffolds into the workspace root via @dorkos/harness, with the
    // DorkBot orientation template as the canonical AGENTS.md body (replaces the
    // old DorkBot-only `.dork/AGENTS.md` write).
    expect(mockScaffoldInstructions).toHaveBeenCalledWith(
      '/mock/agents/dorkbot',
      expect.objectContaining({ agentsBody: '# DorkBot\n\nYou are DorkBot.' })
    );
  });

  it('non-DorkBot agents scaffold instructions with a fillable default body', async () => {
    await request(testServer).post('/api/agents').send({ name: 'my-agent' });

    // DOR-142: scaffolding now extends to every agent, not just DorkBot — but a
    // non-DorkBot agent gets the default body, never the DorkBot template.
    expect(mockDorkbotTemplate).not.toHaveBeenCalled();
    expect(mockScaffoldInstructions).toHaveBeenCalledWith(
      '/mock/agents/my-agent',
      expect.objectContaining({ agentsBody: expect.stringContaining('my-agent') })
    );
  });

  it('returns 409 when directory already contains a DorkOS project', async () => {
    // Both directory and .dork/ exist
    mockStat.mockResolvedValue({ isDirectory: () => true } as never);

    const res = await request(testServer).post('/api/agents').send({ name: 'existing-agent' });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('conflict');
    expect(res.body.detail).toContain('DorkOS project');
  });

  it('returns 400 for invalid agent name', async () => {
    const res = await request(testServer).post('/api/agents').send({ name: 'INVALID_NAME' });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('invalid_request');
  });

  it('returns 400 for missing name', async () => {
    const res = await request(testServer).post('/api/agents').send({});

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('invalid_request');
  });

  it('rolls back on scaffold failure — directory cleaned up', async () => {
    mockWriteManifest.mockRejectedValue(new Error('disk full'));

    const res = await request(testServer).post('/api/agents').send({ name: 'fail-agent' });

    expect(res.status).toBe(500);
    expect(mockRm).toHaveBeenCalledWith('/mock/agents/fail-agent', {
      recursive: true,
      force: true,
    });
  });

  it('resolves default directory when no directory provided', async () => {
    const res = await request(testServer).post('/api/agents').send({ name: 'my-agent' });

    expect(res.status).toBe(201);
    // Agent path should be default directory + name
    expect(mockMkdir.mock.calls[1][0]).toBe('/mock/agents/my-agent');
  });

  it('uses custom directory when provided', async () => {
    const res = await request(testServer)
      .post('/api/agents')
      .send({ name: 'my-agent', directory: '/custom/path/my-agent' });

    expect(res.status).toBe(201);
    expect(mockMkdir.mock.calls[1][0]).toBe('/custom/path/my-agent');
  });

  it('conventions default to all true', async () => {
    const res = await request(testServer).post('/api/agents').send({ name: 'my-agent' });

    expect(res.status).toBe(201);
    expect(res.body.conventions).toEqual({
      soul: true,
      nope: true,
      memory: true,
      dorkosKnowledge: true,
    });
  });

  it('accepts custom conventions', async () => {
    const res = await request(testServer)
      .post('/api/agents')
      .send({
        name: 'my-agent',
        conventions: { soul: false, nope: true, memory: false, dorkosKnowledge: false },
      });

    expect(res.status).toBe(201);
    expect(res.body.conventions).toEqual({
      soul: false,
      nope: true,
      memory: false,
      dorkosKnowledge: false,
    });
  });

  it('accepts custom traits', async () => {
    const traits = { ...DEFAULT_TRAITS, verbosity: 1, autonomy: 5, chaos: 2, humor: 4 };
    const res = await request(testServer).post('/api/agents').send({ name: 'my-agent', traits });

    expect(res.status).toBe(201);
    expect(res.body.traits).toEqual(traits);
  });

  it('meshCore.syncFromDisk called on success', async () => {
    await request(testServer).post('/api/agents').send({ name: 'my-agent' });

    expect(mockSyncFromDisk).toHaveBeenCalledWith('/mock/agents/my-agent');
  });

  it('succeeds even if meshCore.syncFromDisk fails', async () => {
    mockSyncFromDisk.mockRejectedValueOnce(new Error('sync failed'));

    const res = await request(testServer).post('/api/agents').send({ name: 'my-agent' });

    expect(res.status).toBe(201);
  });

  // --- The agent-created seam (fired inside createAgentWorkspace) ---

  describe('agent-created seam', () => {
    afterEach(() => {
      setOnAgentCreated(null);
    });

    it('notifies the seam after a successful creation (via createAgentWorkspace)', async () => {
      const listener = vi.fn().mockResolvedValue(undefined);
      setOnAgentCreated(listener);

      const res = await request(testServer)
        .post('/api/agents')
        .send({ name: 'my-agent', displayName: 'My Agent' });

      expect(res.status).toBe(201);
      expect(listener).toHaveBeenCalledTimes(1);
      expect(listener).toHaveBeenCalledWith({
        id: 'MOCK_ULID_001',
        name: 'my-agent',
        displayName: 'My Agent',
        // The directory rides along because the rooms domain keys on it: a
        // reaction that had to look it back up could silently do nothing.
        path: '/mock/agents/my-agent',
        // The creation pipeline scaffolded this workspace, so it is announced
        // as a moment — unlike a mesh registration or a scan adoption.
        origin: 'created',
        // …and it projects that workspace itself, a few lines later, Claude
        // Code alone with package hooks denied. Only this pipeline ever sets
        // this, and asserting the WHOLE argument is what keeps that true: a
        // second caller adding it would red here (DOR-1901).
        workspaceProjectedByPipeline: true,
      });
    });

    it('still returns 201 when the seam listener throws (never-500 guarantee)', async () => {
      setOnAgentCreated(vi.fn().mockRejectedValue(new Error('shape re-bind exploded')));

      const res = await request(testServer).post('/api/agents').send({ name: 'my-agent' });

      expect(res.status).toBe(201);
      expect(res.body.id).toBe('MOCK_ULID_001');
    });

    it('does not notify the seam when creation fails (collision 409)', async () => {
      const listener = vi.fn().mockResolvedValue(undefined);
      setOnAgentCreated(listener);
      // Directory exists AND contains a .dork project → 409 collision.
      mockStat.mockResolvedValue({ isDirectory: () => true });

      const res = await request(testServer).post('/api/agents').send({ name: 'my-agent' });

      expect(res.status).toBe(409);
      expect(listener).not.toHaveBeenCalled();
    });
  });

  // Template creation is covered on a real filesystem, through the gate that
  // shows what a template brings (DOR-2325): agents-template-gate.test.ts.

  it('validates boundary and returns 403 for out-of-bounds path', async () => {
    vi.mocked(validateBoundaryOrDorkHome).mockRejectedValueOnce(
      new BoundaryError('Access denied: path outside directory boundary', 'OUTSIDE_BOUNDARY')
    );

    const res = await request(testServer)
      .post('/api/agents')
      .send({ name: 'my-agent', directory: '/etc/evil' });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('outside_boundary');
  });

  // Every agent reads instruction files from these, so none may be one agent's home (DOR-4102).
  it.each(['/mock-data', '/mock-data/agents', '/mock-data/workspaces', '/mock-home'])(
    'refuses %s as an agent folder and says why',
    async (directory) => {
      const res = await request(testServer)
        .post('/api/agents')
        .send({ name: 'my-agent', directory });

      expect(res.status).toBe(400);
      expect(res.body.detail).toBe(UNFIT_AGENT_FOLDER_MESSAGE);
      expect(mockSyncFromDisk).not.toHaveBeenCalled();
    }
  );
});
