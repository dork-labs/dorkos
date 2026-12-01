import { MainRequestAdmission } from '../../services/core/lifecycle/main-request-admission.js';
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import http from 'http';
import type { AddressInfo } from 'net';

// Exercises the real serve + sign routes end-to-end: real boundary confinement,
// the real token signer (so token auth is the actual security boundary), and a
// real preview listener in front of a real localhost upstream. Config/tunnel are
// stubbed so createApp builds without a live server. What the listener itself
// does with a request is covered in services/workbench-serve/__tests__.

vi.mock('../../services/core/tunnel-manager.js', () => ({
  tunnelManager: {
    status: { enabled: false, connected: false, url: null, port: null, startedAt: null },
  },
}));

// The real gate, wrapped so one test can stand in a signed-in session: a
// request through the tunnel is another device and must sign in.
vi.mock('../../services/core/auth/session-gate.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/core/auth/session-gate.js')>();
  return { ...actual, decideSessionGate: vi.fn(actual.decideSessionGate) };
});
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: vi.fn().mockReturnValue(null), set: vi.fn() },
}));

import request from '@dorkos/test-utils/supertest';
import { listeningServer } from '@dorkos/test-utils/listening-server';
import { composedListener } from '../../http/__tests__/composed-listener.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { workbenchPortCheckDomain } from '../../services/core/runtime-doors/port-check-capability.js';
import { isPersonalComputer } from '../../services/core/server-role/role-checks.js';
import { initBoundary } from '../../lib/boundary.js';
import { WORKBENCH } from '../../config/constants.js';
import {
  probeLoopbackPort,
  previewListeners,
  PreviewPortExhaustedError,
  workbenchTokenSigner,
} from '../../services/workbench-serve/index.js';
import { tunnelManager } from '../../services/core/tunnel-manager.js';
import { decideSessionGate } from '../../services/core/auth/session-gate.js';
import { registerClaudeCodeFacts } from '../../startup/register-claude-code-facts.js';

// What the server's startup registers (DOR-4928): unregistered, the protected-path policy
// refuses every path and turn code knows no Claude transcript.
registerClaudeCodeFacts();

let root: string;
let outside: string;
const admission = new MainRequestAdmission();
// Routed as the running server routes: the moved groups answer from Hono.
const testServer = listeningServer(composedListener(admission));
// The port check is `workbench.check_port` on the capability mount (DOR-4978).
const portCheckServer = listeningServer(
  honoGroupListener(
    capabilityGroup(workbenchPortCheckDomain, {
      portCheckDeps: { probe: probeLoopbackPort, personalComputer: isPersonalComputer },
    })
  )
);

beforeAll(async () => {
  // realpath so the served root matches the canonical boundary (macOS symlinks
  // /var → /private/var); the sign route canonicalizes cwd the same way at mint.
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'wb-serve-')));
  await fs.writeFile(path.join(root, 'index.html'), '<h1>hello preview</h1>', 'utf8');
  await fs.writeFile(
    path.join(root, 'page.html'),
    '<html><head><title>t</title></head><body><h1>hi</h1></body></html>',
    'utf8'
  );
  await fs.writeFile(path.join(root, 'style.css'), 'body{color:red}', 'utf8');
  await fs.writeFile(path.join(root, 'image.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  await fs.writeFile(path.join(root, 'document.pdf'), '%PDF-1.7');
  await fs.writeFile(path.join(root, 'opaque.bin'), 'opaque');
  // A file OUTSIDE the served root, to prove the path-escape rejection is real.
  outside = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'wb-outside-')));
  await fs.writeFile(path.join(outside, 'secret.txt'), 'TOP SECRET', 'utf8');
  await initBoundary(root);
});

afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true });
  await fs.rm(outside, { recursive: true, force: true });
});

describe('POST /api/workbench/sign', () => {
  it('mints a serve URL for a cwd within the boundary, and that URL serves the file', async () => {
    const sign = await request(testServer)
      .post('/api/workbench/sign')
      .send({ kind: 'serve', cwd: root });
    expect(sign.status).toBe(200);
    expect(sign.body.url).toContain('/api/workbench/serve/');
    expect(sign.body.url).toContain('/index.html');

    // Follow the minted URL (strip origin — supertest targets the same app).
    const servePath = sign.body.url.slice(sign.body.url.indexOf('/api/'));
    const served = await request(testServer).get(servePath);
    expect(served.status).toBe(200);
    expect(served.text).toContain('hello preview');
    // Served content must never be sniffed into an executable type.
    expect(served.headers['x-content-type-options']).toBe('nosniff');
  });

  it('rejects minting a serve URL for a cwd outside the boundary (403)', async () => {
    const res = await request(testServer)
      .post('/api/workbench/sign')
      .send({ kind: 'serve', cwd: outside });
    expect(res.status).toBe(403);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body).toMatchObject({
      code: 'outside_boundary',
      detail: 'Pick a folder inside the ones DorkOS may use.',
    });
  });

  it('rejects a proxy port outside the valid range — no arbitrary target (400)', async () => {
    const res = await request(testServer)
      .post('/api/workbench/sign')
      .send({ kind: 'proxy', port: 70000 });
    expect(res.status).toBe(400);
  });
});

describe('POST /api/workbench/port-checks', () => {
  let upstream: http.Server;
  let upstreamPort: number;

  beforeAll(async () => {
    upstream = http.createServer((_req, res) => res.end('ok'));
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    upstreamPort = (upstream.address() as AddressInfo).port;
  });

  afterAll(() => {
    upstream.close();
  });

  it('reports a port with a server on it as listening', async () => {
    const res = await request(portCheckServer)
      .post('/api/workbench/port-checks')
      .send({ port: upstreamPort });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ listening: true });
  });

  it('reports a port with nothing on it as not listening', async () => {
    // Bind a port, read it, then release it: nothing else can have claimed it in
    // the microseconds since, so "closed" is a fact rather than a guess.
    const probe = http.createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const deadPort = (probe.address() as AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));

    const res = await request(portCheckServer)
      .post('/api/workbench/port-checks')
      .send({ port: deadPort });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ listening: false });
  });

  it('finds a server bound only to IPv6 loopback', async () => {
    // A dev server that binds "localhost" can land on ::1 alone, and the browser
    // resolves "localhost" for itself when it loads the frame. Probing IPv4 only
    // would call such a server dead while the frame renders it perfectly.
    const v6 = http.createServer((_req, res) => res.end('ok'));
    const bound = await new Promise<boolean>((resolve) => {
      v6.once('error', () => resolve(false));
      v6.listen(0, '::1', () => resolve(true));
    });
    if (!bound) {
      // A runner with no IPv6 loopback cannot answer this question either way.
      // Skipping is honest; passing on a listener that never bound would not be.
      v6.close();
      return;
    }
    try {
      const port = (v6.address() as AddressInfo).port;
      const res = await request(portCheckServer).post('/api/workbench/port-checks').send({ port });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ listening: true });
    } finally {
      await new Promise<void>((resolve) => v6.close(() => resolve()));
    }
  });

  it('rejects a port outside the valid range (400)', async () => {
    expect(
      (await request(portCheckServer).post('/api/workbench/port-checks').send({ port: 70000 }))
        .status
    ).toBe(400);
    expect(
      (await request(portCheckServer).post('/api/workbench/port-checks').send({ port: 0 })).status
    ).toBe(400);
    expect(
      (await request(portCheckServer).post('/api/workbench/port-checks').send({})).status
    ).toBe(400);
  });
});

describe('GET /api/workbench/serve/:token/*', () => {
  const validToken = () => workbenchTokenSigner.mint({ kind: 'serve', cwd: root });

  it.each(['index.html', 'image.svg', 'document.pdf', 'opaque.bin', 'style.css'])(
    'isolates %s at the response boundary, including direct navigation',
    async (file) => {
      const res = await request(testServer).get(`/api/workbench/serve/${validToken()}/${file}`);
      expect(res.status).toBe(200);
      const policy = res.headers['content-security-policy'];
      expect(policy).toContain('sandbox allow-scripts allow-forms allow-popups allow-modals;');
      expect(policy).not.toContain('allow-same-origin');
      expect(policy).toContain("frame-ancestors 'self'");
      expect(res.headers['x-frame-options']).toBeUndefined();
    }
  );

  it('allows concrete desktop and live tunnel app origins, excluding wildcard config', async () => {
    const previous = process.env.DORKOS_CORS_ORIGIN;
    process.env.DORKOS_CORS_ORIGIN = 'http://localhost:5199,https://*.example.com,null';
    tunnelManager.status.url = 'https://isolation.ngrok.app';
    try {
      const res = await request(testServer).get(`/api/workbench/serve/${validToken()}/index.html`);
      expect(res.headers['content-security-policy']).toContain('http://localhost:5199');
      expect(res.headers['content-security-policy']).toContain('https://isolation.ngrok.app');
      expect(res.headers['content-security-policy']).not.toContain('*');
      expect(res.headers['content-security-policy']).not.toContain('null');
    } finally {
      if (previous === undefined) delete process.env.DORKOS_CORS_ORIGIN;
      else process.env.DORKOS_CORS_ORIGIN = previous;
      tunnelManager.status.url = null;
    }
  });

  it('serves a relative asset within the cwd, with no-referrer so the token URL cannot leak', async () => {
    const res = await request(testServer).get(`/api/workbench/serve/${validToken()}/style.css`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/css');
    expect(res.text).toContain('color:red');
    // The signed bearer token lives in the URL path — never leak it via Referer.
    expect(res.headers['referrer-policy']).toBe('no-referrer');
  });

  it('rejects an EXPIRED token with 401', async () => {
    // Mint with a past `now` so exp is already behind the real clock.
    const expired = workbenchTokenSigner.mint(
      { kind: 'serve', cwd: root },
      Date.now() - WORKBENCH.SIGNED_URL_TTL_MS - 1000
    );
    const res = await request(testServer).get(`/api/workbench/serve/${expired}/index.html`);
    expect(res.status).toBe(401);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body).toMatchObject({
      code: 'unauthenticated',
      detail: 'This preview link expired. Open the preview again.',
    });
  });

  it('rejects a FORGED token (tampered signature) with 403', async () => {
    const token = validToken();
    const dot = token.indexOf('.');
    // Tamper the FIRST signature character, never the last. A 32-byte HMAC
    // base64url-encodes to 43 characters — 258 bits of alphabet for 256 bits of
    // data — so the final character carries 2 bits that decoding throws away,
    // and two different trailing characters can decode to the SAME signature.
    // Tampering there leaves a measured ~6% flake where the "forged" token is
    // byte-identical to the valid one and the route correctly returns 200.
    // Every bit of the first character is significant, so this always differs.
    const sigHead = token[dot + 1];
    const forged = `${token.slice(0, dot + 1)}${sigHead === 'A' ? 'B' : 'A'}${token.slice(dot + 2)}`;
    expect(forged).not.toBe(token);
    const res = await request(testServer).get(`/api/workbench/serve/${forged}/index.html`);
    expect(res.status).toBe(403);
  });

  it('rejects a path escape (../) out of the cwd even with a valid token (403)', async () => {
    // Encode the traversal so it survives URL routing and lands in the splat.
    const escape = encodeURIComponent(`../${path.basename(outside)}/secret.txt`);
    const res = await request(testServer).get(`/api/workbench/serve/${validToken()}/${escape}`);
    expect(res.status).toBe(403);
    expect(res.text).not.toContain('TOP SECRET');
  });

  it('rejects a proxy-scoped token on the serve route (403 wrong scope)', async () => {
    const proxyToken = workbenchTokenSigner.mint({ kind: 'proxy', port: 5173 });
    const res = await request(testServer).get(`/api/workbench/serve/${proxyToken}/index.html`);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({
      code: 'forbidden',
      detail: 'This link isn’t a file preview link.',
    });
  });
});

describe('GET /api/workbench/serve — DevTools shim injection (DOR-213)', () => {
  const validToken = () => workbenchTokenSigner.mint({ kind: 'serve', cwd: root });

  it('injects the shim as the first <head> child of an HTML file, with a recomputed Content-Length', async () => {
    const res = await request(testServer).get(`/api/workbench/serve/${validToken()}/page.html`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.text).toMatch(/<head><script>/);
    expect(res.text).toContain('__dorkosDevtools');
    expect(res.text).toContain('dorkos-doc');
    expect(res.text).toContain('<h1>hi</h1>');
    // Length must reflect the injected body, not the on-disk file size.
    expect(Number(res.headers['content-length'])).toBe(Buffer.byteLength(res.text));
  });

  // Real signed HTTP route, with raw chunks so invalid UTF8 cannot be hidden by decoding.
  const rawSigned = (
    name: string
  ): Promise<{ status: number; headers: http.IncomingHttpHeaders; bytes: Buffer }> =>
    new Promise((resolve, reject) => {
      const address = testServer.address() as AddressInfo;
      const req = http.get(
        {
          hostname: '127.0.0.1',
          port: address.port,
          path: `/api/workbench/serve/${validToken()}/${name}`,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('error', reject);
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              bytes: Buffer.concat(chunks),
            })
          );
        }
      );
      req.on('error', reject);
    });

  it('serves invalid UTF8 HTML with its exact original bytes and safety headers', async () => {
    const original = Buffer.concat([
      Buffer.from('<html><head></head><body>'),
      Buffer.from([0xff, 0xfe]),
      Buffer.from('</body></html>'),
    ]);
    await fs.writeFile(path.join(root, 'invalid-encoding.html'), original);
    const res = await rawSigned('invalid-encoding.html');
    expect(res.status).toBe(200);
    expect(res.bytes.equals(original)).toBe(true);
    expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['content-security-policy']).toContain('sandbox allow-scripts');
    expect(Number(res.headers['content-length'])).toBe(original.length);
  });

  it.each(['early', 'late'] as const)(
    'preserves signed HTML with an enforcing %s meta CSP instead of preceding or weakening it',
    async (position) => {
      const meta = '<meta http-equiv="content-security-policy" content="script-src \'none\'">';
      const script = '<script>window.user = true;</script>';
      const original = Buffer.from(
        `<html><head>${position === 'early' ? meta + script : script + meta}</head><body>Original</body></html>`
      );
      const name = `meta-csp-${position}.html`;
      await fs.writeFile(path.join(root, name), original);
      const res = await rawSigned(name);
      expect(res.status).toBe(200);
      expect(res.bytes.equals(original)).toBe(true);
      expect(res.bytes.toString()).not.toContain('dorkos-doc');
      expect(res.bytes.toString()).not.toContain('__dorkosDevtools');
      expect(res.headers['content-security-policy']).toContain(
        'sandbox allow-scripts allow-forms allow-popups allow-modals; frame-ancestors'
      );
      expect(res.headers['referrer-policy']).toBe('no-referrer');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(Number(res.headers['content-length'])).toBe(original.length);
    }
  );

  it('streams signed cap+1 HTML unchanged, with the actual original length and no SDK', async () => {
    const start = '<html><head></head><body>';
    const end = '</body></html>';
    const original = Buffer.from(
      start +
        'x'.repeat(WORKBENCH.PREVIEW_HTML_INJECT_MAX_BYTES + 1 - start.length - end.length) +
        end
    );
    await fs.writeFile(path.join(root, 'over-cap.html'), original);
    const res = await rawSigned('over-cap.html');
    expect(res.status).toBe(200);
    expect(res.bytes.equals(original)).toBe(true);
    expect(res.bytes.toString()).not.toContain('dorkos-doc');
    expect(res.bytes.toString()).not.toContain('__dorkosDevtools');
    expect(Number(res.headers['content-length'])).toBe(original.length);
    expect(res.headers['content-security-policy']).toContain('sandbox allow-scripts');
  });

  it('bounds a file that grows between stat and read, closes its handle and streams raw bytes without a stale length', async () => {
    const name = 'growing.html';
    const target = path.join(root, name);
    const initial = Buffer.from('<html><head></head><body>Original</body></html>');
    const growth = Buffer.alloc(WORKBENCH.PREVIEW_HTML_INJECT_MAX_BYTES + 1, 'x');
    await fs.writeFile(target, initial);
    const originalOpen = fs.open.bind(fs);
    let grew = false;
    let closeCalls = () => 0;
    let restoreClose = () => {};
    const opened = vi.spyOn(fs, 'open').mockImplementation(async (filename, flags, mode) => {
      const handle = await originalOpen(filename, flags, mode);
      if (filename === target && flags === 'r' && !grew) {
        grew = true;
        const close = vi.spyOn(handle, 'close');
        closeCalls = () => close.mock.calls.length;
        restoreClose = () => {
          close.mockRestore();
        };
        await fs.appendFile(target, growth);
      }
      return handle;
    });
    try {
      const res = await rawSigned(name);
      expect(grew).toBe(true);
      expect(closeCalls()).toBe(1);
      expect(res.status).toBe(200);
      expect(res.bytes.equals(Buffer.concat([initial, growth]))).toBe(true);
      expect(res.headers['content-length']).toBeUndefined();
      expect(res.bytes.toString()).not.toContain('dorkos-doc');
      expect(res.bytes.toString()).not.toContain('__dorkosDevtools');
    } finally {
      opened.mockRestore();
      restoreClose();
    }
  });

  it('leaves a non-HTML asset byte-for-byte unchanged (no shim, no length change)', async () => {
    const res = await request(testServer).get(`/api/workbench/serve/${validToken()}/style.css`);
    expect(res.status).toBe(200);
    expect(res.text).toBe('body{color:red}');
    expect(res.text).not.toContain('__dorkosDevtools');
    expect(Number(res.headers['content-length'])).toBe(Buffer.byteLength('body{color:red}'));
  });
});

describe('POST /api/workbench/sign — dev-server preview', () => {
  let upstream: http.Server;
  let upstreamPort: number;

  beforeAll(async () => {
    upstream = http.createServer((_req, res) => res.end('<h1>dev server</h1>'));
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    upstreamPort = (upstream.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await previewListeners.close();
    upstream.close();
  });

  afterEach(() => {
    tunnelManager.status.url = null;
    vi.restoreAllMocks();
  });

  it('answers with a preview origin on the host the caller reached, not the API port', async () => {
    const res = await request(testServer)
      .post('/api/workbench/sign')
      // Not `localhost`, so a hardcoded hostname would show up here. (A LAN or
      // Tailscale name would too, but the app's host guard rejects those before
      // the route sees them — that guard is tested in `trusted-origins`.)
      .set('Host', '127.0.0.1:4242')
      .send({ kind: 'proxy', port: upstreamPort });

    expect(res.status).toBe(200);
    const url = new URL(res.body.url);
    // The hostname the caller used, kept: telling a phone to load `localhost`
    // would point it at the phone.
    expect(url.hostname).toBe('127.0.0.1');
    expect(url.port).not.toBe('4242');
    expect(url.searchParams.get('__dorkos_preview')).toBeTruthy();
  });

  it('reuses one listener for one dev server', async () => {
    const first = await request(testServer)
      .post('/api/workbench/sign')
      .send({ kind: 'proxy', port: upstreamPort });
    const second = await request(testServer)
      .post('/api/workbench/sign')
      .send({ kind: 'proxy', port: upstreamPort });

    expect(new URL(second.body.url).port).toBe(new URL(first.body.url).port);
  });

  it('says previews are unavailable through a tunnel instead of naming an unreachable port', async () => {
    tunnelManager.status.url = 'https://demo.ngrok.app';
    vi.mocked(decideSessionGate).mockResolvedValueOnce({
      allowed: true,
      user: { userId: 'owner', credential: 'cookie' },
    });

    const res = await request(testServer)
      .post('/api/workbench/sign')
      .set('Host', 'demo.ngrok.app')
      .send({ kind: 'proxy', port: upstreamPort });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ url: null, unavailable: 'tunnel' });
  });

  it('says so when every preview port in the configured range is taken', async () => {
    vi.spyOn(previewListeners, 'acquire').mockRejectedValue(
      new PreviewPortExhaustedError({ from: 4243, to: 4243 })
    );

    const res = await request(testServer)
      .post('/api/workbench/sign')
      .send({ kind: 'proxy', port: upstreamPort });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ url: null, unavailable: 'no-port' });
  });
});

describe('POST /api/workbench/bridge — why a served page has no frame scripts (DOR-3131)', () => {
  const token = () => workbenchTokenSigner.mint({ kind: 'serve', cwd: root });
  const ask = (filePath: string, cwd = root) =>
    request(testServer).post('/api/workbench/bridge').send({ kind: 'serve', cwd, path: filePath });

  it('says the scripts went into a page whose body is hundreds of inline SVG icons', async () => {
    const icons = Array.from({ length: 300 }, (_, n) => `<svg><path d="M${n} 0"/></svg>`).join('');
    await fs.writeFile(
      path.join(root, 'icons.html'),
      `<!doctype html><html><head><title>icons</title></head><body>${icons}</body></html>`
    );
    const served = await request(testServer).get(`/api/workbench/serve/${token()}/icons.html`);
    expect(served.text).toMatch(/^<!doctype html><html><head><script>/);
    const res = await ask('icons.html');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ bridge: 'added' });
    // Named absolutely, it is the same page.
    expect((await ask(path.join(root, 'icons.html'))).body).toEqual({ bridge: 'added' });
  });

  it('gives the stable reason for a page it served unchanged', async () => {
    await fs.writeFile(
      path.join(root, 'policy.html'),
      '<html><head><meta http-equiv="content-security-policy" content="script-src \'none\'"></head><body></body></html>'
    );
    await fs.writeFile(path.join(root, 'fragment.html'), '<div>no head</div>');
    await fs.writeFile(
      path.join(root, 'big.html'),
      `<html><head></head><body>${'x'.repeat(WORKBENCH.PREVIEW_HTML_INJECT_MAX_BYTES)}</body></html>`
    );
    await request(testServer).get(`/api/workbench/serve/${token()}/policy.html`);
    await request(testServer).get(`/api/workbench/serve/${token()}/fragment.html`);
    await request(testServer).get(`/api/workbench/serve/${token()}/big.html`);
    expect((await ask('policy.html')).body).toEqual({ bridge: 'refused', reason: 'csp' });
    expect((await ask('fragment.html')).body).toEqual({ bridge: 'refused', reason: 'no-head' });
    expect((await ask('big.html')).body).toEqual({ bridge: 'refused', reason: 'oversize' });
  });

  it('knows nothing about a page it has not served, or one outside the folder', async () => {
    await fs.writeFile(path.join(root, 'never-served.html'), '<html><head></head></html>');
    expect((await ask('never-served.html')).body).toEqual({ bridge: 'unknown' });
    expect((await ask('../secret.txt')).body).toEqual({ bridge: 'unknown' });
    expect((await ask('secret.txt', outside)).body).toEqual({ bridge: 'unknown' });
  });

  it('rejects a malformed request (400)', async () => {
    const res = await request(testServer)
      .post('/api/workbench/bridge')
      .send({ kind: 'proxy', port: 0, path: '/' });
    expect(res.status).toBe(400);
  });
});

describe('GET /api/workbench/serve never serves a protected file (DOR-4060)', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('refuses the data folder’s host.key in a served folder, and still serves a page', async () => {
    // The served folder stands in for the data folder: a fixture with a dummy value.
    vi.stubEnv('DORK_HOME', root);
    await fs.writeFile(path.join(root, 'host.key'), 'TOKEN=dor-4060-dummy-canary');
    const sign = await request(testServer)
      .post('/api/workbench/sign')
      .send({ kind: 'serve', cwd: root });
    const servePath = sign.body.url.slice(sign.body.url.indexOf('/api/'));

    const refused = await request(testServer).get(servePath.replace(/index\.html$/, 'host.key'));
    expect(refused.status).toBe(403);
    expect(refused.headers['content-type']).toContain('application/problem+json');
    expect(refused.body.code).toBe('forbidden');
    expect(refused.text).not.toContain('dor-4060-dummy-canary');

    expect((await request(testServer).get(servePath)).status).toBe(200);
  });
});
