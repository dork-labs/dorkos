/**
 * `GET /api/projects` and `GET /api/projects/lookup` (spec `flow-multiproject`
 * §6.1), over the real boundary check and real git repositories.
 */
import { INVALID_CURSOR_DETAIL } from '@dorkos/shared/paging';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { listeningServer } from '@dorkos/test-utils/listening-server';
import { getRequestListener } from '@hono/node-server';
import { Hono } from 'hono';
import {
  ProjectListResponseSchema,
  ProjectResolveResponseSchema,
} from '@dorkos/shared/project-schemas';

import { initBoundary } from '../../lib/boundary.js';
import projectRoutes from '../projects.js';
import type { ApiEnv } from '../../http/api-chain.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { projectsDomain } from '../../services/projects/project-capabilities.js';
import { ProjectRegistry } from '../../services/projects/project-registry.js';

const auth = vi.hoisted(() => ({ enabled: false }));

vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: (key: string) => (key === 'auth' ? { enabled: auth.enabled } : undefined) },
}));

vi.mock('../../lib/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() },
}));

let base: string;
let inside: string;
let worktree: string;
let outside: string;
let worktreeOfOutside: string;
let fakeGitFile: string;

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

// The list is a capability the mount serves (DOR-4978), mounted first as the app does.
const server = listeningServer(
  honoGroupListener([
    capabilityGroup(projectsDomain),
    { path: '/api/projects', routes: projectRoutes },
  ])
);
/**
 * The routes with no `/api` chain in front. Two of the route's own bars sit
 * behind a chain step that refuses first (CORS for a foreign `Origin`, the
 * session gate for a request with no credential under login), so they are
 * defense in depth, and this is the only way to show they still hold.
 */
const bareServer = listeningServer(
  getRequestListener(new Hono<ApiEnv>().route('/api/projects', projectRoutes).fetch, {
    overrideGlobalObjects: false,
  })
);

beforeAll(async () => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), 'projects-route-')));
  const home = path.join(base, 'home');
  inside = path.join(home, 'dev', 'dorkos');
  mkdirSync(inside, { recursive: true });
  git(inside, 'init', '-q', '-b', 'main');
  git(
    inside,
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@t',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'i'
  );
  worktree = path.join(home, '.dork', 'workspaces', 'dorkos', 'dor-1');
  mkdirSync(path.dirname(worktree), { recursive: true });
  git(inside, 'worktree', 'add', '-q', '-b', 'dor-1', worktree);
  outside = path.join(base, 'elsewhere');
  mkdirSync(outside, { recursive: true });
  git(outside, 'init', '-q', '-b', 'main');
  git(
    outside,
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@t',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'i'
  );
  // Two ways a folder INSIDE the boundary can belong to a repository OUTSIDE it:
  // a linked worktree of the outside repository...
  worktreeOfOutside = path.join(home, 'wt-of-outside');
  git(outside, 'worktree', 'add', '-q', '-b', 'escape', worktreeOfOutside);
  // ...and a `.git` FILE pointing at the outside repository's git dir.
  fakeGitFile = path.join(home, 'fake');
  mkdirSync(fakeGitFile, { recursive: true });
  writeFileSync(path.join(fakeGitFile, '.git'), `gitdir: ${path.join(outside, '.git')}\n`);
  await initBoundary(home);
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

describe('GET /api/projects/lookup', () => {
  it('maps a worktree to its main checkout', async () => {
    const res = await request(server).get('/api/projects/lookup').query({ cwd: worktree });
    expect(res.status).toBe(200);
    expect(ProjectResolveResponseSchema.parse(res.body)).toEqual({
      project: { root: inside, name: 'dorkos' },
    });
  });

  it('answers null for a folder in no repository', async () => {
    const plain = path.join(base, 'home', 'plain');
    mkdirSync(plain, { recursive: true });
    const res = await request(server).get('/api/projects/lookup').query({ cwd: plain });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ project: null });
  });

  it('refuses a folder outside the directory boundary with 403', async () => {
    const res = await request(server).get('/api/projects/lookup').query({ cwd: outside });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('outside_boundary');
  });

  it('refuses a caller that names itself an agent with 403, and records nothing', async () => {
    const res = await request(server)
      .get('/api/projects/lookup')
      .set('x-dorkos-agent', 'agent-token-abc')
      .query({ cwd: worktree });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('person_only');
    expect(res.body).not.toHaveProperty('project');
  });

  it('refuses a request from another site with 403', async () => {
    const res = await request(bareServer)
      .get('/api/projects/lookup')
      .set('origin', 'https://evil.example')
      .query({ cwd: worktree });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('person_only');
    expect(res.headers['content-type']).toContain('application/problem+json');
    // A fixed sentence: the page's own origin is never repeated back (DOR-4978).
    expect(res.body.detail).toBe('Open this from the DorkOS app.');
  });

  it('refuses a cross-site browser request that sends no Origin (an <img> or no-cors fetch)', async () => {
    const res = await request(server)
      .get('/api/projects/lookup')
      .set('sec-fetch-site', 'cross-site')
      .query({ cwd: worktree });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('person_only');
    expect(res.body).not.toHaveProperty('project');
  });

  it('answers the app itself, which a browser marks same-origin', async () => {
    const res = await request(server)
      .get('/api/projects/lookup')
      .set('sec-fetch-site', 'same-origin')
      .query({ cwd: worktree });
    expect(res.status).toBe(200);
  });

  it('refuses a caller without a session cookie while login is on', async () => {
    auth.enabled = true;
    try {
      const res = await request(bareServer).get('/api/projects/lookup').query({ cwd: worktree });
      expect(res.status).toBe(403);
      expect(res.body).not.toHaveProperty('project');
    } finally {
      auth.enabled = false;
    }
  });

  it('refuses a missing cwd with 400', async () => {
    const res = await request(server).get('/api/projects/lookup');
    expect(res.status).toBe(400);
  });
});

describe('a folder inside the boundary whose repository is outside it (real git)', () => {
  it.each([
    ['a linked worktree of an outside repository', () => worktreeOfOutside],
    ['a .git file pointing at an outside repository', () => fakeGitFile],
  ])('refuses %s with 403, and never names the outside folder', async (_what, dir) => {
    const res = await request(server).get('/api/projects/lookup').query({ cwd: dir() });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('outside_boundary');
    expect(JSON.stringify(res.body)).not.toContain(outside);
  });

  it.each([
    ['a linked worktree of an outside repository', () => worktreeOfOutside],
    ['a .git file pointing at an outside repository', () => fakeGitFile],
  ])('answers null to an extension for %s and records nothing', async (_what, dir) => {
    // The real registry, real boundary and real git.
    const registry = new ProjectRegistry();
    expect(await registry.report(dir(), 'flow')).toBeNull();
    expect(await registry.resolveWithin(dir(), 'flow')).toBe('outside');
    expect(registry.get(outside)).toBeUndefined();
    expect(await registry.listForExtension('flow')).toEqual([]);
  });
});

describe('GET /api/projects', () => {
  it('does not list a folder that was only looked up: a lookup never makes it seen', async () => {
    await request(server).get('/api/projects/lookup').query({ cwd: worktree });
    const res = await request(server).get('/api/projects');
    expect(res.status).toBe(200);
    expect(ProjectListResponseSchema.parse(res.body).projects).toEqual([]);
  });

  it('lists it once a real session folder is seen there', async () => {
    const { projectRegistry } = await import('../../services/projects/project-registry.js');
    await projectRegistry.resolve(worktree);
    const res = await request(server).get('/api/projects');
    const { projects } = ProjectListResponseSchema.parse(res.body);
    expect(projects).toEqual([
      expect.objectContaining({ root: inside, name: 'dorkos', originRepo: null }),
    ]);
    expect(res.body.nextCursor).toBeNull();
  });

  it('refuses a cursor this list did not give, never answering page one', async () => {
    const res = await request(server).get('/api/projects').query({ cursor: 'bm9wZQ' });
    expect(res.status).toBe(400);
    expect(res.body.detail).toBe(INVALID_CURSOR_DETAIL);
  });
});
