/**
 * `GET /api/owner-factors` skips its group's own middleware, which sent `no-store` and checked
 * where a change came from (`routes/owner-factors.ts`). The capability on that path sends
 * `no-store` itself, on a refusal too, and it is a read (DOR-4978).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';

import { initAuth } from '../../services/core/auth/index.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { honoPath, mountedCapabilities } from '../capability-http.js';
import { SKIPPABLE_MIDDLEWARE } from '../capability-mount-skips.js';
import { ownerFactorsRoutes } from './settings-door-routes.js';

const skips = Object.keys(SKIPPABLE_MIDDLEWARE).filter((key) =>
  key.endsWith(' skips ALL /api/owner-factors/*')
);

describe('the sign-in checks read, past its group’s middleware', () => {
  let home: string;
  beforeAll(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-owner-factors-'));
    initConfigManager(home);
    initAuth(createTestDb(), home);
  });
  afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

  it('is the one door that skips it, a mounted read that declares no-store', () => {
    expect(skips).toEqual(['GET /api/owner-factors skips ALL /api/owner-factors/*']);
    const [capability] = mountedCapabilities().filter(
      ({ surfaces }) =>
        surfaces.http!.method === 'get' && honoPath(surfaces.http!.path) === '/api/owner-factors'
    );
    expect(capability).toMatchObject({ id: 'owner-factors.list', tier: 'observe' });
    expect(capability!.surfaces.http!.noStore).toBe(true);
  });

  it('sends no-store with a refusal too', async () => {
    const incoming = { headers: { host: 'localhost' }, socket: { remoteAddress: '127.0.0.1' } };
    const res = await ownerFactorsRoutes().request(
      '/api/owner-factors',
      { headers: { 'X-DorkOS-Agent': 'made-up' } },
      { incoming, outgoing: { headersSent: false } }
    );
    expect(res.status).toBe(403);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});
