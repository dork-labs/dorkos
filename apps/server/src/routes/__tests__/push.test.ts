import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { RequestListener } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createDb, runMigrations, type Db } from '@dorkos/db';
import type { RequestUser } from '../../services/core/auth/index.js';
import { PushSubscriptionStore } from '../../services/notifications/push-subscription-store.js';
import { WebPushChannel } from '../../services/notifications/channels/web-push.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { pushDoorDomain } from '../../services/notifications/doors/push-door-capabilities.js';
import { serveProgramKeys } from '../../http/__tests__/program-keys.js';

// The routes are served through the `/api` chain, whose host guard and session
// gate read the login setting: off, as on a fresh install.
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: vi.fn(() => undefined), set: vi.fn() },
}));

const fixtureTarget = swappableServer();
const fixtureServer = fixtureTarget.server;

let db: Db;
let dorkHome: string;
let subscriptions: PushSubscriptionStore;
let channel: WebPushChannel;

/** A browser's subscribe body, as `PushSubscription.toJSON()` produces it. */
function subscribeBody(endpoint = 'https://fcm.googleapis.com/one') {
  return { endpoint, keys: { p256dh: 'pub-key', auth: 'auth-key' } };
}

/**
 * Serve the routes behind the real `/api` chain, with stand-ins for what the
 * session gate and the agent-identity resolver would put on `c.var`: a case has
 * to present exactly one credential.
 */
function buildApp(
  options: { user?: RequestUser; agentIdentity?: { agentId: string } } = {}
): RequestListener {
  // Every push door is a capability on the mount (DOR-4978).
  return honoGroupListener(
    capabilityGroup(pushDoorDomain, { pushDoorDeps: { subscriptions, channel } }),
    {
      before: async (c, next) => {
        if (options.user) c.set('user', options.user);
        if (options.agentIdentity) c.set('agentIdentity', options.agentIdentity as never);
        await next();
      },
    }
  );
}

/** An agent principal — the caller every route here must refuse. */
const AS_AGENT = { agentIdentity: { agentId: 'agent-1' } };

/** The mount's refusal of anyone but a person on a person's own read (Security R2). */
const PERSON_ONLY = { code: 'person_only', detail: 'Only a person can do that, not an agent.' };

/** A live key the gate verifies, as a program holding one sends it. */
const KEY = { bearer: 'push-reads-key-secret', keyId: 'key-push', userId: 'user-program' };

beforeEach(() => {
  db = createDb(':memory:');
  runMigrations(db);
  subscriptions = new PushSubscriptionStore(db);
  dorkHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-push-routes-'));
  channel = new WebPushChannel({
    dorkHome,
    subscriptions,
    sender: { sendNotification: vi.fn().mockResolvedValue({}) },
  });
});

afterEach(() => {
  fs.rmSync(dorkHome, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('GET /api/push/vapid-public-key', () => {
  it('answers with the key a browser needs to subscribe', async () => {
    const res = await request(fixtureTarget.mount(buildApp())).get('/api/push/vapid-public-key');

    expect(res.status).toBe(200);
    expect(typeof res.body.key).toBe('string');
    expect(res.body.key.length).toBeGreaterThan(0);
  });

  it('refuses an agent before the handler, and does not create a keypair for it', async () => {
    const res = await request(fixtureTarget.mount(buildApp(AS_AGENT))).get(
      '/api/push/vapid-public-key'
    );

    expect(res.status).toBe(403);
    expect(res.body).toMatchObject(PERSON_ONLY);
    // Reading the key GENERATES it on first call, so a refusal that had already
    // touched the disk would be a refusal with a side effect.
    expect(fs.existsSync(path.join(dorkHome, 'push', 'vapid.json'))).toBe(false);
  });
});

describe('POST /api/push/subscriptions', () => {
  it('remembers a browser and answers without echoing the endpoint back', async () => {
    const res = await request(fixtureTarget.mount(buildApp()))
      .post('/api/push/subscriptions')
      .send(subscribeBody());

    expect(res.status).toBe(200);
    expect(res.body.subscription.service).toBe('fcm.googleapis.com');
    // The endpoint is a capability: anybody holding it can push to that browser.
    expect(JSON.stringify(res.body)).not.toContain('/one');
    expect(subscriptions.all()).toHaveLength(1);
  });

  it('is idempotent by endpoint, so calling it on every load costs nothing', async () => {
    const app = buildApp();
    const first = await request(fixtureTarget.mount(app))
      .post('/api/push/subscriptions')
      .send(subscribeBody());
    const second = await request(fixtureServer)
      .post('/api/push/subscriptions')
      .send(subscribeBody());

    expect(second.body.subscription.id).toBe(first.body.subscription.id);
    expect(subscriptions.all()).toHaveLength(1);
  });

  it('refuses a body that is not a subscription', async () => {
    const res = await request(fixtureTarget.mount(buildApp()))
      .post('/api/push/subscriptions')
      .send({ endpoint: 'not-a-url', keys: {} });

    expect(res.status).toBe(400);
    expect(subscriptions.all()).toHaveLength(0);
  });

  it('refuses an agent, and stores nothing', async () => {
    const res = await request(fixtureTarget.mount(buildApp(AS_AGENT)))
      .post('/api/push/subscriptions')
      .send(subscribeBody());

    expect(res.status).toBe(403);
    expect(subscriptions.all()).toHaveLength(0);
  });

  it('refuses an agent or a key before reading the body, in the hand route’s words', async () => {
    const key = { user: { userId: 'u', credential: 'api-key', credentialId: 'k' } as RequestUser };
    for (const app of [buildApp(AS_AGENT), buildApp(key)]) {
      const res = await request(fixtureTarget.mount(app))
        .post('/api/push/subscriptions')
        .send({ endpoint: 'not-a-url' });
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({
        code: 'operator_only',
        detail:
          'Deciding which devices DorkOS may reach is something only you can do, from inside DorkOS.',
      });
    }
    expect(subscriptions.all()).toHaveLength(0);
  });
});

describe('GET /api/push/subscriptions', () => {
  it('lists every device, newest first, with no endpoints', async () => {
    subscriptions.upsert(subscribeBody('https://fcm.googleapis.com/older'));
    subscriptions.upsert(subscribeBody('https://web.push.apple.com/newer'));

    const res = await request(fixtureTarget.mount(buildApp())).get('/api/push/subscriptions');

    expect(res.status).toBe(200);
    expect(res.body.subscriptions.map((s: { service: string }) => s.service)).toEqual([
      'web.push.apple.com',
      'fcm.googleapis.com',
    ]);
    expect(JSON.stringify(res.body)).not.toContain('newer');
    expect(res.body.nextCursor).toBeNull();
  });

  it('comes a page at a time, and every page read in turn keeps the newest-first order', async () => {
    for (const host of ['a.example', 'b.example', 'c.example']) {
      subscriptions.upsert(subscribeBody(`https://${host}/device`));
    }
    const app = fixtureTarget.mount(buildApp());

    const first = await request(app).get('/api/push/subscriptions?limit=2');
    const second = await request(app).get(
      `/api/push/subscriptions?limit=2&cursor=${encodeURIComponent(first.body.nextCursor)}`
    );

    const services = [...first.body.subscriptions, ...second.body.subscriptions].map(
      (s: { service: string }) => s.service
    );
    expect(services).toEqual(subscriptions.list().map((s) => s.service));
    expect(services).toEqual(['c.example', 'b.example', 'a.example']);
    expect(second.body.nextCursor).toBeNull();
    const refused = await request(app).get('/api/push/subscriptions?cursor=not-ours');
    expect(refused.status).toBe(400);
  });

  it('refuses an agent — which devices can be buzzed is not a machine’s question', async () => {
    subscriptions.upsert(subscribeBody());

    const res = await request(fixtureTarget.mount(buildApp(AS_AGENT))).get(
      '/api/push/subscriptions'
    );

    expect(res.status).toBe(403);
    expect(res.body.subscriptions).toBeUndefined();
  });

  it('refuses an API key too, unlike the Inbox next door', async () => {
    // The Inbox lets a program READ history because that history is the
    // operator's own. A push device is a capability to make a phone buzz, which
    // is a different question with a different answer.
    const res = await request(
      fixtureTarget.mount(
        buildApp({
          user: {
            userId: 'u1',
            credential: 'api-key',
            credentialId: 'key-1',
          } as unknown as RequestUser,
        })
      )
    ).get('/api/push/subscriptions');

    expect(res.status).toBe(403);
  });
});

describe('DELETE /api/push/subscriptions/:id', () => {
  it('removes one device and leaves the rest alone', async () => {
    const keep = subscriptions.upsert(subscribeBody('https://fcm.googleapis.com/keep'));
    const drop = subscriptions.upsert(subscribeBody('https://fcm.googleapis.com/drop'));

    const res = await request(fixtureTarget.mount(buildApp())).delete(
      `/api/push/subscriptions/${drop.id}`
    );

    expect(res.status).toBe(200);
    expect(res.body.removed).toBe(1);
    expect(subscriptions.all().map((row) => row.id)).toEqual([keep.id]);
  });

  it('reports zero rather than 404 for a device that is already gone', async () => {
    // "Stop pushing to this device" is already true of a device with no row, and
    // a second window's list can be a moment out of date.
    const res = await request(fixtureTarget.mount(buildApp())).delete(
      '/api/push/subscriptions/never-existed'
    );

    expect(res.status).toBe(200);
    expect(res.body.removed).toBe(0);
  });

  it('refuses an agent, and removes nothing', async () => {
    const row = subscriptions.upsert(subscribeBody());

    const res = await request(fixtureTarget.mount(buildApp(AS_AGENT))).delete(
      `/api/push/subscriptions/${row.id}`
    );

    expect(res.status).toBe(403);
    expect(subscriptions.all()).toHaveLength(1);
  });
});

describe('the push reads refuse a program holding a live key (Security R2)', () => {
  it('refuses the key on both reads before the handler, on the REST path', async () => {
    subscriptions.upsert(subscribeBody());
    const close = await serveProgramKeys([KEY]);
    try {
      const app = fixtureTarget.mount(buildApp());
      for (const url of ['/api/push/vapid-public-key', '/api/push/subscriptions']) {
        const res = await request(app).get(url).set('Authorization', `Bearer ${KEY.bearer}`);
        expect(res.status, url).toBe(403);
        expect(res.body, url).toMatchObject(PERSON_ONLY);
        expect(res.body.subscriptions, url).toBeUndefined();
      }
      expect(fs.existsSync(path.join(dorkHome, 'push', 'vapid.json'))).toBe(false);
    } finally {
      close();
    }
  });
});
