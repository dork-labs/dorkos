/**
 * Route tests for /api/workspaces — thin handlers over the WorkspaceManager.
 * Locks the contract the browser test surfaced: a dirty refusal is a 200 with
 * `blocked: 'dirty'` in the body (so the client can escalate), NOT a 409 the
 * generic fetch layer would swallow into a opaque error.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
// Computer-side code reads agent facts through the port, wired as boot does.
import '../../services/core/agent-identity/__tests__/wire-test-facts.js';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { mkdtemp, rm, mkdir, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { RequestListener } from 'node:http';
import workspaceRoutes from '../workspaces.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { workspacesDomain } from '../../services/core/self-description/dorkos-registry.js';
import {
  setWorkspaceManager,
  setWorkspaceRoot,
  UnsafeWorkspaceSourceError,
} from '../../services/workspace/index.js';
import type { WorkspaceManager, Workspace } from '@dorkos/shared/workspace';

// The routes are served through the `/api` chain, whose host guard and session
// gate read the login setting: off, as on a fresh install.
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: vi.fn(() => undefined), set: vi.fn() },
}));

const fixtureTarget = swappableServer();

function mountWith(manager: Partial<WorkspaceManager>): RequestListener {
  setWorkspaceManager(manager as WorkspaceManager);
  // Every read and the pin are capabilities the mount serves ahead of the
  // hand routes, as the real app registers them; making and removing stay hand routes.
  return honoGroupListener([
    capabilityGroup(workspacesDomain),
    { path: '/api/workspaces', routes: workspaceRoutes },
  ]);
}

const sampleWorkspace: Workspace = {
  owner: null,
  id: 'w1',
  projectKey: 'core',
  key: 'DOR-84',
  path: '/root/core/DOR-84',
  source: '/repo',
  branch: 'dork/DOR-84',
  provider: 'worktree',
  status: 'ready',
  portBase: 4250,
  portBlockSize: 10,
  hostname: null,
  url: null,
  pinned: false,
  createdAt: '2026-06-16T00:00:00.000Z',
  lastUsedAt: '2026-06-16T00:00:00.000Z',
};

describe('workspaces routes', () => {
  it('GET / returns the workspace list', async () => {
    const app = mountWith({
      list: vi.fn().mockResolvedValue([{ ...sampleWorkspace, sessions: [] }]),
    });
    const res = await request(fixtureTarget.mount(app)).get('/api/workspaces');
    expect(res.status).toBe(200);
    expect(res.body.workspaces).toHaveLength(1);
  });

  it('GET / hides a person’s chats from an agent and shows the person every one', async () => {
    const sessions = [{ sessionId: 'private-chat', cwd: '/root/core/DOR-84', title: 'Mine' }];
    const app = mountWith({
      list: vi.fn().mockResolvedValue([{ ...sampleWorkspace, sessions }]),
    });
    const server = fixtureTarget.mount(app);
    const person = await request(server).get('/api/workspaces');
    expect(person.status).toBe(200);
    expect(person.body.workspaces[0].sessions).toEqual(sessions);

    // An unknown chat is private, so an agent learns neither its id nor its title.
    const agent = await request(server).get('/api/workspaces').set('X-DorkOS-Agent', 'x');
    expect(agent.status).toBe(200);
    expect(agent.body.workspaces[0].sessions).toEqual([]);
    expect(JSON.stringify(agent.body)).not.toContain('Mine');
  });

  it('POST /:id/pin is a person’s preference: an agent is refused person_only', async () => {
    const setPinned = vi.fn().mockResolvedValue({ ...sampleWorkspace, pinned: true });
    const server = fixtureTarget.mount(mountWith({ setPinned }));
    const agent = await request(server)
      .post('/api/workspaces/w1/pin')
      .set('X-DorkOS-Agent', 'x')
      .send({ pinned: true });
    expect(agent.status).toBe(403);
    expect(agent.body.code).toBe('person_only');
    expect(setPinned).not.toHaveBeenCalled();

    const person = await request(server).post('/api/workspaces/w1/pin').send({ pinned: true });
    expect(person.status).toBe(200);
    expect(person.body.pinned).toBe(true);
  });

  it('GET /lookup maps a nested path to its workspace', async () => {
    const app = mountWith({ resolveByPath: vi.fn().mockResolvedValue(sampleWorkspace) });
    const res = await request(fixtureTarget.mount(app))
      .get('/api/workspaces/lookup')
      .query({ path: '/root/core/DOR-84/x' });
    expect(res.status).toBe(200);
    expect(res.body.workspace.id).toBe('w1');
  });

  it('GET /:id answers the workspace to an agent too', async () => {
    const get = vi.fn(async (id: string) => (id === 'w1' ? sampleWorkspace : null));
    const server = fixtureTarget.mount(mountWith({ get }));
    const agent = await request(server).get('/api/workspaces/w1').set('X-DorkOS-Agent', 'x');
    expect(agent.status).toBe(200);
    expect(agent.body).toEqual(sampleWorkspace);
  });

  it('POST / answers 400 for a source git would misread (DOR-2326)', async () => {
    const app = mountWith({
      ensure: vi.fn().mockRejectedValue(new UnsafeWorkspaceSourceError('ext::sh')),
    });
    const res = await request(fixtureTarget.mount(app))
      .post('/api/workspaces')
      .send({ projectKey: 'core', key: 'k', source: 'ext::sh' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('invalid_request');
  });

  it('DELETE returns 200 + blocked:dirty for a dirty workspace (not 409)', async () => {
    const app = mountWith({
      remove: vi.fn().mockResolvedValue({
        removed: false,
        blocked: 'dirty',
        dirty: { dirty: true, uncommitted: [], untracked: ['scratch.txt'], unpushed: 0 },
      }),
    });
    const res = await request(fixtureTarget.mount(app)).delete('/api/workspaces/w1');
    expect(res.status).toBe(200);
    expect(res.body.removed).toBe(false);
    expect(res.body.blocked).toBe('dirty');
  });

  it('DELETE returns 404 when the workspace does not exist', async () => {
    const app = mountWith({ remove: vi.fn().mockResolvedValue({ removed: false }) });
    const res = await request(fixtureTarget.mount(app)).delete('/api/workspaces/missing');
    expect(res.status).toBe(404);
  });

  it('DELETE returns the result on a clean removal', async () => {
    const app = mountWith({ remove: vi.fn().mockResolvedValue({ removed: true }) });
    const res = await request(fixtureTarget.mount(app)).delete('/api/workspaces/w1');
    expect(res.status).toBe(200);
    expect(res.body.removed).toBe(true);
  });
});

/**
 * The adoption scan (DOR-1056). Driven against a real temp root, because the
 * route's job is to hand back what is genuinely on disk — and because `/disk-checkouts`
 * has to beat the `/:id` parameter route, which a mocked service could not show.
 */
describe('GET /api/workspaces/disk-checkouts', () => {
  let base: string;
  let root: string;

  beforeAll(async () => {
    base = await realpath(await mkdtemp(path.join(tmpdir(), 'ws-scan-route-')));
    root = path.join(base, 'workspaces');
    const source = path.join(base, 'source');
    await mkdir(path.join(root, 'core'), { recursive: true });
    await mkdir(source, { recursive: true });

    execFileSync('git', ['init', '-b', 'main', '.'], { cwd: source, stdio: 'pipe' });
    execFileSync('git', ['config', 'user.email', 't@example.com'], { cwd: source, stdio: 'pipe' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: source, stdio: 'pipe' });
    await writeFile(path.join(source, 'README.md'), '# s\n');
    execFileSync('git', ['add', '.'], { cwd: source, stdio: 'pipe' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: source, stdio: 'pipe' });
    execFileSync('git', ['worktree', 'add', path.join(root, 'core', 'DOR-1056'), '-b', 'scan'], {
      cwd: source,
      stdio: 'pipe',
    });
  }, 60_000);

  afterAll(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it('returns the checkouts found under the registered root', async () => {
    setWorkspaceRoot(root);
    const app = mountWith({});

    const res = await request(fixtureTarget.mount(app)).get('/api/workspaces/disk-checkouts');

    expect(res.status).toBe(200);
    expect(res.body.root).toBe(root);
    expect(res.body.worktrees).toHaveLength(1);
    expect(res.body.worktrees[0]).toMatchObject({
      name: 'DOR-1056',
      project: 'core',
      branch: 'scan',
      readable: true,
    });
    expect(res.body.nextCursor).toBeNull();
    const refused = await request(fixtureTarget.mount(app))
      .get('/api/workspaces/disk-checkouts')
      .query({ cursor: 'bm9wZQ' });
    expect(refused.status).toBe(400);
  });

  it('is not swallowed by the /:id route', async () => {
    setWorkspaceRoot(root);
    // `get` is what `/:id` would call. If `/disk-checkouts` were declared after it, the
    // literal path would be read as an id and this spy would fire.
    const get = vi.fn().mockResolvedValue(null);
    const app = mountWith({ get });

    const res = await request(fixtureTarget.mount(app)).get('/api/workspaces/disk-checkouts');

    expect(res.status).toBe(200);
    expect(get).not.toHaveBeenCalled();
  });
});
