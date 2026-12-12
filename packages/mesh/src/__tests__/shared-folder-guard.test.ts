/**
 * A folder every agent shares never registers, whichever door its manifest
 * comes in by (DOR-4102). The home folder's manifest sits at
 * `~/.dork/agent.json`, inside the data folder, and the data folder's own at
 * `<data>/.dork/agent.json`; a scan or a sync walking past either must skip it.
 *
 * Driven through the real `MeshCore` over real directories. The host's check
 * is a plain list here: what it counts as shared is the server's business.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { Db } from '@dorkos/db';
import type { AgentManifest } from '@dorkos/shared/mesh-schemas';
import { MeshCore } from '../mesh-core.js';
import { SharedAgentFolderError } from '../folder-guards.js';
import { writeManifest } from '../manifest.js';

let db: Db;
let home: string;
let data: string;
let project: string;

beforeEach(async () => {
  db = createTestDb();
  home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'shared-folder-guard-')));
  data = path.join(home, '.dork');
  project = path.join(home, 'projects', 'app');
  await seed(home, manifest('01H0ME00000000000000000000', 'home-squat'));
  await seed(data, manifest('01DATA00000000000000000000', 'data-squat'));
  await seed(project, manifest('01PR0JECT00000000000000000', 'app'));
});

afterEach(async () => {
  await fs.rm(home, { recursive: true, force: true });
});

function manifest(id: string, name: string): AgentManifest {
  return {
    id,
    name,
    description: '',
    runtime: 'claude-code',
    capabilities: [],
    behavior: { responseMode: 'always' },
    registeredAt: '2026-12-11T00:00:00.000Z',
    registeredBy: 'test',
    personaEnabled: true,
    mcpServers: [],
    workspace: { mode: 'home' },
  };
}

async function seed(dir: string, m: AgentManifest): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
  await writeManifest(dir, m);
}

function meshWith(isSharedFolder: (p: string) => boolean | Promise<boolean>): MeshCore {
  return new MeshCore({ db, defaultScanRoot: home, isSharedFolder });
}

const sharedList = (p: string) => [home, data].includes(path.resolve(p));

describe('a folder every agent shares never registers an agent', () => {
  it('is skipped by a scan, which still imports the project beside it', async () => {
    const mesh = meshWith(sharedList);
    for await (const _ of mesh.discover([home])) void _;

    expect(mesh.listWithPaths().map((a) => a.projectPath)).toEqual([project]);
    mesh.close();
  });

  it('is skipped by a sync, and refused by a register that would adopt it', async () => {
    const mesh = meshWith(sharedList);

    expect(await mesh.syncFromDisk(home)).toBe('shared-folder');
    expect(await mesh.syncFromDisk(data)).toBe('shared-folder');
    await expect(mesh.registerByPath(home, {})).rejects.toBeInstanceOf(SharedAgentFolderError);
    expect(await mesh.syncFromDisk(project)).toBe('synced');

    expect(mesh.listWithPaths().map((a) => a.projectPath)).toEqual([project]);
    mesh.close();
  });

  it('counts a check that fails as shared', async () => {
    const mesh = meshWith(() => {
      throw new Error('cannot tell');
    });

    expect(await mesh.syncFromDisk(project)).toBe('shared-folder');
    expect(mesh.listWithPaths()).toEqual([]);
    mesh.close();
  });
});
