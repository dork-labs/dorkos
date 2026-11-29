/**
 * A change from a page older than this server is refused before any route
 * runs (DOR-5515). Through the real `/api` chain, so a path the update renamed
 * answers the refusal, not a `404`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import {
  APP_VERSION_CHANGED_CODE,
  APP_VERSION_HEADER,
  EXPECTED_APP_VERSION_HEADER,
} from '@dorkos/shared/app-version';
import { initConfigManager } from '../../services/core/config-manager.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import type { ApiEnv } from '../../http/api-chain.js';
import { SERVER_VERSION } from '../../lib/version.js';

const target = swappableServer();
const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-app-version-'));
let writes = 0;
beforeAll(() => {
  initConfigManager(configDir);
  const routes = new Hono<ApiEnv>();
  routes.get('/thing', (c) => c.json({ ok: true }));
  // A route that builds its own Response, as Better Auth does, with frozen headers.
  routes.get('/own', () => Response.redirect('http://localhost/elsewhere', 302));
  // A route that writes the Node response itself, as an event stream does.
  routes.get('/raw', (c) => {
    c.env.outgoing.writeHead(200, { 'content-type': 'text/plain' });
    c.env.outgoing.end('raw');
    return RESPONSE_ALREADY_SENT;
  });
  routes.post('/thing', (c) => {
    writes += 1;
    return c.json({ ok: true });
  });
  target.mount(honoGroupListener({ path: '/api/probe', routes }));
});
afterAll(() => {
  fs.rmSync(configDir, { recursive: true, force: true });
});

describe('the app version step', () => {
  it('names this server’s version on every /api answer, however the route answers', async () => {
    for (const url of ['/api/probe/thing', '/api/probe/gone', '/api/probe/own', '/api/probe/raw']) {
      const res = await request(target.server).get(url);
      expect(res.headers[APP_VERSION_HEADER.toLowerCase()], url).toBe(SERVER_VERSION);
    }
  });

  it('refuses a change from an older page before any route runs, renamed paths too', async () => {
    writes = 0;
    for (const url of ['/api/probe/thing', '/api/probe/renamed']) {
      const res = await request(target.server)
        .post(url)
        .set(EXPECTED_APP_VERSION_HEADER, 'older')
        .send({});
      expect(res.status).toBe(409);
      expect(res.body.code).toBe(APP_VERSION_CHANGED_CODE);
    }
    expect(writes).toBe(0);
  });

  it('lets a read from an older page, a matching change and a headerless change through', async () => {
    writes = 0;
    const read = await request(target.server)
      .get('/api/probe/thing')
      .set(EXPECTED_APP_VERSION_HEADER, 'older');
    const same = await request(target.server)
      .post('/api/probe/thing')
      .set(EXPECTED_APP_VERSION_HEADER, SERVER_VERSION)
      .send({});
    const program = await request(target.server).post('/api/probe/thing').send({});
    expect([read.status, same.status, program.status]).toEqual([200, 200, 200]);
    expect(writes).toBe(2);
  });
});
