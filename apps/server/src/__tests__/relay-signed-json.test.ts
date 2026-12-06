/** @vitest-environment node */
import { createHmac, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createDb, runMigrations, type Db } from '@dorkos/db';
import {
  AdapterRegistry,
  WebhookAdapter,
  type RelayCore,
  type RelayPublisher,
} from '@dorkos/relay';
import { problemBody } from '@dorkos/http-kit';
import { env } from '../env.js';

/** The one problem every unverified webhook request gets, byte for byte (DOR-3650). */
const INVALID_SIGNATURE = problemBody('invalid_signature', {
  detail: 'The signature, time or nonce didn’t check out.',
});
import { createRelayWebhookRoutes, relayWebhookBodyRule } from '../routes/relay-webhooks.js';
import { composedListener } from '../http/__tests__/composed-listener.js';
import { frontDoorListener } from '../http/front-door.js';
import { composeFrontDoor } from '../http/hono-api.js';
import { readJsonBody } from '@dorkos/http-kit';
import type { Context } from 'hono';
import type { ApiEnv } from '../http/api-chain.js';
import { honoGroupListener } from '../http/__tests__/hono-group-listener.js';
import type { HonoApiDeps } from '../http/hono-api.js';
import type { AdapterManager } from '../services/relay/adapter-manager.js';
import { MainRequestAdmission } from '../services/core/lifecycle/main-request-admission.js';
import { initConfigManager, configManager } from '../services/core/config-manager.js';
import { initAuth } from '../services/core/auth/index.js';
import { currentAuditActor } from '../services/record/audit/audit-context.js';

// Real app middleware, receiver, registry-started adapter and cryptography.
// Only the downstream publisher and manager's lookup facade are test doubles;
// no signature or inbound implementation is replaced. Requests send literal UTF-8
// strings because superagent serializes a Buffer object when Content-Type is JSON.
const target = swappableServer();
const SECRET = 'signed-json-fixture-secret-at-least-sixteen';
const ADAPTER_ID = 'signed-json';
const SUBJECT = 'relay.webhook.signed-json';
const URL = `/api/relay/webhooks/${ADAPTER_ID}`;
const EXACT = Buffer.from('{\n  "event": "push", "text": "café 🚀", "count": 1\n}\n', 'utf8');
let home: string;
let db: Db;
let registry: AdapterRegistry;
let adapter: WebhookAdapter;
let admission: MainRequestAdmission;
let manager: AdapterManager;
let inbound: MockInstance<WebhookAdapter['handleInbound']>;
const publish = vi.fn<RelayPublisher['publish']>(async () => ({
  messageId: 'fixture-message',
  deliveredTo: 1,
}));
const publisher: RelayPublisher = {
  publish,
  onSignal: () => () => {},
  subscribe: () => () => {},
};

/** Sign the actual UTF-8 body bytes, not a parsed/reserialized representation. */
function signed(
  body = EXACT,
  nonce = randomUUID(),
  timestamp = String(Math.floor(Date.now() / 1000))
) {
  return {
    'X-Signature': createHmac('sha256', SECRET).update(`${timestamp}.`).update(body).digest('hex'),
    'X-Timestamp': timestamp,
    'X-Nonce': nonce,
  };
}

/** The Relay routes over the fixture publisher and manager, as the server hands them over. */
function relayDeps(): HonoApiDeps {
  return {
    relay: {
      relayCore: publisher as unknown as RelayCore,
      adapterManager: manager,
      isRoomSession: () => false,
    },
  };
}

/** The webhook receiver alone, behind the `/api` chain and its raw-bytes body rule. */
function standaloneReceiver() {
  return honoGroupListener(
    { path: '/api/relay', routes: createRelayWebhookRoutes(manager) },
    { bodyRules: [relayWebhookBodyRule] }
  );
}

/** Send literal UTF-8 so application/json does not reserialize a Buffer wrapper. */
function send(body = EXACT, headers = signed(body)) {
  return request(target.server)
    .post(URL)
    .set('Content-Type', 'application/json')
    .set(headers)
    .send(body.toString('utf8'));
}

beforeAll(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'relay-signed-json-'));
  initConfigManager(home);
  db = createDb(path.join(home, 'auth.db'));
  runMigrations(db);
  initAuth(db, home);
});

beforeEach(async () => {
  configManager.set('auth', { enabled: false });
  publish.mockClear();
  registry = new AdapterRegistry();
  registry.setRelay(publisher);
  adapter = new WebhookAdapter(ADAPTER_ID, {
    inbound: { subject: SUBJECT, secret: SECRET },
    outbound: { url: 'http://127.0.0.1:9/not-used', secret: SECRET },
  });
  await registry.register(adapter);
  inbound = vi.spyOn(adapter, 'handleInbound'); // Default spy calls the real method.
  manager = {
    getRegistry: () => registry,
    getAdapter: (id: string) =>
      id === ADAPTER_ID
        ? {
            config: { id, type: 'webhook', enabled: true },
            status: adapter.getStatus(),
          }
        : undefined,
  } as unknown as AdapterManager;
  admission = new MainRequestAdmission();
  const app = composeFrontDoor(admission, relayDeps());
  // Probes beside the real routes: what the chain parsed for each path.
  const echo = (c: Context<ApiEnv>) => {
    const parsed = readJsonBody(c);
    return c.json({ body: parsed, isBuffer: Buffer.isBuffer(parsed) });
  };
  app.all('/api/relay/webhooks-neighbor', echo);
  app.put(URL, echo);
  app.post('/api/ordinary-json-probe', echo);
  target.mount(frontDoorListener(app));
});

afterEach(async () => {
  await registry.shutdown(); // Clears the real adapter's nonce pruning timer.
  vi.restoreAllMocks();
  configManager.set('auth', { enabled: false });
});

afterAll(async () => {
  db.$client.close();
  await fs.rm(home, { recursive: true, force: true });
});

describe('signed Relay JSON through the finalized application', () => {
  it('preserves whitespace and Unicode bytes for a real HMAC receiver', async () => {
    const headers = signed();
    const result = await request(target.server)
      .post(URL)
      .set('Content-Type', 'application/json')
      .set(headers)
      .send(EXACT.toString('utf8'));
    expect(inbound).toHaveBeenCalledTimes(1);
    expect(result.status).toBe(200);
    expect(inbound.mock.calls[0]![0]).toEqual(EXACT);
    expect(Buffer.isBuffer(inbound.mock.calls[0]![0])).toBe(true);
    expect(publish).toHaveBeenCalledExactlyOnceWith(
      SUBJECT,
      {
        type: 'webhook',
        data: JSON.parse(EXACT.toString()),
        metadata: { platform: 'webhook', adapterId: ADAPTER_ID, nonce: headers['X-Nonce'] },
        responseContext: { platform: 'webhook' },
      },
      { from: `relay.webhook.${ADAPTER_ID}` }
    );
  });

  it('keeps ordinary JSON parsed through the app', async () => {
    const response = await request(target.server)
      .post('/api/ordinary-json-probe')
      .send({ ordinary: 'café 🚀' });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ body: { ordinary: 'café 🚀' }, isBuffer: false });
    expect(inbound).toHaveBeenCalledTimes(0);
  });

  it('verifies signed malformed JSON before parsing and consumes only verified nonces', async () => {
    const malformed = Buffer.from('{broken');
    const headers = signed(malformed);
    const response = await send(malformed, headers);
    // Signed, so the sender is told its body isn't JSON (not the signature's 401).
    expect(response.status).toBe(400);
    expect(response.body.code).toBe('malformed_request');
    expect(inbound).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(0);
    const replay = await send(EXACT, signed(EXACT, headers['X-Nonce']));
    expect(replay.status).toBe(401);
    expect(replay.body).toEqual(INVALID_SIGNATURE);
    expect(inbound).toHaveBeenCalledTimes(2);
    expect(publish).toHaveBeenCalledTimes(0);

    const invalid = { ...signed(malformed), 'X-Signature': '0'.repeat(64) };
    const rejected = await send(malformed, invalid);
    expect(rejected.status).toBe(401);
    expect(rejected.body).toEqual(INVALID_SIGNATURE);
    expect(inbound).toHaveBeenCalledTimes(3);
    const control = await send(EXACT, signed(EXACT, invalid['X-Nonce']));
    expect(control.status).toBe(200);
    expect(inbound).toHaveBeenCalledTimes(4);
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('refuses a skipped raw parser body without treating it as a Buffer', async () => {
    const response = await request(target.server)
      .post(URL)
      .set(signed())
      .send(EXACT.toString('utf8'))
      .unset('Content-Type');
    // The flat refusal every unverified request gets, so it can't probe which ids run.
    expect(response.status).toBe(401);
    expect(response.body).toEqual(INVALID_SIGNATURE);
    expect(inbound).toHaveBeenCalledTimes(0);
    expect(publish).toHaveBeenCalledTimes(0);
    expect((await send()).status).toBe(200);
    expect(inbound).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it.each(['wrong-secret', 'changed-payload', 'changed-whitespace'] as const)(
    'refuses %s without publishing or consuming the nonce',
    async (kind) => {
      const headers = signed();
      let body = EXACT;
      if (kind === 'wrong-secret') {
        headers['X-Signature'] = createHmac('sha256', 'different-fixture-secret')
          .update(`${headers['X-Timestamp']}.`)
          .update(EXACT)
          .digest('hex');
      } else if (kind === 'changed-payload') {
        body = Buffer.from(EXACT.toString().replace('push', 'pull'));
      } else {
        body = Buffer.concat([EXACT, Buffer.from(' ')]);
      }
      const rejected = await send(body, headers);
      expect(rejected.status).toBe(401);
      expect(rejected.body).toEqual(INVALID_SIGNATURE);
      expect(inbound).toHaveBeenCalledTimes(1);
      expect(publish).toHaveBeenCalledTimes(0);
      const control = await send(EXACT, signed(EXACT, headers['X-Nonce']));
      expect(control.status).toBe(200);
      expect(inbound).toHaveBeenCalledTimes(2);
      expect(publish).toHaveBeenCalledTimes(1);
    }
  );

  it('accepts a signed request once and rejects its replay', async () => {
    const headers = signed();
    expect((await send(EXACT, headers)).status).toBe(200);
    const replay = await send(EXACT, headers);
    expect(replay.status).toBe(401);
    expect(replay.body).toEqual(INVALID_SIGNATURE);
    expect(inbound).toHaveBeenCalledTimes(2);
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it.each(['full-app', 'standalone-receiver'] as const)(
    'accepts more than 100kb but below 1mb in %s',
    async (composition) => {
      if (composition === 'standalone-receiver') target.mount(standaloneReceiver());
      const padding = 'x'.repeat(200 * 1024);
      const body = Buffer.from(JSON.stringify({ padding }));
      expect(body.length).toBeGreaterThan(100 * 1024);
      expect(body.length).toBeLessThan(1024 * 1024);
      const result = await send(body);
      expect(result.status).toBe(200);
      expect(inbound).toHaveBeenCalledTimes(1);
      expect(inbound.mock.calls[0]![0]).toEqual(body);
      expect(publish).toHaveBeenCalledTimes(1);
      expect(publish.mock.calls[0]![1]).toMatchObject({ data: { padding } });
    }
  );

  it.each(['full-app', 'standalone-receiver'] as const)(
    'refuses more than 1mb before adapter verification in %s',
    async (composition) => {
      if (composition === 'standalone-receiver') target.mount(standaloneReceiver());
      const body = Buffer.from(JSON.stringify({ padding: 'x'.repeat(1024 * 1024) }));
      const headers = signed(body);
      const result = await send(body, headers);
      expect(result.status).toBe(413);
      expect(result.body.code).toBe('request_too_large');
      expect(inbound).toHaveBeenCalledTimes(0);
      expect(publish).toHaveBeenCalledTimes(0);
      const control = await send(EXACT, signed(EXACT, headers['X-Nonce']));
      expect(control.status).toBe(200);
      expect(inbound).toHaveBeenCalledTimes(1);
      expect(publish).toHaveBeenCalledTimes(1);
    }
  );

  it('preserves ordinary malformed and oversized JSON responses', async () => {
    const malformed = await request(target.server)
      .post('/api/ordinary-json-probe')
      .set('Content-Type', 'application/json')
      .send('{broken');
    expect(malformed.status).toBe(400);
    expect(malformed.body.code).toBe('malformed_request');
    const oversized = await request(target.server)
      .post('/api/ordinary-json-probe')
      .send({ padding: 'x'.repeat(1024 * 1024) });
    expect(oversized.status).toBe(413);
    expect(oversized.body.code).toBe('request_too_large');
    expect(inbound).toHaveBeenCalledTimes(0);
    expect(publish).toHaveBeenCalledTimes(0);
  });

  it('keeps neighboring and non-POST Relay paths under normal JSON parsing', async () => {
    const body = { ordinary: 'café 🚀' };
    const neighbor = await request(target.server).post('/api/relay/webhooks-neighbor').send(body);
    const otherMethod = await request(target.server).put(URL).send(body);
    for (const result of [neighbor, otherMethod]) {
      expect(result.status).toBe(200);
      expect(result.body).toEqual({ body, isBuffer: false });
    }
    expect(inbound).toHaveBeenCalledTimes(0);
    expect(publish).toHaveBeenCalledTimes(0);
  });

  it('keeps the real login gate on signed JSON and accepts a real local session', async () => {
    configManager.set('auth', { enabled: true });
    const headers = signed();
    const rejected = await send(EXACT, headers);
    expect(rejected.status).toBe(401);
    expect(rejected.body).toEqual({ error: 'Unauthorized', code: 'AUTH_REQUIRED' });
    expect(inbound).toHaveBeenCalledTimes(0);
    expect(publish).toHaveBeenCalledTimes(0);

    const origin = `http://localhost:${env.DORKOS_PORT}`;
    const email = 'fixture' + '@' + 'dork.test';
    const password = 'fixture-password-not-an-operator-credential';
    const signup = await request(target.server)
      .post('/api/auth/sign-up/email')
      .set('Origin', origin)
      .send({ email, password, name: 'Fixture owner' });
    expect(signup.status).toBe(200);
    const signin = await request(target.server)
      .post('/api/auth/sign-in/email')
      .set('Origin', origin)
      .send({ email, password });
    expect(signin.status).toBe(200);
    const cookies = signin.headers['set-cookie'];
    expect(cookies).toBeDefined();
    const accepted = await request(target.server)
      .post(URL)
      .set('Content-Type', 'application/json')
      .set(headers)
      .set('Cookie', cookies)
      .send(EXACT.toString('utf8'));
    expect(accepted.status).toBe(200);
    expect(inbound).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('a sign-in cookie never makes the caller the person, even when it opens the gate (DOR-3650)', async () => {
    configManager.set('auth', { enabled: true });
    const origin = `http://localhost:${env.DORKOS_PORT}`;
    // The one account an install allows; an earlier case may have made it already.
    const email = 'fixture' + '@' + 'dork.test';
    const password = 'fixture-password-not-an-operator-credential';
    await request(target.server)
      .post('/api/auth/sign-up/email')
      .set('Origin', origin)
      .send({ email, password, name: 'Fixture owner' });
    const signin = await request(target.server)
      .post('/api/auth/sign-in/email')
      .set('Origin', origin)
      .send({ email, password });
    const kinds: Array<string | undefined> = [];
    const real = WebhookAdapter.prototype.handleInbound.bind(adapter);
    inbound.mockImplementation(async (body, headers) => {
      kinds.push(currentAuditActor()?.actor.kind);
      return real(body, headers);
    });
    const accepted = await request(target.server)
      .post(URL)
      .set('Content-Type', 'application/json')
      .set(signed())
      .set('Cookie', signin.headers['set-cookie'] ?? [])
      .send(EXACT.toString('utf8'));
    expect(accepted.status).toBe(200);
    expect(kinds).toHaveLength(1);
    expect(kinds[0]).not.toBe('person');
  });

  it.each([
    ['a bad signature', { 'X-Signature': 'forged' }],
    ['a stale timestamp', { 'X-Timestamp': String(Math.floor(Date.now() / 1000) - 3600) }],
    ['a missing nonce', { 'X-Nonce': '' }],
  ])('answers %s with the one flat 401 (DOR-3650)', async (_what, override) => {
    const result = await send(EXACT, { ...signed(), ...override } as ReturnType<typeof signed>);
    expect(result.status).toBe(401);
    expect(result.body).toEqual(INVALID_SIGNATURE);
    expect(publish).toHaveBeenCalledTimes(0);
  });

  it('answers an unknown webhook connection exactly like a bad signature (DOR-3650)', async () => {
    const result = await request(target.server)
      .post('/api/relay/webhooks/no-such-connection')
      .set('Content-Type', 'application/json')
      .set(signed())
      .send(EXACT.toString('utf8'));
    expect(result.status).toBe(401);
    expect(result.body).toEqual(INVALID_SIGNATURE);
  });

  it.each(['host', 'origin', 'admission'] as const)(
    'preserves the %s refusal ahead of adapter verification',
    async (gate) => {
      const headers = signed();
      let pending = request(target.server)
        .post(URL)
        .set('Content-Type', 'application/json')
        .set(headers);
      if (gate === 'host') pending = pending.set('Host', 'hostile.example');
      if (gate === 'origin') pending = pending.set('Origin', 'https://hostile.example');
      if (gate === 'admission') admission.close();
      const result = await pending.send(EXACT.toString('utf8'));
      expect(result.status).toBe(gate === 'admission' ? 503 : 403);
      expect(result.body.code).toBe(
        gate === 'host'
          ? 'host_not_allowed'
          : gate === 'admission'
            ? 'temporarily_unavailable'
            : 'origin_not_allowed'
      );
      expect(inbound).toHaveBeenCalledTimes(0);
      expect(publish).toHaveBeenCalledTimes(0);
      // The same listener/observer has a successful counterpart. Admission is
      // terminal, so build a fresh admitted app only for that control.
      if (gate === 'admission') {
        const controlAdmission = new MainRequestAdmission();
        target.mount(composedListener(controlAdmission, relayDeps()));
      }
      expect((await send(EXACT, headers)).status).toBe(200);
      expect(inbound).toHaveBeenCalledTimes(1);
      expect(publish).toHaveBeenCalledTimes(1);
    }
  );

  it('keeps empty typed bodies at the real receiver but refuses an untyped absent body', async () => {
    const empty = Buffer.alloc(0);
    const typed = await send(empty);
    // A signed empty body reaches the adapter, which reads it as not JSON.
    expect(typed.status).toBe(400);
    expect(typed.body.code).toBe('malformed_request');
    expect(inbound).toHaveBeenCalledTimes(1);
    expect(inbound.mock.calls[0]![0]).toEqual(empty);
    const untyped = await request(target.server).post(URL).set(signed(empty));
    expect(untyped.status).toBe(401);
    expect(inbound).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(0);
  });
});
