/**
 * A program is never the person, on a read too (DOR-5313, Security t2d). With
 * login off a read asks for no person session, so before this a request
 * carrying a live key passed every person-only read that `clearsTheAgentBar`
 * or `refuseUnlessAccountOwner` guards. One row for each hand route those bars
 * guard on a read, behind the real `/api` chain and its session gate, with a
 * live key; the computers' reads and the capability mount's read answers have
 * their rows beside their own tests (`computers.test.ts`,
 * `capability-request-facts.test.ts`).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';

import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { useProgramKeys } from '../../http/__tests__/program-keys.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import type { LocalBrowserService } from '../../services/session/local-browser/service.js';
import { createDebugRoutes } from '../debug.js';
import { createLocalBrowserRoutes } from '../local-browser.js';

const target = swappableServer();
const KEY = 'live-key-for-guarded-reads';

// The `/api` chain reads the real config: login off.
let home: string;
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'dorkos-program-guarded-reads-'));
  initConfigManager(home);
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

useProgramKeys([{ bearer: KEY, keyId: 'key-guarded-reads', userId: 'user-program' }]);

describe('with login off, a key is refused where only the person reads', () => {
  it('GET /api/debug/doc-channels (the agent bar)', async () => {
    target.mount(
      honoGroupListener({ path: '/api/debug', routes: createDebugRoutes(() => undefined) })
    );
    const program = await request(target.server)
      .get('/api/debug/doc-channels')
      .set('Authorization', `Bearer ${KEY}`);
    expect(program.status).toBe(403);
    expect(program.body.code).toBe('owner_only');
    // The person at this computer gets past the bar to the read itself.
    expect((await request(target.server).get('/api/debug/doc-channels')).status).not.toBe(403);
  });

  it('GET /api/local-browser/* (the account-owner bar)', async () => {
    const service = {} as LocalBrowserService;
    target.mount(
      honoGroupListener({ path: '/api/local-browser', routes: createLocalBrowserRoutes(service) })
    );
    const program = await request(target.server)
      .get('/api/local-browser/status')
      .set('Authorization', `Bearer ${KEY}`);
    expect(program.status).toBe(403);
    expect(program.body.code).toBe('owner_only');
    // The person at this computer gets past both bars to the route itself.
    const person = await request(target.server).get('/api/local-browser/status');
    expect(['owner_only', 'operator_only']).not.toContain(person.body.code);
  });
});
