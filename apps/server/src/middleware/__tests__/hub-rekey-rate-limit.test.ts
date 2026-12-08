/**
 * A linked computer's re-key counts against the per-address credential limit
 * (`auth-rate-limit.ts`), and on a hub the address is the client its front
 * door saw, not the front door itself: one caller flooding the re-key never
 * holds back another computer coming through the same front door. Made-up
 * addresses.
 */
import { createServer } from 'node:http';
import { once } from 'node:events';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { honoListener } from '@dorkos/test-utils/listening-server';
import request from '@dorkos/test-utils/supertest';
import { RELAY_REKEY_CHALLENGE_PATH, RELAY_REKEY_PATH } from '@dorkos/shared/wire/rekey';
import { env } from '../../env.js';
import type { RequestFactsEnv } from '../../http/request-facts.js';
import { buildAuthRateLimiter } from '../auth-rate-limit.js';

const startingRole = env.DORKOS_SERVER_ROLE;
const app = new Hono<RequestFactsEnv>();
app.use(buildAuthRateLimiter({ maxAttempts: 3 }));
app.post(RELAY_REKEY_CHALLENGE_PATH, (c) => c.json({ ok: true }));
app.post(RELAY_REKEY_PATH, (c) => c.json({ ok: true }));
const server = createServer(honoListener(app));

beforeAll(async () => {
  env.DORKOS_SERVER_ROLE = 'hub';
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
});

afterAll(async () => {
  env.DORKOS_SERVER_ROLE = startingRole;
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

/** One re-key request through the front door, from the client it saw at `client`. */
const tryRekey = (path: string, client: string) =>
  request(server).post(path).set('x-forwarded-for', client).send({});

describe('the re-key on a hub', () => {
  it('is limited per client behind the front door, so one flooder holds back nobody else', async () => {
    for (let i = 0; i < 3; i++) {
      expect((await tryRekey(RELAY_REKEY_CHALLENGE_PATH, '203.0.113.7')).status).toBe(200);
    }
    expect((await tryRekey(RELAY_REKEY_PATH, '203.0.113.7')).status).toBe(429);
    expect((await tryRekey(RELAY_REKEY_CHALLENGE_PATH, '198.51.100.4')).status).toBe(200);
    expect((await tryRekey(RELAY_REKEY_PATH, '198.51.100.4')).status).toBe(200);
  });

  it('reads the client the front door added last, not one the caller sent', async () => {
    // The caller's own entry sits to the left of the one the front door adds.
    for (let i = 0; i < 3; i++) await tryRekey(RELAY_REKEY_PATH, '192.0.2.9');
    expect((await tryRekey(RELAY_REKEY_PATH, '198.18.0.1, 192.0.2.9')).status).toBe(429);
  });
});
