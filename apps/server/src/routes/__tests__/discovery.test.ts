import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock boundary module
const mockIsWithinBoundary = vi.fn();
const mockGetBoundary = vi.fn().mockReturnValue('/home/user');
vi.mock('../../lib/boundary.js', () => ({
  isWithinBoundary: (...args: unknown[]) => mockIsWithinBoundary(...args),
  getBoundary: () => mockGetBoundary(),
  initBoundary: vi.fn(),
  validateBoundary: vi.fn(),
  BoundaryError: class BoundaryError extends Error {
    readonly code: string;
    constructor(message: string, code: string) {
      super(message);
      this.name = 'BoundaryError';
      this.code = code;
    }
  },
}));

// The `/api` chain reads config (login, the host allowlist); nothing is set.
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: vi.fn().mockReturnValue(null), set: vi.fn() },
}));

import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createDiscoveryRoutes } from '../discovery.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';

const fixtureTarget = swappableServer();

/** Mock MeshCore with a controllable discover() async generator. */
const mockDiscover = vi.fn();
const mockMeshCore = { discover: mockDiscover } as unknown as import('@dorkos/mesh').MeshCore;

/** Serve the discovery routes behind the `/api` chain. */
function createTestApp() {
  return honoGroupListener({ path: '/api/discovery', routes: createDiscoveryRoutes(mockMeshCore) });
}

describe('Discovery Route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsWithinBoundary.mockResolvedValue(true);
    mockGetBoundary.mockReturnValue('/home/user');
  });

  describe('POST /api/discovery/scans — validation', () => {
    it('returns 400 for timeout too small', async () => {
      const app = createTestApp();

      const res = await request(fixtureTarget.mount(app))
        .post('/api/discovery/scans')
        .send({ timeout: 500 });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe('invalid_request');
    });

    it('returns 400 for timeout too large', async () => {
      const app = createTestApp();

      const res = await request(fixtureTarget.mount(app))
        .post('/api/discovery/scans')
        .send({ timeout: 200000 });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe('invalid_request');
    });

    it('returns 400 for non-integer maxDepth', async () => {
      const app = createTestApp();

      const res = await request(fixtureTarget.mount(app))
        .post('/api/discovery/scans')
        .send({ maxDepth: 3.5 });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe('invalid_request');
    });
  });

  describe('POST /api/discovery/scans — boundary', () => {
    it('returns 403 when root is outside boundary', async () => {
      mockIsWithinBoundary.mockResolvedValue(false);
      const app = createTestApp();

      const res = await request(fixtureTarget.mount(app))
        .post('/api/discovery/scans')
        .send({ root: '/etc/secrets' });

      expect(res.status).toBe(403);
      expect(res.body.code).toBe('outside_boundary');
      expect(mockIsWithinBoundary).toHaveBeenCalledWith('/etc/secrets');
    });

    it('returns 403 when any root in roots array is outside boundary', async () => {
      mockIsWithinBoundary.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      const app = createTestApp();

      const res = await request(fixtureTarget.mount(app))
        .post('/api/discovery/scans')
        .send({ roots: ['/home/user/ok', '/etc/secrets'] });

      expect(res.status).toBe(403);
    });
  });

  describe('POST /api/discovery/scans — streaming', () => {
    it('passes roots array through to meshCore.discover', async () => {
      mockDiscover.mockImplementation(async function* () {
        yield { type: 'complete', data: { scannedDirs: 0, foundAgents: 0, timedOut: false } };
      });

      const app = createTestApp();

      await request(fixtureTarget.mount(app))
        .post('/api/discovery/scans')
        .send({ roots: ['/home/user/a', '/home/user/b'] })
        .buffer(true)
        .parse((res, callback) => {
          let data = '';
          res.on('data', (chunk: Buffer) => {
            data += chunk.toString();
          });
          res.on('end', () => {
            callback(null, data);
          });
        });

      expect(mockDiscover).toHaveBeenCalledWith(
        ['/home/user/a', '/home/user/b'],
        expect.objectContaining({})
      );
    });
  });
});
