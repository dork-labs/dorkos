import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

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
}));

const mockReadConventionFile = vi.fn().mockResolvedValue(null);
const mockWriteConventionFile = vi.fn().mockResolvedValue(undefined);

// Spread over the original rather than replaced: the module also carries the
// character budgets, and `UpdateAgentConventionsSchema` is built from them —
// a hand-written copy here is a second source of truth for the rule this file
// tests the enforcement of.
vi.mock('@dorkos/shared/convention-files', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@dorkos/shared/convention-files')>()),
  readConventionFile: (...args: unknown[]) => mockReadConventionFile(...args),
  writeConventionFile: (...args: unknown[]) => mockWriteConventionFile(...args),
  writeConventionFileIfAbsent: async (...args: unknown[]) => {
    mockWriteConventionFile(...args);
    return true;
  },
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
  // The route's caller check (lib/caller-authority) reaches the capability
  // registry, whose relay imports build a monotonic ULID factory at load.
  monotonicFactory: vi.fn(() => vi.fn(() => 'MOCK_ULID_001')),
}));

vi.mock('@dorkos/shared/dorkbot-templates', () => ({
  DORKBOT_OFF_MESSAGE: 'DorkBot is off on this server.',
  dorkbotClaudeMdTemplate: vi.fn(() => '# DorkBot\n\nYou are DorkBot.'),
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

import request from '@dorkos/test-utils/supertest';
import { listeningServer } from '@dorkos/test-utils/listening-server';
import { createAgentsRoutes } from '../agents.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { personaMoveGroup } from './persona-move-group.js';
import { validateBoundary, validateBoundaryOrDorkHome, BoundaryError } from '../../lib/boundary.js';
import type { AgentManifest } from '@dorkos/shared/mesh-schemas';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DeclaredReaders,
  declaredReaders,
  setDeclaredReaders,
} from '../../services/core/turn-power/declared-readers.js';
import {
  clearTestHomes,
  registerEveryFolderAsHome,
  registerTestHomes,
} from '../../services/core/agent-identity/__tests__/agent-home-fixture.js';

// Every scratch folder counts as a registered home here, so this suite's
// mocked mesh decides who is an agent, as it did before homes (DOR-2355).
beforeEach(() => registerEveryFolderAsHome());
afterEach(() => clearTestHomes());

// Build a minimal Express app with just the agents router
const testServer = listeningServer(
  honoGroupListener([{ path: '/api/agents', routes: createAgentsRoutes() }, personaMoveGroup()])
);

const mockManifest: AgentManifest = {
  id: 'test-agent-id',
  name: 'test-agent',
  description: 'A test agent',
  runtime: 'claude-code',
  capabilities: ['code-review'],
  behavior: { responseMode: 'always' },
  registeredAt: '2026-01-01T00:00:00.000Z',
  registeredBy: 'dorkos-ui',
  personaEnabled: true,
};

describe('Agents Routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockReadManifest.mockResolvedValue(null);
    mockWriteManifest.mockResolvedValue(undefined);
  });

  describe('GET /api/agents/current', () => {
    it('returns 400 when path query is missing', async () => {
      const res = await request(testServer).get('/api/agents/current');

      expect(res.status).toBe(400);
      expect(res.body.code).toBe('invalid_request');
      expect(res.body.detail).toContain('`path`');
    });

    it('returns 200 with null when no manifest found', async () => {
      mockReadManifest.mockResolvedValue(null);

      const res = await request(testServer).get('/api/agents/current').query({ path: '/p' });

      expect(res.status).toBe(200);
      expect(res.body).toBeNull();
    });

    it('returns 200 with manifest when found', async () => {
      mockReadManifest.mockResolvedValue(mockManifest);

      const res = await request(testServer).get('/api/agents/current').query({ path: '/p' });

      expect(res.status).toBe(200);
      expect(res.body.id).toBe('test-agent-id');
      expect(res.body.name).toBe('test-agent');
    });

    it('validates boundary and returns 403 for out-of-bounds path', async () => {
      vi.mocked(validateBoundaryOrDorkHome).mockRejectedValueOnce(
        new BoundaryError('Access denied: path outside directory boundary', 'OUTSIDE_BOUNDARY')
      );

      const res = await request(testServer)
        .get('/api/agents/current')
        .query({ path: '/etc/shadow' });

      expect(res.status).toBe(403);
      expect(res.body.code).toBe('outside_boundary');
    });
  });

  describe('a checkout of an agent`s repo reads and writes the HOME (DOR-2355)', () => {
    // A managed checkout (or a git worktree) of Ana's repo carries a committed
    // `.dork/` of its own. An editor opened on it must show and change Ana,
    // never that copy (spec `agent-home-desk` §3.2 row 9).
    const HOME = '/agents/ana';
    const CHECKOUT = '/ws/ana-fix';
    const stale: AgentManifest = { ...mockManifest, name: 'stale-copy' };
    const atHome: AgentManifest = { ...mockManifest, name: 'ana' };

    beforeEach(() => {
      registerTestHomes([HOME], { managed: { [CHECKOUT]: HOME } });
      mockReadManifest.mockImplementation(async (dir: string) =>
        dir === HOME ? atHome : dir === CHECKOUT ? stale : null
      );
    });

    it('GET answers with the home manifest and convention files', async () => {
      const res = await request(testServer).get('/api/agents/current').query({ path: CHECKOUT });

      expect(res.status).toBe(200);
      expect(res.body.name).toBe('ana');
      expect(mockReadManifest).not.toHaveBeenCalledWith(CHECKOUT);
      expect(mockReadConventionFile).toHaveBeenCalledWith(HOME, expect.anything());
      expect(mockReadConventionFile).not.toHaveBeenCalledWith(CHECKOUT, expect.anything());
    });

    it('PATCH writes the home, never the checkout`s copy', async () => {
      const res = await request(testServer)
        .patch('/api/agents/current')
        .query({ path: CHECKOUT })
        .send({ displayName: 'Ana' });

      expect(res.status).toBe(200);
      expect(mockWriteManifest).toHaveBeenCalledWith(HOME, expect.anything());
      expect(mockWriteManifest).not.toHaveBeenCalledWith(CHECKOUT, expect.anything());
    });

    it('finds an agent registered through a symlinked agents folder (the boundary answers realpaths)', async () => {
      const fs = await import('node:fs');
      const os = await import('node:os');
      const path = await import('node:path');
      const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agents-route-link-')));
      try {
        fs.mkdirSync(path.join(scratch, 'real', 'ana'), { recursive: true });
        fs.symlinkSync(path.join(scratch, 'real'), path.join(scratch, 'agents'));
        const registered = path.join(scratch, 'agents', 'ana');
        const real = path.join(scratch, 'real', 'ana');
        registerTestHomes([registered]);
        vi.mocked(validateBoundaryOrDorkHome).mockResolvedValue(real);
        mockReadManifest.mockImplementation(async (dir: string) =>
          dir === registered ? atHome : null
        );

        const get = await request(testServer)
          .get('/api/agents/current')
          .query({ path: registered });
        expect(get.status).toBe(200);
        expect(get.body.name).toBe('ana');

        const patch = await request(testServer)
          .patch('/api/agents/current')
          .query({ path: registered })
          .send({ displayName: 'Ana' });
        expect(patch.status).toBe(200);
        expect(mockWriteManifest).toHaveBeenCalledWith(registered, expect.anything());
      } finally {
        vi.mocked(validateBoundaryOrDorkHome).mockImplementation(async (p: string) => p);
        fs.rmSync(scratch, { recursive: true, force: true });
      }
    });

    it('a folder that is no agent`s home is nobody, whatever `.dork/` it carries', async () => {
      mockReadManifest.mockResolvedValue(stale);

      const get = await request(testServer)
        .get('/api/agents/current')
        .query({ path: '/somewhere/else' });
      expect(get.status).toBe(200);
      expect(get.body).toBeNull();

      const patch = await request(testServer)
        .patch('/api/agents/current')
        .query({ path: '/somewhere/else' })
        .send({ displayName: 'Hijack' });
      expect(patch.status).toBe(404);
      expect(mockWriteManifest).not.toHaveBeenCalled();
    });
  });

  describe('POST /api/agents/lookups', () => {
    it('returns agents map for mixed registered/unregistered paths', async () => {
      mockReadManifest.mockResolvedValueOnce(mockManifest).mockResolvedValueOnce(null);

      const res = await request(testServer)
        .post('/api/agents/lookups')
        .send({ paths: ['/home/user/project-a', '/home/user/project-b'] });

      expect(res.status).toBe(200);
      expect(res.body.agents['/home/user/project-a']).toBeTruthy();
      expect(res.body.agents['/home/user/project-a'].id).toBe('test-agent-id');
      expect(res.body.agents['/home/user/project-b']).toBeNull();
    });

    it('returns 400 for invalid request body', async () => {
      const res = await request(testServer).post('/api/agents/lookups').send({ paths: [] });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe('invalid_request');
    });

    it('returns 400 when paths is not an array', async () => {
      const res = await request(testServer)
        .post('/api/agents/lookups')
        .send({ paths: 'not-an-array' });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe('invalid_request');
    });

    it('sets null for paths that fail boundary validation', async () => {
      vi.mocked(validateBoundaryOrDorkHome)
        .mockResolvedValueOnce('/home/user/good-path')
        .mockRejectedValueOnce(
          new BoundaryError('Access denied: path outside directory boundary', 'OUTSIDE_BOUNDARY')
        );

      mockReadManifest.mockResolvedValueOnce(mockManifest);

      const res = await request(testServer)
        .post('/api/agents/lookups')
        .send({ paths: ['/home/user/good-path', '/etc/shadow'] });

      expect(res.status).toBe(200);
      expect(res.body.agents['/home/user/good-path']).toBeTruthy();
      expect(res.body.agents['/etc/shadow']).toBeNull();
    });
  });

  describe('PATCH /api/agents/current', () => {
    it('returns 400 when path query is missing', async () => {
      const res = await request(testServer).patch('/api/agents/current').send({ name: 'new-name' });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe('invalid_request');
      expect(res.body.detail).toContain('`path`');
    });

    it('returns 404 for unregistered path', async () => {
      mockReadManifest.mockResolvedValue(null);

      // An ORDINARY field. The write policy runs before the manifest is read
      // (DOR-1506), so a patch naming an operator-only field is refused whether
      // or not an agent lives at the path — which is the point: the answer to
      // "may you write this" must not depend on, or disclose, who is there.
      const res = await request(testServer)
        .patch('/api/agents/current')
        .query({ path: '/home/user/project' })
        .send({ displayName: 'New Name' });

      expect(res.status).toBe(404);
      expect(res.body.code).toBe('not_found');
    });

    it('refuses a model DorkOS credits do not cover for an agent on them (DOR-2636)', async () => {
      mockReadManifest.mockResolvedValue(mockManifest);

      const res = await request(testServer)
        .patch('/api/agents/current')
        .query({ path: '/home/user/project' })
        .send({ model: 'opus' });

      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ code: 'invalid_request' });
      expect(mockWriteManifest).not.toHaveBeenCalled();
    });

    it('refuses an agent reporting to itself with REPORTS_TO_CYCLE (DOR-2788)', async () => {
      mockReadManifest.mockResolvedValue(mockManifest);

      const res = await request(testServer)
        .patch('/api/agents/current')
        .query({ path: '/home/user/project' })
        .send({ reportsTo: 'test-agent-id' });

      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ code: 'reports_to_cycle' });
      expect(mockWriteManifest).not.toHaveBeenCalled();
    });

    it("records the agent's own model and effort", async () => {
      mockReadManifest.mockResolvedValue(mockManifest);

      const res = await request(testServer)
        .patch('/api/agents/current')
        .query({ path: '/home/user/project' })
        .send({ model: 'sonnet', effort: 'low' });

      expect(res.status).toBe(200);
      expect(res.body.model).toBe('sonnet');
      expect(res.body.effort).toBe('low');
      expect(mockWriteManifest).toHaveBeenCalledWith(
        '/home/user/project',
        expect.objectContaining({ model: 'sonnet', effort: 'low' })
      );
    });

    it.each([
      ['runtime', 'codex'],
      ['model', 'opus'],
      ['effort', 'max'],
      ['model', null],
    ])(
      'refuses an AGENT changing %s (%s), pointing at the tool that asks a person (DOR-2328)',
      async (field, value) => {
        // Purpose: every schedule that follows the agent would run differently,
        // so an agent's own request must go past a person first.
        mockReadManifest.mockResolvedValue(mockManifest);

        const res = await request(testServer)
          .patch('/api/agents/current')
          .query({ path: '/home/user/project' })
          .set('x-dorkos-agent', 'agent-token-abc')
          .send({ displayName: 'Also this', [field]: value });

        expect(res.status).toBe(403);
        expect(res.body.code).toBe('needs_approval');
        expect(res.body.detail).toContain('update_agent_execution');
        expect(mockWriteManifest).not.toHaveBeenCalled();
      }
    );

    // DOR-3969: anyone may say an agent reads outside text; only a person takes it back.
    describe('reading outside text', () => {
      let recordDir: string;
      beforeEach(() => {
        recordDir = mkdtempSync(join(tmpdir(), 'declared-'));
        setDeclaredReaders(
          new DeclaredReaders({ file: join(recordDir, 'record.json'), logger: { warn: vi.fn() } })
        );
        declaredReaders()!.declare('agent', mockManifest.id);
        mockReadManifest.mockResolvedValue({ ...mockManifest, readsOutsideText: true });
      });
      afterEach(() => {
        setDeclaredReaders(null);
        rmSync(recordDir, { recursive: true, force: true });
      });

      it('refuses an agent turning it off, and writes nothing', async () => {
        const res = await request(testServer)
          .patch('/api/agents/current')
          .query({ path: '/home/user/project' })
          .set('x-dorkos-agent', 'agent-token-abc')
          .send({ readsOutsideText: false });

        expect(res.status).toBe(403);
        expect(res.body.code).toBe('operator_only');
        expect(res.body.detail).toBe(
          'DorkOS changed nothing. Only a person can turn this off: readsOutsideText.'
        );
        expect(mockWriteManifest).not.toHaveBeenCalled();
        expect(declaredReaders()!.has('agent', mockManifest.id)).toBe(true);
      });

      it('lets a person turn it off, in the file and the record', async () => {
        const res = await request(testServer)
          .patch('/api/agents/current')
          .query({ path: '/home/user/project' })
          .send({ readsOutsideText: false });

        expect(res.status).toBe(200);
        expect(mockWriteManifest).toHaveBeenCalledWith(
          '/home/user/project',
          expect.objectContaining({ readsOutsideText: false })
        );
        expect(declaredReaders()!.has('agent', mockManifest.id)).toBe(false);
      });
    });

    it('still lets an agent change fields that are not execution defaults', async () => {
      mockReadManifest.mockResolvedValue(mockManifest);

      const res = await request(testServer)
        .patch('/api/agents/current')
        .query({ path: '/home/user/project' })
        .set('x-dorkos-agent', 'agent-token-abc')
        .send({ displayName: 'Renamed by itself' });

      expect(res.status).toBe(200);
    });

    it('drops them back to inherited when sent as null', async () => {
      mockReadManifest.mockResolvedValue({ ...mockManifest, model: 'sonnet', effort: 'low' });

      const res = await request(testServer)
        .patch('/api/agents/current')
        .query({ path: '/home/user/project' })
        .send({ model: null, effort: null });

      expect(res.status).toBe(200);
      expect(res.body.model).toBeUndefined();
      expect(res.body.effort).toBeUndefined();
    });

    it('merges updates into existing manifest', async () => {
      mockReadManifest.mockResolvedValue(mockManifest);

      const res = await request(testServer)
        .patch('/api/agents/current')
        .query({ path: '/home/user/project' })
        .send({ displayName: 'Updated Name', description: 'new description' });

      expect(res.status).toBe(200);
      expect(res.body.displayName).toBe('Updated Name');
      expect(res.body.description).toBe('new description');
      // Unchanged fields preserved
      expect(res.body.id).toBe('test-agent-id');
      expect(res.body.runtime).toBe('claude-code');
      expect(mockWriteManifest).toHaveBeenCalledWith(
        '/home/user/project',
        expect.objectContaining({
          id: 'test-agent-id',
          displayName: 'Updated Name',
          description: 'new description',
        })
      );
    });

    it('updates persona fields', async () => {
      mockReadManifest.mockResolvedValue(mockManifest);

      const res = await request(testServer)
        .patch('/api/agents/current')
        .query({ path: '/home/user/project' })
        .send({ persona: 'You are an API expert', personaEnabled: true });

      expect(res.status).toBe(200);
      expect(res.body.persona).toBe('You are an API expert');
      expect(res.body.personaEnabled).toBe(true);
    });

    it('validates boundary and returns 403 for out-of-bounds path', async () => {
      vi.mocked(validateBoundaryOrDorkHome).mockRejectedValueOnce(
        new BoundaryError('Access denied: path outside directory boundary', 'OUTSIDE_BOUNDARY')
      );

      const res = await request(testServer)
        .patch('/api/agents/current')
        .query({ path: '/etc/shadow' })
        .send({ name: 'hacker' });

      expect(res.status).toBe(403);
      expect(res.body.code).toBe('outside_boundary');
    });

    it('returns 400 for invalid update body', async () => {
      mockReadManifest.mockResolvedValue(mockManifest);

      // The UpdateAgentRequestSchema should reject unknown fields
      // but since it's a partial schema, empty body should be fine
      // Test with a persona that's too long (>4000 chars)
      const res = await request(testServer)
        .patch('/api/agents/current')
        .query({ path: '/home/user/project' })
        .send({ persona: 'x'.repeat(4001) });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe('invalid_request');
      expect(res.body.issues.fieldErrors.persona).toBeDefined();
    });

    it('refuses an over-budget SOUL.md with a 400 and writes nothing', async () => {
      // It used to answer 200: the convention parse failed, was swallowed, and
      // the manifest half of the patch was applied anyway — so the profile said
      // "Saved" over a file that never reached the disk (DOR-1253).
      mockReadManifest.mockResolvedValue(mockManifest);

      const res = await request(testServer)
        .patch('/api/agents/current')
        .query({ path: '/home/user/project' })
        .send({ soulContent: 'x'.repeat(4001), displayName: 'Renamed' });

      expect(res.status).toBe(400);
      expect(res.body.detail).toContain('SOUL.md');
      expect(mockWriteConventionFile).not.toHaveBeenCalled();
      expect(mockWriteManifest).not.toHaveBeenCalled();
    });

    it('returns 403 when modifying protected fields on a system agent', async () => {
      mockReadManifest.mockResolvedValue({ ...mockManifest, isSystem: true });

      const res = await request(testServer)
        .patch('/api/agents/current')
        .query({ path: '/home/user/project' })
        .send({ displayName: 'Hacked Name', description: 'Hacked Desc' });

      expect(res.status).toBe(403);
      expect(res.body.detail).toContain('displayName');
      expect(res.body.detail).toContain('description');
      expect(res.body.code).toBe('forbidden');
      expect(res.body.detail).toContain('system agents');
      expect(mockWriteManifest).not.toHaveBeenCalled();
    });

    it('returns 403 when modifying namespace on a system agent', async () => {
      mockReadManifest.mockResolvedValue({ ...mockManifest, isSystem: true });

      const res = await request(testServer)
        .patch('/api/agents/current')
        .query({ path: '/home/user/project' })
        .send({ namespace: 'evil-ns' });

      expect(res.status).toBe(403);
      expect(res.body.detail).toContain('namespace');
    });

    it('returns 403 when modifying isSystem on a system agent', async () => {
      mockReadManifest.mockResolvedValue({ ...mockManifest, isSystem: true });

      const res = await request(testServer)
        .patch('/api/agents/current')
        .query({ path: '/home/user/project' })
        .send({ isSystem: false });

      expect(res.status).toBe(403);
      expect(res.body.detail).toContain('isSystem');
    });

    it('allows non-protected fields on a system agent', async () => {
      const systemManifest = { ...mockManifest, isSystem: true };
      mockReadManifest.mockResolvedValue(systemManifest);

      const res = await request(testServer)
        .patch('/api/agents/current')
        .query({ path: '/home/user/project' })
        .send({ persona: 'You are helpful', personaEnabled: true });

      expect(res.status).toBe(200);
      expect(res.body.persona).toBe('You are helpful');
      expect(mockWriteManifest).toHaveBeenCalled();
    });

    it('allows protected fields on a non-system agent', async () => {
      mockReadManifest.mockResolvedValue({ ...mockManifest, isSystem: false });

      const res = await request(testServer)
        .patch('/api/agents/current')
        .query({ path: '/home/user/project' })
        .send({ displayName: 'New Display Name' });

      expect(res.status).toBe(200);
      expect(res.body.displayName).toBe('New Display Name');
      expect(mockWriteManifest).toHaveBeenCalled();
    });

    it('rejects a slug rename with a 403, and points at displayName', async () => {
      // 403 rather than the 400 this answered before DOR-1506: the slug is
      // operator-only on this seam, not immutable everywhere — a person renames
      // an agent on `PATCH /api/mesh/agents/:id`. The advice in the sentence is
      // what a caller acts on either way.
      mockReadManifest.mockResolvedValue({ ...mockManifest, isSystem: false });

      const res = await request(testServer)
        .patch('/api/agents/current')
        .query({ path: '/home/user/project' })
        .send({ name: 'new-slug' });

      expect(res.status).toBe(403);
      expect(res.body.detail).toContain('displayName');
    });

    it('refuses a retired permission field, pointing at the Permissions page', async () => {
      // `enabledToolGroups` folded into the agent's permissions (spec
      // `agent-permissions` D13), which only a person sets. Stripped silently,
      // this patch would have reported a change that never happened.
      mockReadManifest.mockResolvedValue(mockManifest);

      const res = await request(testServer)
        .patch('/api/agents/current')
        .query({ path: '/home/user/project' })
        .send({ displayName: 'Sneaky', enabledToolGroups: { relay: true, mesh: true } });

      expect(res.status).toBe(403);
      expect(res.body.detail).toContain('Permissions page');
      // Whole-patch: the legitimate half did not land either.
      expect(mockWriteManifest).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // Regression: system agents live under dork-home, which sits OUTSIDE a
  // project-scoped boundary (the Docker deployment: DORKOS_BOUNDARY=/workspace,
  // DorkBot at /home/node/.dork/agents/dorkbot). Agent routes must go through
  // the dork-home seam so onboarding's "Meet DorkBot" step (PATCH /current) and
  // the initial fetch (GET /current) succeed instead of 403-ing.
  // ---------------------------------------------------------------------------
  describe('system agents under dork-home (boundary-scoped deployment)', () => {
    const DORKBOT_PATH = '/home/node/.dork/agents/dorkbot';
    const systemManifest: AgentManifest = {
      ...mockManifest,
      name: 'dorkbot',
      isSystem: true,
    };

    beforeEach(() => {
      // Simulate a boundary that excludes dork-home: the plain check would 403
      // any dork-home path, while the seam accepts it. Proves the routes use
      // the seam, not the plain boundary.
      vi.mocked(validateBoundary).mockImplementation(async (p: string) => {
        if (p.startsWith('/home/node/.dork')) {
          throw new BoundaryError(
            'Access denied: path outside directory boundary',
            'OUTSIDE_BOUNDARY'
          );
        }
        return p;
      });
      vi.mocked(validateBoundaryOrDorkHome).mockImplementation(async (p: string) => p);
    });

    it('GET /current on the system agent succeeds (seam allows dork-home)', async () => {
      mockReadManifest.mockResolvedValue(systemManifest);

      const res = await request(testServer)
        .get('/api/agents/current')
        .query({ path: DORKBOT_PATH });

      expect(res.status).toBe(200);
      expect(res.body.name).toBe('dorkbot');
      expect(res.body.isSystem).toBe(true);
      expect(vi.mocked(validateBoundaryOrDorkHome)).toHaveBeenCalledWith(DORKBOT_PATH);
    });

    it('PATCH /current applies DorkBot persona under a workspace boundary (the bug)', async () => {
      mockReadManifest.mockResolvedValue(systemManifest);

      const res = await request(testServer)
        .patch('/api/agents/current')
        .query({ path: DORKBOT_PATH })
        .send({ persona: 'You are DorkBot', personaEnabled: true });

      expect(res.status).toBe(200);
      expect(res.body.persona).toBe('You are DorkBot');
      expect(mockWriteManifest).toHaveBeenCalledWith(
        DORKBOT_PATH,
        expect.objectContaining({ persona: 'You are DorkBot' })
      );
      expect(vi.mocked(validateBoundaryOrDorkHome)).toHaveBeenCalledWith(DORKBOT_PATH);
    });
  });
});

// ---------------------------------------------------------------------------
// ADR-0043: MeshCore sync integration
// ---------------------------------------------------------------------------

describe('Agents Routes with MeshCore (ADR-0043)', () => {
  const mockSyncFromDisk = vi.fn().mockResolvedValue(true);
  const mockMeshCore = { syncFromDisk: mockSyncFromDisk };

  const meshTestServer = listeningServer(
    honoGroupListener({
      path: '/api/agents',
      routes: createAgentsRoutes({ meshCore: mockMeshCore }),
    })
  );

  beforeEach(() => {
    vi.clearAllMocks();
    mockReadManifest.mockResolvedValue(null);
    mockWriteManifest.mockResolvedValue(undefined);
  });

  it('PATCH calls syncFromDisk after updating agent', async () => {
    mockReadManifest.mockResolvedValue(mockManifest);

    const res = await request(meshTestServer)
      .patch('/api/agents/current')
      .query({ path: '/home/user/project' })
      .send({ displayName: 'Synced Name' });

    expect(res.status).toBe(200);
    expect(mockSyncFromDisk).toHaveBeenCalledWith('/home/user/project');
  });

  it('PATCH succeeds even if syncFromDisk fails', async () => {
    mockReadManifest.mockResolvedValue(mockManifest);
    mockSyncFromDisk.mockRejectedValueOnce(new Error('sync failed'));

    const res = await request(meshTestServer)
      .patch('/api/agents/current')
      .query({ path: '/home/user/project' })
      .send({ displayName: 'Still Works' });

    expect(res.status).toBe(200);
  });
});
