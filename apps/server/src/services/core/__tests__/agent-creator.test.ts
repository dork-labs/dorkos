import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mock dependencies before importing ──────────────────────────────────────

const mockWriteManifest = vi.fn();
vi.mock('@dorkos/shared/manifest', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@dorkos/shared/manifest')>()),
  writeManifest: (...args: unknown[]) => mockWriteManifest(...args),
}));

// Spread over the original, the way the `trait-renderer` mock below does: the
// module also carries the character budgets `UpdateAgentConventionsSchema` is
// built from, and a mock that drops them leaves the schema with no maximum.
vi.mock('@dorkos/shared/convention-files', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@dorkos/shared/convention-files')>()),
  defaultSoulTemplate: vi.fn(() => '# SOUL'),
  defaultNopeTemplate: vi.fn(() => '# NOPE'),
  // Mirror the real signature: traits block + custom prose. Echo the prose so
  // tests can assert a seeded persona actually lands in SOUL.md.
  buildSoulContent: vi.fn((_traitBlock: string, prose: string) => `# SOUL\n${prose}`),
}));

const mockWriteConventionFile = vi.fn();
// The creator writes convention files only where absent (DOR-2245); the mock
// records those writes under the same spy the assertions below read.
vi.mock('@dorkos/shared/convention-files-io', () => ({
  writeConventionFileIfAbsent: async (...args: unknown[]) => {
    mockWriteConventionFile(...args);
    return true;
  },
}));

vi.mock('@dorkos/shared/trait-renderer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@dorkos/shared/trait-renderer')>()),
  renderTraits: vi.fn(() => ''),
}));

vi.mock('@dorkos/shared/dorkbot-templates', () => ({
  DORKBOT_OFF_MESSAGE: 'DorkBot is off on this server.',
  dorkbotClaudeMdTemplate: vi.fn(() => '# DorkBot'),
}));

const mockScaffoldInstructions = vi.fn(() => ({ created: [], skipped: [], createdDirs: [] }));
vi.mock('@dorkos/harness', () => ({
  scaffoldInstructions: (...args: unknown[]) => mockScaffoldInstructions(...args),
}));

const mockSeedOperatingSkills = vi.fn(() =>
  Promise.resolve({ skillsDir: '/skills', outcomes: [], createdDirs: [] })
);
vi.mock('@dorkos/operating-skills', () => ({
  seedOperatingSkills: (...args: unknown[]) => mockSeedOperatingSkills(...args),
}));

// Stubbed here so this suite stays a pure unit test of the creation pipeline —
// the projection's own behavior, and the real symlinks it makes, are covered by
// `services/harness/__tests__/project-agent-workspace.test.ts` and the
// real-filesystem creation test in `agent-creator-rollback.test.ts`.
const mockProjectAgentWorkspace = vi.fn(() => ({
  status: 'projected' as const,
  applied: 5,
  conflicts: 0,
  scaffoldedManifest: true,
}));
vi.mock('../../harness/project-agent-workspace.js', () => ({
  projectAgentWorkspace: (...args: unknown[]) => mockProjectAgentWorkspace(...args),
}));

vi.mock('../../../lib/boundary.js', () => ({
  validateBoundary: vi.fn(),
  validateBoundaryOrDorkHome: vi.fn(async (p: string) => p),
  resolveAgentsRoot: vi.fn(async () => '/mock-data/agents'),
  resolveCanonicalPath: vi.fn(async (p: string) => (p === '~' ? '/mock-home' : p)),
  expandTilde: vi.fn((p: string) => p.replace(/^~/, '/home/test')),
  BoundaryError: class BoundaryError extends Error {
    code = 'BOUNDARY_VIOLATION';
  },
}));

vi.mock('../../../lib/logger.js', () => ({
  logger: { debug: vi.fn(), warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

vi.mock('../config-manager.js', () => ({
  configManager: {
    get: vi.fn(() => ({ defaultDirectory: '/home/test/.dork/agents', defaultAgent: 'dorkbot' })),
    set: vi.fn(),
  },
}));

const mockMkdir = vi.fn();
const mockStat = vi.fn();
const mockLstat = vi.fn();
const mockRm = vi.fn();
const mockUnlink = vi.fn();
const mockRmdir = vi.fn();
const mockWriteFile = vi.fn();
const mockReadFile = vi.fn();

vi.mock('fs/promises', () => ({
  default: {
    mkdir: (...args: unknown[]) => mockMkdir(...args),
    stat: (...args: unknown[]) => mockStat(...args),
    lstat: (...args: unknown[]) => mockLstat(...args),
    rm: (...args: unknown[]) => mockRm(...args),
    unlink: (...args: unknown[]) => mockUnlink(...args),
    rmdir: (...args: unknown[]) => mockRmdir(...args),
    writeFile: (...args: unknown[]) => mockWriteFile(...args),
    readFile: (...args: unknown[]) => mockReadFile(...args),
  },
}));

import { createAgentWorkspace, AgentCreationError } from '../agent-creator.js';
import { runWithAuditActor } from '../../record/audit/audit-context.js';
import { seedAgentFace, AGENT_COLOR_PRESETS, AGENT_EMOJI_SET } from '@dorkos/shared/agent-face';
import type { AgentManifest } from '@dorkos/shared/mesh-schemas';

// ── Helpers ─────────────────────────────────────────────────────────────────

function enoent(): NodeJS.ErrnoException {
  return Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
}

function eacces(): NodeJS.ErrnoException {
  return Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
}

const mockMeshCore = { syncFromDisk: vi.fn().mockResolvedValue(true) };

describe('createAgentWorkspace', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default: directory does not exist
    mockStat.mockRejectedValue(enoent());
    // Default: nothing is at any path the scaffold is about to write
    mockLstat.mockRejectedValue(enoent());
    mockMkdir.mockResolvedValue(undefined);
    mockWriteManifest.mockResolvedValue(undefined);
    mockWriteFile.mockResolvedValue(undefined);
    mockReadFile.mockRejectedValue(enoent());
  });

  // ── New directory (happy path) ──────────────────────────────────────────

  it('creates agent in a new directory', async () => {
    const result = await createAgentWorkspace({ name: 'my-agent' }, mockMeshCore);

    expect(result.manifest.name).toBe('my-agent');
    expect(result.path).toContain('my-agent');
    // Should create parent (recursive) + agent dir + .dork/
    expect(mockMkdir).toHaveBeenCalledTimes(3);
  });

  // ── Who created it (spec `heartbeats` §4.1, DOR-2788) ───────────────────

  it('records the calling agent as createdBy when an agent creates one', async () => {
    // `create_agent` runs inside the calling agent's audit scope, so the new
    // agent reports to its creator by default (canon §9.2, rule 5).
    const result = await runWithAuditActor(
      { actor: { accountId: '01CREATORAGENT', kind: 'agent', name: 'Juno' }, surface: 'mcp' },
      () => createAgentWorkspace({ name: 'my-agent' }, mockMeshCore)
    );
    expect(result.manifest.createdBy).toBe('01CREATORAGENT');
    expect(mockWriteManifest).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ createdBy: '01CREATORAGENT' })
    );
  });

  it('records the person at the app as createdBy', async () => {
    const result = await runWithAuditActor(
      { actor: { accountId: 'install:abc', kind: 'person', name: 'Owner' }, surface: 'app' },
      () => createAgentWorkspace({ name: 'my-agent' }, mockMeshCore)
    );
    expect(result.manifest.createdBy).toBe('install:abc');
  });

  it('writes no createdBy when nobody can be named', async () => {
    const result = await createAgentWorkspace({ name: 'my-agent' }, mockMeshCore);
    expect(result.manifest).not.toHaveProperty('createdBy');
  });

  // ── Cross-harness instruction scaffolding (DOR-142) ─────────────────────

  it('scaffolds cross-harness instructions for every (blank) agent', async () => {
    const result = await createAgentWorkspace({ name: 'my-agent' }, mockMeshCore);

    // Wired for all agents now, not just DorkBot — scaffolded into the workspace
    // root with a fillable default AGENTS.md body (not the DorkBot template).
    expect(mockScaffoldInstructions).toHaveBeenCalledTimes(1);
    const [rootDir, opts] = mockScaffoldInstructions.mock.calls[0] as [
      string,
      { agentsBody: string },
    ];
    expect(rootDir).toBe(result.path);
    expect(opts.agentsBody).toContain('my-agent');
    expect(opts.agentsBody).not.toBe('# DorkBot');
  });

  it('seeds the Operating DorkOS skill pack into the new workspace', async () => {
    const result = await createAgentWorkspace({ name: 'my-agent' }, mockMeshCore);

    expect(mockSeedOperatingSkills).toHaveBeenCalledTimes(1);
    expect(mockSeedOperatingSkills).toHaveBeenCalledWith(result.path);
  });

  it('projects the seeded skills to the new workspace harnesses (DOR-659)', async () => {
    const result = await createAgentWorkspace({ name: 'my-agent' }, mockMeshCore);

    expect(mockProjectAgentWorkspace).toHaveBeenCalledTimes(1);
    expect(mockProjectAgentWorkspace).toHaveBeenCalledWith(result.path);
  });

  it('uses the DorkBot template as the canonical body for DorkBot', async () => {
    await createAgentWorkspace({ name: 'dorkbot' }, mockMeshCore);

    const [, opts] = mockScaffoldInstructions.mock.calls[0] as [string, { agentsBody: string }];
    expect(opts.agentsBody).toBe('# DorkBot');
  });

  // ── Existing directory without .dork/ ───────────────────────────────────

  it('allows creation in an existing directory without .dork/', async () => {
    // First stat: directory exists. Second stat: .dork/ does not exist.
    mockStat
      .mockResolvedValueOnce({ isDirectory: () => true })
      .mockRejectedValueOnce(enoent())
      // Third stat: for maybeSetDefaultAgent check
      .mockRejectedValueOnce(enoent());

    const result = await createAgentWorkspace({ name: 'existing-dir' }, mockMeshCore);

    expect(result.manifest.name).toBe('existing-dir');
    // Should NOT create the agent directory itself (it already exists)
    // Should only create .dork/ inside it
    const mkdirCalls = mockMkdir.mock.calls.map((c) => c[0]);
    expect(mkdirCalls).not.toContain(expect.stringContaining('/existing-dir'));
    // .dork/ should be created
    expect(mkdirCalls).toContainEqual(expect.stringContaining('.dork'));
  });

  // ── Existing directory WITH .dork/ ──────────────────────────────────────

  it('rejects existing directory that already contains .dork/', async () => {
    // Both directory and .dork/ exist
    mockStat.mockResolvedValue({ isDirectory: () => true });

    await expect(createAgentWorkspace({ name: 'taken-agent' })).rejects.toThrow(AgentCreationError);

    try {
      await createAgentWorkspace({ name: 'taken-agent' });
    } catch (err) {
      const e = err as AgentCreationError;
      expect(e.code).toBe('COLLISION');
      expect(e.statusCode).toBe(409);
      expect(e.message).toContain('DorkOS project');
    }
  });

  // ── Template + existing directory ───────────────────────────────────────

  it('rejects template with existing directory', async () => {
    // Directory exists, no .dork/
    mockStat.mockResolvedValueOnce({ isDirectory: () => true }).mockRejectedValueOnce(enoent());

    await expect(
      createAgentWorkspace({ name: 'tpl-agent', template: 'https://github.com/example/tpl' })
    ).rejects.toThrow(AgentCreationError);

    // Reset mocks for the assertion
    mockStat.mockResolvedValueOnce({ isDirectory: () => true }).mockRejectedValueOnce(enoent());

    try {
      await createAgentWorkspace({ name: 'tpl-agent', template: 'https://github.com/example/tpl' });
    } catch (err) {
      const e = err as AgentCreationError;
      expect(e.code).toBe('COLLISION');
      expect(e.message).toContain('template');
    }
  });

  // ── Validation ──────────────────────────────────────────────────────────

  it('rejects invalid agent name', async () => {
    await expect(createAgentWorkspace({ name: 'INVALID NAME!' })).rejects.toThrow(
      AgentCreationError
    );

    try {
      await createAgentWorkspace({ name: 'INVALID NAME!' });
    } catch (err) {
      expect((err as AgentCreationError).code).toBe('VALIDATION');
    }
  });

  it('rejects empty name', async () => {
    await expect(createAgentWorkspace({ name: '' })).rejects.toThrow(AgentCreationError);
  });

  // ── Permission errors bubble up ────────────────────────────────────────

  it('throws on permission errors when checking directory', async () => {
    mockStat.mockRejectedValue(eacces());

    await expect(createAgentWorkspace({ name: 'perm-agent' })).rejects.toThrow('EACCES');
  });

  // ── skipTemplateDownload mode ───────────────────────────────────────────

  it('skips collision check when skipTemplateDownload is true', async () => {
    // Directory exists — should not matter with skipTemplateDownload
    mockStat
      .mockResolvedValueOnce({ isDirectory: () => true }) // for maybeSetDefaultAgent
      .mockRejectedValueOnce(enoent());

    const result = await createAgentWorkspace(
      { name: 'marketplace-agent', skipTemplateDownload: true },
      mockMeshCore
    );

    expect(result.manifest.name).toBe('marketplace-agent');
    // stat should NOT be called for collision check (only for maybeSetDefaultAgent)
  });

  // ── Seeded persona / capabilities / runtime (agent-creation redesign) ────

  it('writes a seeded persona into SOUL.md as custom prose', async () => {
    await createAgentWorkspace(
      { name: 'linear-keeper', persona: 'I keep your Linear board tidy.' },
      mockMeshCore
    );

    const soulCall = mockWriteConventionFile.mock.calls.find((c) => c[1] === 'SOUL.md');
    expect(soulCall).toBeDefined();
    expect(soulCall?.[2]).toContain('I keep your Linear board tidy.');
  });

  it('falls back to the default SOUL template when no persona is seeded', async () => {
    await createAgentWorkspace({ name: 'plain-soul' }, mockMeshCore);

    const soulCall = mockWriteConventionFile.mock.calls.find((c) => c[1] === 'SOUL.md');
    // The default-template mock returns a bare '# SOUL' (no echoed prose).
    expect(soulCall?.[2]).toBe('# SOUL');
  });

  it('passes seeded capabilities through to the manifest', async () => {
    const result = await createAgentWorkspace(
      { name: 'cap-agent', capabilities: ['linear', 'triage'] },
      mockMeshCore
    );

    expect(result.manifest.capabilities).toEqual(['linear', 'triage']);
  });

  it('defaults capabilities to an empty list when unset', async () => {
    const result = await createAgentWorkspace({ name: 'plain-agent' }, mockMeshCore);

    expect(result.manifest.capabilities).toEqual([]);
  });

  it('respects a seeded runtime on the manifest', async () => {
    const result = await createAgentWorkspace(
      { name: 'codex-agent', runtime: 'codex' },
      mockMeshCore
    );

    expect(result.manifest.runtime).toBe('codex');
  });

  it('persists a chosen emoji face on the manifest', async () => {
    const result = await createAgentWorkspace({ name: 'faced-agent', icon: '🦊' }, mockMeshCore);

    expect(result.manifest.icon).toBe('🦊');
  });

  it('persists a chosen colour on the manifest', async () => {
    const result = await createAgentWorkspace(
      { name: 'painted-agent', color: '#123456' },
      mockMeshCore
    );

    expect(result.manifest.color).toBe('#123456');
  });

  it('seeds a face from the curated sets when none is chosen (DOR-949)', async () => {
    const result = await createAgentWorkspace({ name: 'unfaced-agent' }, mockMeshCore);

    expect(AGENT_COLOR_PRESETS.map((preset) => preset.hex)).toContain(result.manifest.color);
    expect(AGENT_EMOJI_SET).toContain(result.manifest.icon);
    // The seed is a pure function of the agent's own id, so the manifest that
    // reaches disk is the one a later reader can reproduce.
    expect({ color: result.manifest.color, icon: result.manifest.icon }).toEqual(
      seedAgentFace(result.manifest.id)
    );
  });

  // The API takes a raw body, so `{"icon": ""}` is a shape a caller can really
  // send. It must not read as "I chose this face" — that would suppress the
  // seed and create an agent with a blank avatar. Refused at the schema, where
  // the caller still has somebody to be told.
  it.each([
    { field: 'icon', body: { name: 'blank-face', icon: '' } },
    { field: 'color', body: { name: 'blank-face', color: '' } },
  ])('refuses an empty $field rather than creating a faceless agent', async ({ body }) => {
    await expect(createAgentWorkspace(body, mockMeshCore)).rejects.toThrow(AgentCreationError);
    expect(mockWriteManifest).not.toHaveBeenCalled();
  });

  it('seeds only the half the caller left out', async () => {
    const result = await createAgentWorkspace({ name: 'half-faced', icon: '🦊' }, mockMeshCore);

    expect(result.manifest.icon).toBe('🦊');
    expect(AGENT_COLOR_PRESETS.map((preset) => preset.hex)).toContain(result.manifest.color);
  });

  // The response is not the artifact: `agent.json` is the source of truth every
  // other reader resolves a face from (ADR-0043), so the assertion is against
  // what reached `writeManifest`, not against the object handed back.
  it('writes the seeded face to agent.json', async () => {
    const result = await createAgentWorkspace({ name: 'written-face' }, mockMeshCore);

    const written = mockWriteManifest.mock.calls.at(-1)?.[1] as AgentManifest;
    expect({ color: written.color, icon: written.icon }).toEqual(seedAgentFace(result.manifest.id));
  });

  it('records a model and an effort chosen at creation', async () => {
    const result = await createAgentWorkspace(
      { name: 'picky-agent', model: 'sonnet', effort: 'low' },
      mockMeshCore
    );

    expect(result.manifest.model).toBe('sonnet');
    expect(result.manifest.effort).toBe('low');
  });

  it('leaves both off the manifest when neither is chosen, so the agent inherits', async () => {
    // Writing today's resolved default here instead would freeze it into every
    // agent ever created — an absent key is what "inherits" means on disk.
    const result = await createAgentWorkspace({ name: 'ordinary-agent' }, mockMeshCore);

    expect(result.manifest.model).toBeUndefined();
    expect(result.manifest.effort).toBeUndefined();
  });

  it('rejects a persona over the 4000-char bound', async () => {
    await expect(
      createAgentWorkspace({ name: 'too-much', persona: 'x'.repeat(4001) })
    ).rejects.toThrow(AgentCreationError);

    try {
      await createAgentWorkspace({ name: 'too-much', persona: 'x'.repeat(4001) });
    } catch (err) {
      expect((err as AgentCreationError).code).toBe('VALIDATION');
    }
  });
});
