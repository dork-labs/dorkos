import { MainRequestAdmission } from '../../services/core/lifecycle/main-request-admission.js';
import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock boundary module
const mockGetBoundary = vi.fn();
const mockValidateBoundary = vi.fn();
const mockValidateBoundaryOrDorkHome = vi.fn();
const mockResolveAgentsRoot = vi.fn();
vi.mock('../../lib/boundary.js', () => ({
  getBoundary: (...args: unknown[]) => mockGetBoundary(...args),
  validateBoundary: (...args: unknown[]) => mockValidateBoundary(...args),
  validateBoundaryOrDorkHome: (...args: unknown[]) => mockValidateBoundaryOrDorkHome(...args),
  resolveAgentsRoot: (...args: unknown[]) => mockResolveAgentsRoot(...args),
  BoundaryError: class BoundaryError extends Error {
    readonly code: string;
    constructor(message: string, code: string) {
      super(message);
      this.name = 'BoundaryError';
      this.code = code;
    }
  },
}));

// Mock fs/promises
const mockReaddir = vi.fn();
const mockAccess = vi.fn();
const mockMkdir = vi.fn();
vi.mock('fs/promises', () => ({
  default: {
    realpath: vi.fn(),
    readdir: (...args: unknown[]) => mockReaddir(...args),
    access: (...args: unknown[]) => mockAccess(...args),
    mkdir: (...args: unknown[]) => mockMkdir(...args),
  },
  realpath: vi.fn(),
  readdir: (...args: unknown[]) => mockReaddir(...args),
  access: (...args: unknown[]) => mockAccess(...args),
  mkdir: (...args: unknown[]) => mockMkdir(...args),
}));

vi.mock('../../services/core/tunnel-manager.js', () => ({
  tunnelManager: {
    status: { enabled: false, connected: false, url: null, port: null, startedAt: null },
  },
}));

vi.mock('../../services/core/config-manager.js', () => ({
  configManager: {
    get: vi.fn().mockReturnValue(null),
    set: vi.fn(),
  },
}));

import request from '@dorkos/test-utils/supertest';
import { listeningServer } from '@dorkos/test-utils/listening-server';
import { noopLogger } from '@dorkos/shared/logger';
import { composedListener } from '../../http/__tests__/composed-listener.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { directoryDomain } from '../../services/core/directory/directory-capabilities.js';

// Import the mocked BoundaryError for instanceof checks
import { BoundaryError } from '../../lib/boundary.js';
import { DEFAULT_CWD } from '../../lib/resolve-root.js';

// The routes are served from the Hono `/api` app, so the test serves the
// server's real routing rather than the Express app alone. The reads are
// capabilities (`directory.browse`, `directory.default`) the mount serves.
const admission = new MainRequestAdmission();
const testServer = listeningServer(
  composedListener(admission, {
    capabilities: composeRegistry([directoryDomain], { logger: noopLogger }),
  })
);
const BOUNDARY = '/Users/testuser';
const AGENTS_ROOT = '/home/node/.dork/agents';

describe('Directory Routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetBoundary.mockReturnValue(BOUNDARY);
    mockResolveAgentsRoot.mockResolvedValue(AGENTS_ROOT);
  });

  describe('GET /api/directory', () => {
    it('returns directory listing for a valid path', async () => {
      const testPath = `${BOUNDARY}/projects`;
      mockValidateBoundaryOrDorkHome.mockResolvedValue(testPath);
      mockReaddir.mockResolvedValue([
        { name: 'app-a', isDirectory: () => true },
        { name: 'app-b', isDirectory: () => true },
        { name: 'readme.md', isDirectory: () => false },
      ]);

      const res = await request(testServer).get(
        `/api/directory?path=${encodeURIComponent(testPath)}`
      );

      expect(res.status).toBe(200);
      expect(res.body.path).toBe(testPath);
      expect(res.body.entries).toHaveLength(2);
      expect(res.body.entries[0].name).toBe('app-a');
      expect(res.body.entries[0].isDirectory).toBe(true);
      expect(res.body.parent).toBe(BOUNDARY);
    });

    it('defaults to boundary root when no path given', async () => {
      mockValidateBoundaryOrDorkHome.mockResolvedValue(BOUNDARY);
      mockReaddir.mockResolvedValue([{ name: 'Documents', isDirectory: () => true }]);

      const res = await request(testServer).get('/api/directory');

      expect(res.status).toBe(200);
      expect(res.body.path).toBe(BOUNDARY);
      expect(mockValidateBoundaryOrDorkHome).toHaveBeenCalledWith(BOUNDARY);
    });

    it('rejects paths outside configured boundary', async () => {
      mockValidateBoundaryOrDorkHome.mockRejectedValue(
        new BoundaryError('Access denied: path outside directory boundary', 'OUTSIDE_BOUNDARY')
      );

      const res = await request(testServer).get('/api/directory?path=/etc/passwd');

      expect(res.status).toBe(403);
      expect(res.headers['content-type']).toContain('application/problem+json');
      expect(res.body.code).toBe('outside_boundary');
      // The boundary's own message names the path; the answer never does.
      expect(res.body.detail).toBe('Pick a folder inside the ones DorkOS may use.');
      expect(res.body).not.toHaveProperty('error');
    });

    it('returns 404 for non-existent path', async () => {
      const err = new Error('ENOENT') as NodeJS.ErrnoException;
      err.code = 'ENOENT';
      mockValidateBoundaryOrDorkHome.mockRejectedValue(err);

      const res = await request(testServer).get('/api/directory?path=/nonexistent');

      expect(res.status).toBe(404);
      expect(res.body.code).toBe('not_found');
      expect(res.body.detail).toBe('That folder doesn’t exist.');
    });

    it('returns 403 for permission errors', async () => {
      mockValidateBoundaryOrDorkHome.mockRejectedValue(
        new BoundaryError('Permission denied', 'PERMISSION_DENIED')
      );

      const res = await request(testServer).get('/api/directory?path=/restricted');

      expect(res.status).toBe(403);
      expect(res.body.code).toBe('forbidden');
    });

    it('returns 400 for null byte paths', async () => {
      mockValidateBoundaryOrDorkHome.mockRejectedValue(
        new BoundaryError('Invalid path: null bytes not allowed', 'NULL_BYTE')
      );

      const res = await request(testServer).get('/api/directory?path=/foo%00bar');

      expect(res.status).toBe(400);
      expect(res.body.code).toBe('invalid_request');
    });

    it('filters hidden directories by default', async () => {
      const testPath = `${BOUNDARY}/projects`;
      mockValidateBoundaryOrDorkHome.mockResolvedValue(testPath);
      mockReaddir.mockResolvedValue([
        { name: '.hidden', isDirectory: () => true },
        { name: 'visible', isDirectory: () => true },
      ]);

      const res = await request(testServer).get(
        `/api/directory?path=${encodeURIComponent(testPath)}`
      );

      expect(res.status).toBe(200);
      expect(res.body.entries).toHaveLength(1);
      expect(res.body.entries[0].name).toBe('visible');
    });

    it('shows hidden directories when showHidden=true', async () => {
      const testPath = `${BOUNDARY}/projects`;
      mockValidateBoundaryOrDorkHome.mockResolvedValue(testPath);
      mockReaddir.mockResolvedValue([
        { name: '.hidden', isDirectory: () => true },
        { name: 'visible', isDirectory: () => true },
      ]);

      const res = await request(testServer).get(
        `/api/directory?path=${encodeURIComponent(testPath)}&showHidden=true`
      );

      expect(res.status).toBe(200);
      expect(res.body.entries).toHaveLength(2);
    });

    it('pages A to Z, and a cursor from one folder is refused in another', async () => {
      mockValidateBoundaryOrDorkHome.mockResolvedValue(BOUNDARY);
      mockReaddir.mockResolvedValue(
        ['c', 'a', 'b'].map((name) => ({ name, isDirectory: () => true }))
      );
      const first = await request(testServer).get('/api/directory?limit=2');
      const rest = await request(testServer)
        .get('/api/directory')
        .query({ cursor: first.body.nextCursor });
      const names = [...first.body.entries, ...rest.body.entries].map(
        (e: { name: string }) => e.name
      );
      expect(names).toEqual(['a', 'b', 'c']);
      expect(rest.body.nextCursor).toBeNull();
      mockValidateBoundaryOrDorkHome.mockResolvedValue(`${BOUNDARY}/projects`);
      const elsewhere = await request(testServer)
        .get('/api/directory')
        .query({ path: `${BOUNDARY}/projects`, cursor: first.body.nextCursor });
      expect(elsewhere.status).toBe(400);
    });

    it('parent navigation stops at boundary root', async () => {
      mockValidateBoundaryOrDorkHome.mockResolvedValue(BOUNDARY);
      mockReaddir.mockResolvedValue([]);

      const res = await request(testServer).get('/api/directory');

      expect(res.status).toBe(200);
      expect(res.body.parent).toBeNull();
    });

    it('returns parent for subdirectories within boundary', async () => {
      const testPath = `${BOUNDARY}/projects/deep`;
      mockValidateBoundaryOrDorkHome.mockResolvedValue(testPath);
      mockReaddir.mockResolvedValue([]);

      const res = await request(testServer).get(
        `/api/directory?path=${encodeURIComponent(testPath)}`
      );

      expect(res.status).toBe(200);
      expect(res.body.parent).toBe(`${BOUNDARY}/projects`);
    });

    it('handles path traversal attempts', async () => {
      mockValidateBoundaryOrDorkHome.mockRejectedValue(
        new BoundaryError('Access denied: path outside directory boundary', 'OUTSIDE_BOUNDARY')
      );

      const res = await request(testServer).get('/api/directory?path=/../../../etc');

      expect(res.status).toBe(403);
    });

    it('does not navigate parent above boundary even with path.sep prefix match', async () => {
      // Boundary is /Users/testuser, resolved path is /Users/testuser itself
      // Parent would be /Users which should NOT be navigable
      mockValidateBoundaryOrDorkHome.mockResolvedValue(BOUNDARY);
      mockReaddir.mockResolvedValue([]);

      const res = await request(testServer).get(
        `/api/directory?path=${encodeURIComponent(BOUNDARY)}`
      );

      expect(res.status).toBe(200);
      // /Users is NOT within boundary, so parent should be null
      expect(res.body.parent).toBeNull();
    });

    it('resolves {dorkHome}/agents even when it sits outside the configured boundary (DOR-437)', async () => {
      // Boundary-scoped install (e.g. DORKOS_BOUNDARY=/workspace in a
      // container): the agents directory lives under dorkHome, not under
      // the project boundary. validateBoundaryOrDorkHome is the seam that
      // makes this resolve instead of 403ing like plain validateBoundary did.
      mockValidateBoundaryOrDorkHome.mockResolvedValue(AGENTS_ROOT);
      mockReaddir.mockResolvedValue([{ name: 'dorkbot', isDirectory: () => true }]);

      const res = await request(testServer).get(
        `/api/directory?path=${encodeURIComponent(AGENTS_ROOT)}`
      );

      expect(res.status).toBe(200);
      expect(res.body.path).toBe(AGENTS_ROOT);
      expect(res.body.entries).toEqual([
        { name: 'dorkbot', path: `${AGENTS_ROOT}/dorkbot`, isDirectory: true },
      ]);
      expect(mockValidateBoundaryOrDorkHome).toHaveBeenCalledWith(AGENTS_ROOT);
      // The plain (boundary-only) validator must not be used for this route.
      expect(mockValidateBoundary).not.toHaveBeenCalled();
      // Browsing the agents root itself has nowhere sanctioned to navigate
      // up to — its parent (dorkHome) sits outside both the boundary and the
      // narrowed agents subtree.
      expect(res.body.parent).toBeNull();
    });

    it('offers a live "navigate up" inside {dorkHome}/agents instead of stranding the picker (DOR-437)', async () => {
      // A subdirectory under the agents root (e.g. a single agent's home)
      // must get an up-button back to the agents root itself, the same way a
      // boundary subdirectory gets one back to the boundary. Before this fix,
      // hasParent only ever compared against `boundary`, so this case fell
      // through to `parent: null` — a dead up-button in the one subtree this
      // route can actually reach under a boundary-scoped install.
      const agentDir = `${AGENTS_ROOT}/dorkbot`;
      mockValidateBoundaryOrDorkHome.mockResolvedValue(agentDir);
      mockReaddir.mockResolvedValue([]);

      const res = await request(testServer).get(
        `/api/directory?path=${encodeURIComponent(agentDir)}`
      );

      expect(res.status).toBe(200);
      expect(res.body.parent).toBe(AGENTS_ROOT);
    });
  });

  describe('GET /api/directory/default', () => {
    it('returns the boundary-resolved default cwd, not the raw process cwd', async () => {
      const res = await request(testServer).get('/api/directory/default');

      expect(res.status).toBe(200);
      expect(res.body.path).toBe(DEFAULT_CWD);
    });
  });

  describe('POST /api/directory', () => {
    it('creates a directory and returns 201 with path', async () => {
      const parentPath = `${BOUNDARY}/projects`;
      mockValidateBoundary.mockResolvedValue(parentPath);
      // fs.access throws ENOENT — directory does not exist yet
      mockAccess.mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
      mockMkdir.mockResolvedValue(undefined);

      const res = await request(testServer)
        .post('/api/directory')
        .send({ parentPath, folderName: 'my-new-agent' });

      expect(res.status).toBe(201);
      expect(res.body.path).toBe(`${parentPath}/my-new-agent`);
      expect(mockMkdir).toHaveBeenCalledWith(`${parentPath}/my-new-agent`, { recursive: true });
    });

    it('returns 409 when directory already exists', async () => {
      const parentPath = `${BOUNDARY}/projects`;
      mockValidateBoundary.mockResolvedValue(parentPath);
      // fs.access succeeds — directory exists
      mockAccess.mockResolvedValue(undefined);

      const res = await request(testServer)
        .post('/api/directory')
        .send({ parentPath, folderName: 'existing-dir' });

      expect(res.status).toBe(409);
      expect(res.body.code).toBe('already_exists');
      expect(res.body.detail).toBe('A folder with that name is already there.');
    });

    it('answers a failed mkdir with a fixed sentence, never the error text', async () => {
      const parentPath = `${BOUNDARY}/projects`;
      mockValidateBoundary.mockResolvedValue(parentPath);
      mockAccess.mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
      mockMkdir.mockRejectedValue(new Error(`EIO: i/o error, mkdir '${parentPath}/new-one'`));

      const res = await request(testServer)
        .post('/api/directory')
        .send({ parentPath, folderName: 'new-one' });

      expect(res.status).toBe(500);
      expect(res.headers['content-type']).toContain('application/problem+json');
      expect(res.body.code).toBe('internal_error');
      expect(res.body.detail).toBe('Couldn’t make that folder. Try again.');
      expect(JSON.stringify(res.body)).not.toContain(parentPath);
    });

    it.each(['EEXIST', 'ENOTDIR'])('returns 404 when the parent is a file (%s)', async (code) => {
      mockValidateBoundary.mockResolvedValue('/home/user/notes.txt');
      mockAccess.mockRejectedValue(Object.assign(new Error('ENOTDIR'), { code: 'ENOTDIR' }));
      mockMkdir.mockRejectedValue(Object.assign(new Error(code), { code }));
      const res = await request(testServer)
        .post('/api/directory')
        .send({ parentPath: '/home/user/notes.txt', folderName: 'inside' });
      expect(res.status).toBe(404);
      expect(res.body.detail).toBe('The folder to make it in doesn’t exist.');
    });

    it('returns 400 for invalid folder names (uppercase)', async () => {
      const res = await request(testServer)
        .post('/api/directory')
        .send({ parentPath: `${BOUNDARY}/projects`, folderName: 'MyAgent' });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe('invalid_request');
      expect(res.body.detail).toBe(
        'Use lowercase letters, numbers and hyphens, starting with a letter.'
      );
    });

    it('returns 400 for invalid folder names (special chars)', async () => {
      const res = await request(testServer)
        .post('/api/directory')
        .send({ parentPath: `${BOUNDARY}/projects`, folderName: 'my_agent!' });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe('invalid_request');
      expect(res.body.detail).toBe(
        'Use lowercase letters, numbers and hyphens, starting with a letter.'
      );
    });

    it('returns 403 for paths outside boundary', async () => {
      mockValidateBoundary.mockRejectedValue(
        new BoundaryError('Access denied: path outside directory boundary', 'OUTSIDE_BOUNDARY')
      );

      const res = await request(testServer)
        .post('/api/directory')
        .send({ parentPath: '/etc', folderName: 'my-agent' });

      expect(res.status).toBe(403);
      expect(res.body.code).toBe('outside_boundary');
    });

    it('refuses an agent on its own path and on /invoke, before anything is made (DOR-4978)', async () => {
      const body = { parentPath: `${BOUNDARY}/projects`, folderName: 'from-an-agent' };
      for (const path of ['/api/directory', '/api/capabilities/directory.create/invoke']) {
        const res = await request(testServer)
          .post(path)
          .set('x-dorkos-agent', 'agent-token')
          .send(body);
        expect(res.status).toBe(403);
        expect(res.body.code).toBe('person_only');
      }
      expect(mockMkdir).not.toHaveBeenCalled();
    });

    it('returns 400 when parentPath is missing', async () => {
      const res = await request(testServer).post('/api/directory').send({ folderName: 'my-agent' });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe('invalid_request');
    });
  });
});
