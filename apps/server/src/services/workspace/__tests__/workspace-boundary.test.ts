import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os, { tmpdir } from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { it, expect, vi } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import type { Workspace } from '@dorkos/shared/workspace';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  initBoundary,
  validateBoundary,
  validateBoundaryOrDorkHome,
} from '../../../lib/boundary.js';
import files from '../../../routes/files.js';
import { directoryBrowseCapability } from '../../core/directory/directory-capabilities.js';
import { WorkspaceStore } from '../workspace-store.js';

it('keeps data private under a root boundary, except for currently registered ready checkouts', async () => {
  const base = await realpath(await mkdtemp(path.join(tmpdir(), 'workspace-boundary-')));
  const home = path.join(base, 'data');
  const agents = path.join(home, 'agents');
  const app = new Hono().route('/api/files', files);
  const read = (cwd: string, name = 'sample.png') =>
    app.request('/api/files/raw?' + new URLSearchParams({ cwd, path: name }));
  const browse = (dir: string) =>
    directoryBrowseCapability.invoke(
      { logger: noopLogger },
      directoryBrowseCapability.input.parse({ path: dir }),
      {}
    );
  const db = createTestDb();
  const store = new WorkspaceStore(db, path.join(home, 'workspaces'));
  const checkout = store.checkoutPath('project', 'notes');
  const file = path.join(checkout, 'sample.png');
  const manifest = store.manifestPath('project', 'notes');
  const workspace: Workspace = {
    id: 'sample',
    projectKey: 'project',
    key: 'notes',
    path: checkout,
    source: base,
    branch: 'notes',
    provider: 'worktree',
    status: 'ready',
    portBase: 4250,
    portBlockSize: 10,
    hostname: null,
    url: null,
    pinned: false,
    owner: null,
    createdAt: '2026-12-01',
    lastUsedAt: '2026-12-01',
  };
  const denied = { code: 'OUTSIDE_BOUNDARY' };
  vi.stubEnv('DORK_HOME', home);
  try {
    await mkdir(checkout, { recursive: true });
    await mkdir(agents);
    await mkdir(path.join(base, 'data-notes'));
    await writeFile(file, 'sample');
    await writeFile(path.join(base, 'sample.png'), 'project');
    await writeFile(path.join(home, 'sample.png'), 'private');
    await store.write(workspace);
    const root = path.parse(base).root;
    const implicit = vi.spyOn(os, 'homedir').mockReturnValue(root);
    try {
      await initBoundary();
      expect((await read(base)).status).toBe(403);
    } finally {
      implicit.mockRestore();
    }
    await initBoundary(root, (dir) => store.isReadyCheckout(dir));
    expect(await (await read(base)).text()).toBe('project');
    expect(await (await read(checkout)).text()).toBe('sample');
    expect((await read(home)).status).toBe(403);
    expect((await read(base, 'data/sample.png')).status).toBe(403);
    expect(await browse(base)).toMatchObject({
      parent: path.dirname(base),
      entries: [{ name: 'data-notes' }],
    });
    expect(await browse(checkout)).toMatchObject({ parent: null });
    // A narrower second check must remember the configured root.
    await expect(validateBoundary(manifest, base)).rejects.toMatchObject(denied);
    await expect(validateBoundary(agents, base)).rejects.toMatchObject(denied);
    expect(await validateBoundaryOrDorkHome(agents)).toBe(agents);
    await expect(validateBoundaryOrDorkHome(home, base)).rejects.toMatchObject(denied);
    store.removeRow(workspace.id);
    expect((await read(checkout)).status).toBe(403);
    await store.write({ ...workspace, status: 'removing' });
    await expect(validateBoundary(file, checkout)).rejects.toMatchObject(denied);
    await store.write(workspace);
    await rm(manifest);
    await expect(validateBoundary(file, checkout)).rejects.toMatchObject(denied);
    // A caller explicitly choosing a narrow boundary keeps its previous behavior.
    await initBoundary(base);
    expect(await browse(base)).toMatchObject({
      entries: [{ name: 'data' }, { name: 'data-notes' }],
    });
    await initBoundary(checkout);
    expect(await (await read(checkout)).text()).toBe('sample');
  } finally {
    db.$client.close();
    vi.unstubAllEnvs();
    await rm(base, { recursive: true, force: true });
  }
});
