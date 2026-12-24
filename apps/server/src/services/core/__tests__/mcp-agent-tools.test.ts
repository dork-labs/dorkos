import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AgentToolDeps } from '../agent-tool-kit/agent-tool-kit.js';

// ── Mock all dependencies before importing the handler ────────────────────────

const mockWriteManifest = vi.fn();
vi.mock('@dorkos/shared/manifest', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@dorkos/shared/manifest')>()),
  readManifest: vi.fn(),
  writeManifest: (...args: unknown[]) => mockWriteManifest(...args),
}));

// Spread over the original, the way the `trait-renderer` mock below does: the
// module also carries the character budgets `UpdateAgentConventionsSchema` is
// built from, and a mock that drops them leaves the schema with no maximum.
vi.mock('@dorkos/shared/convention-files', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@dorkos/shared/convention-files')>()),
  defaultSoulTemplate: vi.fn(() => '# SOUL'),
  defaultNopeTemplate: vi.fn(() => '# NOPE'),
  buildSoulContent: vi.fn(() => '# SOUL'),
}));

vi.mock('@dorkos/shared/convention-files-io', () => ({
  writeConventionFile: vi.fn(),
  writeConventionFileIfAbsent: vi.fn(async () => true),
  readConventionFile: vi.fn(),
}));

vi.mock('@dorkos/shared/trait-renderer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@dorkos/shared/trait-renderer')>()),
  renderTraits: vi.fn(() => ''),
}));

vi.mock('@dorkos/shared/dorkbot-templates', () => ({
  DORKBOT_OFF_MESSAGE: 'DorkBot is off on this server.',
  dorkbotClaudeMdTemplate: vi.fn(() => '# DorkBot'),
}));

vi.mock('../../../lib/boundary.js', () => ({
  validateBoundary: vi.fn(),
  validateBoundaryOrDorkHome: vi.fn(async (p: string) => p),
  resolveAgentsRoot: vi.fn(async () => '/mock-data/agents'),
  resolveCanonicalPath: vi.fn(async (p: string) => (p === '~' ? '/mock-home' : p)),
  expandTilde: vi.fn((p: string) => p),
  BoundaryError: class BoundaryError extends Error {
    code = 'BOUNDARY_VIOLATION';
  },
}));

vi.mock('../../../lib/logger.js', () => ({
  logger: { debug: vi.fn(), warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

vi.mock('../config-manager.js', () => ({
  configManager: {
    get: vi.fn(() => ({ defaultDirectory: '/tmp/agents', defaultAgent: 'dorkbot' })),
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

vi.mock('fs/promises', () => ({
  default: {
    mkdir: (...args: unknown[]) => mockMkdir(...args),
    stat: (...args: unknown[]) => mockStat(...args),
    lstat: (...args: unknown[]) => mockLstat(...args),
    rm: (...args: unknown[]) => mockRm(...args),
    unlink: (...args: unknown[]) => mockUnlink(...args),
    rmdir: (...args: unknown[]) => mockRmdir(...args),
    writeFile: (...args: unknown[]) => mockWriteFile(...args),
  },
}));

import { createCreateAgentHandler } from '../operator/agent-tools/create-agent-tool.js';
import { createCoreToolReach } from '../../../startup/agent-tool-reach/core-tool-reach.js';
import { UNFIT_AGENT_FOLDER_MESSAGE } from '../../../lib/fs/agent-folder.js';

function createMockDeps(): AgentToolDeps {
  return {
    transcriptReader: {} as AgentToolDeps['transcriptReader'],
    defaultCwd: '/test',
    dorkHome: '/tmp/dorkos-test-home',
    coreReach: createCoreToolReach(),
    meshCore: {
      syncFromDisk: vi.fn().mockResolvedValue(true),
    } as unknown as AgentToolDeps['meshCore'],
  };
}

describe('create_agent MCP tool', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default: directory does not exist (ENOENT)
    mockStat.mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
    // Default: nothing is at any path the scaffold is about to write
    mockLstat.mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
    mockMkdir.mockResolvedValue(undefined);
    mockWriteManifest.mockResolvedValue(undefined);
    mockWriteFile.mockResolvedValue(undefined);
  });

  it('creates agent and returns manifest JSON on valid name', async () => {
    const deps = createMockDeps();
    const handler = createCreateAgentHandler(deps);

    const result = await handler({ name: 'my-agent' });

    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.name).toBe('my-agent');
    expect(parsed.id).toBeDefined();
    expect(parsed.runtime).toBe('claude-code');
    expect(parsed.registeredAt).toBeDefined();
  });

  it('returns isError true for invalid name (not kebab-case)', async () => {
    const deps = createMockDeps();
    const handler = createCreateAgentHandler(deps);

    const result = await handler({ name: 'My Agent!' });

    expect(result.isError).toBe(true);
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.error).toBeDefined();
    expect(parsed.code).toBe('VALIDATION');
  });

  it('returns isError true when name is empty string', async () => {
    const deps = createMockDeps();
    const handler = createCreateAgentHandler(deps);

    // Empty string fails the kebab-case regex
    const result = await handler({ name: '' });

    expect(result.isError).toBe(true);
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.error).toBeDefined();
  });

  it('refuses the data folder as an agent folder, saying why (DOR-4102)', async () => {
    const deps = createMockDeps();
    const result = await createCreateAgentHandler(deps)({ name: 'squat', directory: '/mock-data' });

    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text)).toEqual({
      error: UNFIT_AGENT_FOLDER_MESSAGE,
      code: 'VALIDATION',
    });
    expect(mockMkdir).not.toHaveBeenCalled();
    expect(deps.meshCore!.syncFromDisk).not.toHaveBeenCalled();
  });

  it('passes optional description and runtime through to manifest', async () => {
    const deps = createMockDeps();
    const handler = createCreateAgentHandler(deps);

    const result = await handler({
      name: 'test-bot',
      description: 'A test bot',
      runtime: 'cursor',
    });

    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.description).toBe('A test bot');
    expect(parsed.runtime).toBe('cursor');
  });

  it('returns isError true when directory already contains a DorkOS project', async () => {
    // Both directory and .dork/ exist — existing project
    mockStat.mockResolvedValue({ isDirectory: () => true });

    const deps = createMockDeps();
    const handler = createCreateAgentHandler(deps);

    const result = await handler({ name: 'existing-agent' });

    expect(result.isError).toBe(true);
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.error).toContain('DorkOS project');
    expect(parsed.code).toBe('COLLISION');
  });

  it('allows creation in an existing directory without .dork/', async () => {
    // Directory exists but .dork/ does not
    mockStat
      .mockResolvedValueOnce({ isDirectory: () => true }) // resolvedPath exists
      .mockRejectedValueOnce(Object.assign(new Error('ENOENT'), { code: 'ENOENT' })); // .dork/ missing

    const deps = createMockDeps();
    const handler = createCreateAgentHandler(deps);

    const result = await handler({ name: 'existing-dir-agent' });

    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.name).toBe('existing-dir-agent');
    // Should NOT call mkdir for the agent directory (it already exists)
    expect(mockMkdir).not.toHaveBeenCalledWith('/tmp/agents/existing-dir-agent');
  });

  it('syncs to mesh after successful creation', async () => {
    const deps = createMockDeps();
    const handler = createCreateAgentHandler(deps);

    await handler({ name: 'sync-agent' });

    expect(deps.meshCore!.syncFromDisk).toHaveBeenCalled();
  });
});
