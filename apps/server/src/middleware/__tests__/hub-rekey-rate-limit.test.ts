/**
 * On a hub, every limiter keyed by the edge-observed client keys on
 * `Fly-Client-IP` (`rate-limit-key.ts` `hubClientKey`), never on a forwarded
 * header: one caller flooding the re-key never holds back another computer,
 * a request that names no trustworthy client is refused on a limited route,
 * and nothing unlimited (the health check) is touched. Made-up addresses.
 */
import { createServer, request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { honoListener } from '@dorkos/test-utils/listening-server';
import request from '@dorkos/test-utils/supertest';
import { RELAY_REKEY_CHALLENGE_PATH, RELAY_REKEY_PATH } from '@dorkos/shared/wire/rekey';
import { env } from '../../env.js';
import type { RequestFactsEnv } from '../../http/request-facts.js';
import { buildAuthRateLimiter } from '../auth-rate-limit.js';
import { hubClientKey } from '../rate-limit-key.js';

const startingRole = env.DORKOS_SERVER_ROLE;
const app = new Hono<RequestFactsEnv>();
app.use(buildAuthRateLimiter({ maxAttempts: 3 }));
app.post(RELAY_REKEY_CHALLENGE_PATH, (c) => c.json({ ok: true }));
app.post(RELAY_REKEY_PATH, (c) => c.json({ ok: true }));
app.get('/api/health', (c) => c.json({ status: 'ok' }));
app.get('/api/hub/computers', (c) => c.json({ computers: [] }));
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

/** One re-key request through the front door, from `headers`. */
const tryRekey = (headers: Record<string, string>, path = RELAY_REKEY_PATH) =>
  request(server).post(path).set(headers).send({});

describe('the re-key on a hub', () => {
  it('is limited per client the platform saw, so one flooder holds back nobody else', async () => {
    for (let i = 0; i < 3; i++) {
      expect((await tryRekey({ 'fly-client-ip': '203.0.113.7' })).status).toBe(200);
    }
    expect((await tryRekey({ 'fly-client-ip': '203.0.113.7' })).status).toBe(429);
    const other = { 'fly-client-ip': '198.51.100.4' };
    expect((await tryRekey(other, RELAY_REKEY_CHALLENGE_PATH)).status).toBe(200);
    expect((await tryRekey(other)).status).toBe(200);
  });

  it('never reads a forwarded header the client sent', async () => {
    for (let i = 0; i < 3; i++) {
      await tryRekey({ 'fly-client-ip': '192.0.2.9', 'x-forwarded-for': `198.18.0.${i}` });
    }
    const spoofed = { 'fly-client-ip': '192.0.2.9', 'x-forwarded-for': '198.18.0.99' };
    expect((await tryRekey(spoofed)).status).toBe(429);
  });

  it('refuses a request with no, two or a junk client address, on a limited route', async () => {
    // Two copies of the header, as two lines on the wire.
    const twice = await new Promise<{ status: number }>((resolve, reject) => {
      const { port } = server.address() as AddressInfo;
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port,
          method: 'POST',
          path: RELAY_REKEY_PATH,
          headers: { 'fly-client-ip': ['203.0.113.20', '203.0.113.21'], 'content-length': 0 },
        },
        (res) => {
          res.resume();
          resolve({ status: res.statusCode ?? 0 });
        }
      );
      req.on('error', reject);
      req.end();
    });
    expect([
      (await tryRekey({})).status,
      (await tryRekey({ 'x-forwarded-for': '203.0.113.22' })).status,
      twice.status,
      (await tryRekey({ 'fly-client-ip': 'not-an-address' })).status,
    ]).toEqual([400, 400, 400, 400]);
  });

  it('leaves the health check and every unlimited route alone, with no client address', async () => {
    expect((await request(server).get('/api/health')).status).toBe(200);
    expect((await request(server).get('/api/hub/computers')).status).toBe(200);
  });
});

describe('the client a hub keys on', () => {
  it('reads an IPv4 address mapped into IPv6 as the IPv4 address', () => {
    expect(hubClientKey('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(hubClientKey('203.0.113.7')).toBe('203.0.113.7');
  });

  it('keys any other IPv6 address by its /64', () => {
    const a = hubClientKey('2001:db8:1:2:aaaa::1');
    expect(a).toBe(hubClientKey('2001:db8:1:2:ffff:ffff:ffff:ffff'));
    expect(a).not.toBe(hubClientKey('2001:db8:1:3::1'));
  });

  it('trusts nothing missing, doubled or junk', () => {
    expect(hubClientKey(undefined)).toBeNull();
    expect(hubClientKey('203.0.113.7, 203.0.113.8')).toBeNull();
    expect(hubClientKey(['203.0.113.7'])).toBeNull();
    expect(hubClientKey('example.invalid')).toBeNull();
  });
});
