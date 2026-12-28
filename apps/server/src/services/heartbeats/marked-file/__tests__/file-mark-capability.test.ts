/**
 * `heartbeat.clear_file_mark` on `POST /api/agents/{agentId}/heartbeat/clear-mark`: the owner
 * clears the version they read, an agent never does, and a version that is no longer the file's is
 * refused.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { noopLogger } from '@dorkos/shared/logger';
import { capabilityGroup } from '../../../../http/__tests__/capability-group.js';
import { honoGroupListener } from '../../../../http/__tests__/hono-group-listener.js';
import { initAuth } from '../../../core/auth/index.js';
import { configManager, initConfigManager } from '../../../core/config-manager.js';
import { composeRegistry } from '../../../core/capabilities/index.js';
import { heartbeatDomain } from '../../heartbeat-capabilities.js';
import { setHeartbeatMarkClearer } from '../file-mark-capability.js';

const PATH = '/api/agents/juno/heartbeat/clear-mark';
const target = swappableServer();
let cleared: string[];
let home: string;

beforeAll(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-file-mark-')));
  initConfigManager(home);
  initAuth(createTestDb(), home);
  configManager.set('auth', { enabled: false });
});
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

beforeEach(() => {
  cleared = [];
  setHeartbeatMarkClearer({
    agent: (id) => (id === 'juno' ? {} : undefined),
    clear: (id, version) => version === 'v2' && cleared.push(`${id} ${version}`) > 0,
  });
  target.mount(honoGroupListener([capabilityGroup(heartbeatDomain)]));
});
afterEach(() => setHeartbeatMarkClearer(undefined));

describe('POST /api/agents/{agentId}/heartbeat/clear-mark', () => {
  it('clears the version the owner read', async () => {
    const res = await request(target.server).post(PATH).send({ version: 'v2' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ cleared: true });
    expect(cleared).toEqual(['juno v2']);
  });

  it('refuses an agent, whoever’s file it names', async () => {
    const res = await request(target.server)
      .post(PATH)
      .set('X-DorkOS-Agent', 'made-up-token')
      .send({ version: 'v2' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('person_only');
    expect(cleared).toEqual([]);
  });

  it('refuses a call that did not come through the app', async () => {
    const registry = composeRegistry([heartbeatDomain], { logger: noopLogger });
    await expect(
      registry.invoke('heartbeat.clear_file_mark', { id: 'juno', version: 'v2' })
    ).rejects.toThrow();
    expect(cleared).toEqual([]);
  });

  it('refuses a version the file no longer holds, and an agent that is not there', async () => {
    const old = await request(target.server).post(PATH).send({ version: 'v1' });
    expect(old.status).toBe(409);
    const nobody = await request(target.server)
      .post('/api/agents/nobody/heartbeat/clear-mark')
      .send({ version: 'v2' });
    expect(nobody.status).toBe(404);
    expect(cleared).toEqual([]);
  });
});
