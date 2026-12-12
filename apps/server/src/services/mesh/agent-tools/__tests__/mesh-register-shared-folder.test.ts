/**
 * `mesh_register` refuses a folder every agent's instructions share (DOR-4102),
 * on real folders and the real boundary: the guard is a path rule, and a mocked
 * boundary would answer it for us.
 *
 * @module services/mesh/agent-tools/__tests__/mesh-register-shared-folder
 */
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { AgentToolDeps } from '../../../core/agent-tool-kit/agent-tool-kit.js';
import { initBoundary } from '../../../../lib/boundary.js';
import { createMeshRegisterHandler } from '../mesh-tools.js';
import { createMeshToolReach } from '../../../../startup/agent-tool-reach/mesh-tool-reach.js';

let tmpRoot: string;
let HOME: string;
let DATA: string;

beforeAll(async () => {
  tmpRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'dor4102-mcp-')));
  HOME = path.join(tmpRoot, 'home');
  DATA = path.join(HOME, '.dork');
  await fs.mkdir(path.join(DATA, 'agents'), { recursive: true });
  await fs.symlink(DATA, path.join(HOME, 'data-link'));
  vi.stubEnv('HOME', HOME);
  vi.stubEnv('DORK_HOME', DATA);
  await initBoundary(HOME);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await fs.rm(tmpRoot, { recursive: true, force: true });
});

describe('mesh_register', () => {
  it.each([
    ['the data folder', () => DATA],
    ['the bare agents folder', () => path.join(DATA, 'agents')],
    ['the home folder', () => '~'],
    ['a symlink to the data folder', () => path.join(HOME, 'data-link')],
  ])('refuses %s, saying why, and registers nothing', async (_label, folder) => {
    const registerByPath = vi.fn();
    const deps = {
      defaultCwd: HOME,
      dorkHome: DATA,
      meshReach: createMeshToolReach(),
      meshCore: { registerByPath },
    } as unknown as AgentToolDeps;

    const result = await createMeshRegisterHandler(deps)({
      path: folder(),
      name: 'squatter',
      runtime: 'claude-code',
    });

    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text)).toMatchObject({
      code: 'UNFIT_AGENT_FOLDER',
      error: expect.stringContaining('Every agent shares that folder'),
    });
    expect(registerByPath).not.toHaveBeenCalled();
  });
});
