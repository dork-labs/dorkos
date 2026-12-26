import { MainRequestAdmission } from '../../services/core/lifecycle/main-request-admission.js';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../services/core/tunnel-manager.js', () => ({
  tunnelManager: {
    start: vi.fn(),
    stop: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
    status: {
      enabled: false,
      connected: false,
      url: null,
      port: null,
      startedAt: null,
      authEnabled: false,
      tokenConfigured: false,
      domain: null,
    },
  },
}));

vi.mock('../../services/core/config-manager.js', () => ({
  configManager: {
    get: vi.fn(),
    set: vi.fn(),
  },
}));

import request from '@dorkos/test-utils/supertest';
import { listeningServer, swappableServer } from '@dorkos/test-utils/listening-server';
import { noopLogger } from '@dorkos/shared/logger';
import { composedListener } from '../../http/__tests__/composed-listener.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { createTunnelDomain } from '../../services/core/remote/doors/tunnel-close-capability.js';
import { env } from '../../env.js';
import { configManager } from '../../services/core/config-manager.js';
import { tunnelManager } from '../../services/core/tunnel-manager.js';

const admission = new MainRequestAdmission();
// `GET /api/tunnel/status` is `tunnel.get_status` on the capability mount (DOR-4978).
const server = listeningServer(
  composedListener(admission, {
    capabilities: composeRegistry([createTunnelDomain()], { logger: noopLogger }),
  })
);
const localTarget = swappableServer();

describe('CORS with tunnel origin', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.DORKOS_CORS_ORIGIN;
  });

  it('accepts requests from localhost origins', async () => {
    const origin = `http://localhost:${env.DORKOS_PORT}`;
    const res = await request(server).get('/api/health').set('Origin', origin);

    expect(res.headers['access-control-allow-origin']).toBe(origin);
  });

  // Regression for DOR-241: the desktop dev renderer runs on a distinct Vite
  // origin and the client always fetches with `credentials: 'include'`
  // (auth cookies). Without Access-Control-Allow-Credentials: true, the
  // browser rejects every response even when the origin itself is allowed.
  it('sends Access-Control-Allow-Credentials: true for an allowed origin (trusted-origins callback path)', async () => {
    const origin = `http://localhost:${env.DORKOS_PORT}`;
    const res = await request(server).get('/api/health').set('Origin', origin);

    expect(res.headers['access-control-allow-credentials']).toBe('true');
  });

  it('sends Access-Control-Allow-Credentials: true for an allowed origin (DORKOS_CORS_ORIGIN env path)', async () => {
    process.env.DORKOS_CORS_ORIGIN = 'http://localhost:5173';
    const envAdmission = new MainRequestAdmission();
    const res = await request(localTarget.mount(composedListener(envAdmission)))
      .get('/api/health')
      .set('Origin', 'http://localhost:5173');

    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(res.headers['access-control-allow-credentials']).toBe('true');
  });

  it('rejects requests from unknown origins', async () => {
    const res = await request(server).get('/api/health').set('Origin', 'https://evil.example.com');

    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('accepts requests from tunnel origin when tunnel is connected', async () => {
    (tunnelManager as unknown as Record<string, unknown>).status = {
      enabled: true,
      connected: true,
      url: 'https://abc123.ngrok-free.app',
      port: 4241,
      startedAt: new Date().toISOString(),
      authEnabled: false,
      tokenConfigured: true,
      domain: null,
    };

    const res = await request(server)
      .get('/api/health')
      .set('Origin', 'https://abc123.ngrok-free.app');

    expect(res.headers['access-control-allow-origin']).toBe('https://abc123.ngrok-free.app');
  });

  it('rejects tunnel origin when tunnel is disconnected', async () => {
    (tunnelManager as unknown as Record<string, unknown>).status = {
      enabled: false,
      connected: false,
      url: null,
      port: null,
      startedAt: null,
      authEnabled: false,
      tokenConfigured: false,
      domain: null,
    };

    const res = await request(server)
      .get('/api/health')
      .set('Origin', 'https://abc123.ngrok-free.app');

    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('allows requests with no origin (server-to-server)', async () => {
    const res = await request(server).get('/api/health');

    expect(res.status).not.toBe(403);
  });

  // Regression for the Docker host-port-remap bug: with `-p 4300:4242` (or an
  // `ssh -L` forward / reverse proxy) the browser loads the page on the remapped
  // port and requests same-origin assets with that port's Origin, which the
  // container's own `:4242` loopback allowlist does not contain. A request whose
  // Origin equals its own `${protocol}://${host}` is definitionally same-origin
  // and must be allowed without needing DORKOS_CORS_ORIGIN.
  it('accepts a same-origin request when the host port is remapped', async () => {
    const res = await request(server)
      .get('/api/health')
      .set('Host', 'localhost:9999')
      .set('Origin', 'http://localhost:9999');

    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:9999');
    expect(res.headers['access-control-allow-credentials']).toBe('true');
  });

  it('rejects a cross-origin request even when the Host matches the attacker target', async () => {
    // An attacker page at evil.com sends its own Origin with the victim's Host.
    // Same-origin only holds when Origin equals this request's own origin, so
    // this is rejected — the fix adds zero cross-origin exposure.
    const res = await request(server)
      .get('/api/health')
      .set('Host', 'localhost:9999')
      .set('Origin', 'https://evil.com');

    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('rejects a same-host request whose scheme differs (strict full-origin compare)', async () => {
    // Host localhost:9999 over plain http, but Origin claims https — the origins
    // differ by scheme, so this is not same-origin and must be rejected.
    const res = await request(server)
      .get('/api/health')
      .set('Host', 'localhost:9999')
      .set('Origin', 'https://localhost:9999');

    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('passes a CORS preflight for a remapped same-origin request', async () => {
    // The browser preflights non-simple requests (e.g. POST) before sending
    // them, so the same-origin allowance must hold on OPTIONS too, not just the
    // simple GETs above.
    const res = await request(server)
      .options('/api/health')
      .set('Host', 'localhost:9999')
      .set('Origin', 'http://localhost:9999')
      .set('Access-Control-Request-Method', 'POST');

    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:9999');
  });
});

// DOR-532. The same-origin allowance above is what a DNS-rebinding attacker
// rides: a page at `http://evil.com:4242` that re-points `evil.com` at 127.0.0.1
// is same-origin to the browser, so it needs no preflight and its Origin equals
// its own Host. `Host` is the header it cannot fake, and the guard mounted in
// `createApp()` reads it. These tests pin the wiring; the guard's own rules live
// in `middleware/__tests__/host-guard.test.ts`.
describe('Host guard on /api (DNS rebinding)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (tunnelManager as unknown as Record<string, unknown>).status = {
      enabled: false,
      connected: false,
      url: null,
      port: null,
      startedAt: null,
      authEnabled: false,
      tokenConfigured: false,
      domain: null,
    };
  });

  afterEach(() => {
    // `clearAllMocks` clears calls, NOT implementations. The login-on test below
    // makes `configManager.get` report `auth.enabled: true`, which switches the
    // guard off; left in place it followed the test around and turned the two
    // 403 assertions above green whenever the order put them afterwards.
    vi.mocked(configManager.get).mockReset();
  });

  it('rejects a rebound request whose Origin matches its own Host', async () => {
    const res = await request(server)
      .get('/api/health')
      .set('Host', 'evil.com:4242')
      .set('Origin', 'http://evil.com:4242');

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('host_not_allowed');
  });

  it('still allows a loopback request on a remapped port', async () => {
    const res = await request(server).get('/api/health').set('Host', 'localhost:9999');

    expect(res.status).toBe(200);
  });

  it('steps aside when login is on, because auth cookies are origin-scoped', async () => {
    vi.mocked(configManager.get).mockImplementation(((key: string) =>
      key === 'auth' ? { enabled: true } : undefined) as never);

    const res = await request(server).get('/api/health').set('Host', 'dorkos.example.com');

    expect(res.status).toBe(200);
  });
});

/**
 * One request to the listener, answered as soon as its head arrives: the event
 * stream never ends, so its headers are all a test can wait for. A body is read
 * only when the answer is not a stream.
 */
function answer(
  path: string,
  headers: Record<string, string>,
  method = 'GET'
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  const { port } = server.address() as AddressInfo;
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      const done = (body: string) => {
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body });
        req.destroy();
      };
      if (String(res.headers['content-type']).startsWith('text/event-stream')) return done('');
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (body += chunk));
      res.on('end', () => done(body));
      res.on('error', () => undefined);
    });
    req.on('error', (error) => {
      if (!req.destroyed) reject(error);
    });
    req.end();
  });
}

// DOR-3650 (Security, Nov 12). Remote Access's own state is read by the app from
// this computer or the person's own tunnel. A page on any other site must get no
// CORS grant to read it, and a rebound Host must not reach it at all. Its live
// changes ride `/api/events` (`tunnel_status`), so that stream is held to the same.
describe('Remote Access reads refuse a foreign page and a foreign Host (DOR-3650)', () => {
  const READS = ['/api/tunnel/status', '/api/events'];

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.DORKOS_CORS_ORIGIN;
    vi.mocked(configManager.get).mockReset();
    // Connected, so the tunnel's own origin is allowed and only the foreign one is not.
    (tunnelManager as unknown as Record<string, unknown>).status = {
      enabled: true,
      connected: true,
      url: 'https://abc123.ngrok-free.app',
      port: 4241,
      startedAt: new Date().toISOString(),
      authEnabled: false,
      tokenConfigured: true,
      domain: null,
    };
  });

  it.each(READS)('%s grants no CORS to a foreign origin', async (path) => {
    const res = await answer(path, { Origin: 'https://evil.example.com' });

    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    expect(res.headers['access-control-allow-credentials']).toBeUndefined();
  });

  it.each(READS)('%s passes no preflight for a foreign origin', async (path) => {
    const res = await answer(
      path,
      { Origin: 'https://evil.example.com', 'Access-Control-Request-Method': 'GET' },
      'OPTIONS'
    );

    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it.each(READS)('%s still grants CORS to the tunnel’s own origin', async (path) => {
    const res = await answer(path, { Origin: 'https://abc123.ngrok-free.app' });

    expect(res.headers['access-control-allow-origin']).toBe('https://abc123.ngrok-free.app');
  });

  it.each(READS)('%s refuses a foreign Host', async (path) => {
    const res = await answer(path, { Host: 'evil.com:4242', Origin: 'http://evil.com:4242' });

    expect(res.status).toBe(403);
    expect(JSON.parse(res.body).code).toBe('host_not_allowed');
  });
});
