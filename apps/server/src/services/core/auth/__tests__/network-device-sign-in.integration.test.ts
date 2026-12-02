/**
 * @vitest-environment node
 *
 * Signing a device in over the network with a one-time code from this computer, what
 * that device may do, and how long it lasts (DOR-4744), through real Better
 * Auth and the real chain. Passkeys come from a software authenticator; no
 * real authenticator is ever reached.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RequestListener } from 'node:http';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq, isNull } from 'drizzle-orm';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { SoftAuthenticator } from '@dorkos/test-utils/soft-authenticator';
import { createDb, ownerFactors, runMigrations, session, type Db } from '@dorkos/db';

import { getAuth, initAuth, readOwnerAccount } from '../index.js';
import { createApiApp } from '../../../../http/api-chain.js';
import { mountBetterAuth } from '../../../../http/better-auth.js';
import { mountNetworkSignIn } from '../../../../http/sign-in/network-sign-in.js';
import { frontDoorListener } from '../../../../http/front-door.js';
import { honoRequestFacts } from '../../../../http/request-facts.js';
import { createDevicesRoutes } from '../../../../routes/devices.js';
import { createStepUpRoutes } from '../../../../routes/step-up.js';
import { MainRequestAdmission } from '../../lifecycle/main-request-admission.js';
import { configManager, initConfigManager } from '../../config-manager.js';
import { markIngress, type RequestIngress } from '../../remote/ingress-mark.js';
import { addPasskey } from '../factors/owner-factors.js';
import { passkeyOrigins } from '../factors/owner-passkeys.js';
import { networkTurnHeld } from '../sessions/network-turn-ceiling.js';
import {
  resetNetworkSignInForTests,
  NETWORK_SIGN_IN_CODE_TTL_MS,
} from '../sessions/network-sign-in-requests.js';
import { resetNetworkActivityForTests } from '../sessions/network-activity.js';
import { NETWORK_SESSION_IDLE_SECONDS } from '../sessions/session-route.js';
import { deviceIdOf, signOutSessionsAway } from '../sessions/signed-in-devices.js';
import { env } from '../../../../env.js';

const target = swappableServer();
const EMAIL = 'owner' + '@' + 'dork.test';
const PASSWORD = 'correct-horse-battery-staple';
const LOCAL = `localhost:${env.DORKOS_PORT}`;
const ORIGIN = `http://${LOCAL}`;
const INGRESS_HEADER = 'x-test-ingress';

/** The real chain, the devices routes, and a route that says whether a turn is held. */
function buildApp(): RequestListener {
  const app = createApiApp({
    admission: new MainRequestAdmission(),
    beforeBodyParsing: (early) => {
      mountBetterAuth(early, { auth: getAuth()!, maxAttempts: 1000 });
      mountNetworkSignIn(early, getAuth()!);
    },
  });
  app.route('/api/step-up', createStepUpRoutes());
  app.route('/api/devices', createDevicesRoutes());
  app.post('/api/sessions', (c) =>
    c.json({ user: c.get('user') ?? null, held: networkTurnHeld(honoRequestFacts(c)) })
  );
  const chain = frontDoorListener(app);
  return (req, res) => {
    const via = req.headers[INGRESS_HEADER];
    if (typeof via === 'string') markIngress(req, via as never);
    chain(req, res);
  };
}

/** Cookie pairs a response set. */
function cookiesOf(res: { headers: Record<string, unknown> }): string {
  return ((res.headers['set-cookie'] as string[] | undefined) ?? [])
    .map((value) => value.split(';')[0])
    .join('; ');
}

/** A JSON write from this server's own page, through one listener. */
function post(
  url: string,
  via: RequestIngress,
  cookie = '',
  method: 'post' | 'put' = 'post',
  host = LOCAL
) {
  let req = request(target.server)
    [method](url)
    .set('Host', host)
    .set('Origin', `http://${host}`)
    .set('Content-Type', 'application/json');
  if (cookie) req = req.set('Cookie', cookie);
  if (via !== 'direct') req = req.set(INGRESS_HEADER, via);
  return req;
}

let deskCookie = '';
let desk: SoftAuthenticator;
let db: Db;
let tmpDir: string;

/** The desk's passkey answering a challenge, as the browser sends it. */
function passkeyResponse(challenge: string) {
  const proof = desk.assert({ challenge });
  return {
    id: proof.credentialId,
    rawId: proof.credentialId,
    type: 'public-key',
    clientExtensionResults: {},
    response: {
      clientDataJSON: proof.clientDataJSON,
      authenticatorData: proof.authenticatorData,
      signature: proof.signature,
    },
  };
}

/** The desk's answer to one sign-in request, from this server's own page. */
const decide = (viewId: string, body: object) =>
  post(`/api/devices/sign-in-requests/${viewId}/decision`, 'direct', deskCookie).send(body);

/** Approve a request at the desk with a fresh passkey check; returns the code. */
async function approveAtDesk(viewId: string): Promise<string> {
  const asked = await decide(viewId, { answer: 'approve' });
  expect(asked.status).toBe(428);
  const passkey = passkeyResponse(asked.body.options.challenge);
  const approved = await decide(viewId, { answer: 'approve', passkey });
  expect(approved.status).toBe(200);
  return approved.body.code as string;
}

/** The view id of the newest open request, as the desk sees it. */
async function newestRequestId(): Promise<string> {
  const listed = await request(target.server)
    .get('/api/devices/sign-in-requests')
    .set('Host', LOCAL)
    .set('Cookie', deskCookie);
  expect(listed.status).toBe(200);
  return listed.body.requests[0].id as string;
}

/** A device on the network asks, the desk approves, the device signs in. Returns its cookie. */
async function signInOverNetwork(): Promise<string> {
  const started = await post('/api/network-sign-in/start', 'wifi').send({});
  expect(started.status).toBe(200);
  const code = await approveAtDesk(await newestRequestId());
  const done = await post('/api/network-sign-in/finish', 'wifi').send({
    requestId: started.body.requestId,
    code,
  });
  expect(done.status).toBe(200);
  return cookiesOf(done);
}

beforeAll(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-network-device-'));
  initConfigManager(tmpDir);
  configManager.set('auth', { enabled: true });
  db = createDb(path.join(tmpDir, 'auth.db'));
  runMigrations(db);
  initAuth(db, tmpDir);
  target.mount(buildApp());
  const signUp = await post('/api/auth/sign-up/email', 'direct').send({
    email: EMAIL,
    password: PASSWORD,
    name: 'Owner',
  });
  expect(signUp.status).toBe(200);
  deskCookie = cookiesOf(signUp);
  // A passkey made for this computer's own address, as the owner would add one.
  const origin = passkeyOrigins().find((candidate) => candidate === ORIGIN) ?? ORIGIN;
  desk = new SoftAuthenticator({ rpId: 'localhost', origin, userHandle: 'b3duZXI' });
  addPasskey({
    userId: readOwnerAccount()!.id,
    label: 'Desk',
    credentialId: desk.credentialId,
    publicKey: desk.cosePublicKeyBase64url(),
    alg: desk.coseAlg,
    signCount: 0,
    rpId: 'localhost',
  });
});

afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

beforeEach(() => {
  resetNetworkSignInForTests();
  resetNetworkActivityForTests();
});

describe('The network takes no password', () => {
  it.each(['/api/auth/sign-in/email', '/api/auth/sign-up/email'])('refuses %s', async (url) => {
    const res = await post(url, 'wifi').send({ email: EMAIL, password: PASSWORD, name: 'x' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('not_from_network');
    expect(cookiesOf(res)).not.toMatch(/session_token/);
  });

  it('still signs in by password at this computer', async () => {
    const res = await post('/api/auth/sign-in/email', 'direct').send({
      email: EMAIL,
      password: PASSWORD,
    });
    expect(res.status).toBe(200);
  });
});

describe('a one-time code from this computer', () => {
  it('signs the device in once, as a network sign-in', async () => {
    const started = await post('/api/network-sign-in/start', 'wifi').send({});
    const code = await approveAtDesk(await newestRequestId());
    const finish = () =>
      post('/api/network-sign-in/finish', 'wifi').send({ requestId: started.body.requestId, code });
    const first = await finish();
    expect(first.status).toBe(200);
    const row = db.select().from(session).where(eq(session.route, 'wifi')).all();
    expect(row.length).toBeGreaterThan(0);
    expect((await finish()).status).toBe(401);
  });

  it('completes only the request it was made for', async () => {
    const mine = await post('/api/network-sign-in/start', 'wifi').send({});
    const code = await approveAtDesk(await newestRequestId());
    const other = await post('/api/network-sign-in/start', 'wifi').send({});
    const res = await post('/api/network-sign-in/finish', 'wifi').send({
      requestId: other.body.requestId,
      code,
    });
    expect(res.status).toBe(401);
    expect(mine.body.requestId).not.toBe(other.body.requestId);
  });

  it('shows the device a match code the desk sees beside the request', async () => {
    const started = await post('/api/network-sign-in/start', 'wifi').send({});
    const listed = await request(target.server)
      .get('/api/devices/sign-in-requests')
      .set('Host', LOCAL)
      .set('Cookie', deskCookie);
    expect(listed.body.requests[0].matchCode).toBe(started.body.matchCode);
  });

  it('a code typed for another request ends the request it was made for', async () => {
    const a = await post('/api/network-sign-in/start', 'wifi').send({});
    const code = await approveAtDesk(await newestRequestId());
    const b = await post('/api/network-sign-in/start', 'wifi').send({});
    const wrong = await post('/api/network-sign-in/finish', 'wifi').send({
      requestId: b.body.requestId,
      code,
    });
    expect(wrong.status).toBe(401);
    const late = await post('/api/network-sign-in/finish', 'wifi').send({
      requestId: a.body.requestId,
      code,
    });
    expect(late.status).toBe(401);
  });

  it('stops working once its 5 minutes are up', async () => {
    const started = await post('/api/network-sign-in/start', 'wifi').send({});
    const code = await approveAtDesk(await newestRequestId());
    const realNow = Date.now;
    Date.now = () => realNow() + NETWORK_SIGN_IN_CODE_TTL_MS + 1;
    try {
      const res = await post('/api/network-sign-in/finish', 'wifi').send({
        requestId: started.body.requestId,
        code,
      });
      expect(res.status).toBe(401);
    } finally {
      Date.now = realNow;
    }
  });

  it('is never made for a network caller, an agent or a program', async () => {
    await post('/api/network-sign-in/start', 'wifi').send({});
    const viewId = await newestRequestId();
    const url = `/api/devices/sign-in-requests/${viewId}/decision`;
    const networkDevice = await signInOverNetwork();
    const refusals = [
      await post(url, 'wifi', networkDevice).send({ answer: 'approve' }),
      await post(url, 'direct', deskCookie)
        .set('X-DorkOS-Agent', 'agent-token')
        .send({ answer: 'approve' }),
      await post(url, 'direct', deskCookie)
        .set('X-DorkOS-Approval', 'token')
        .send({ answer: 'approve' }),
      await post(url, 'direct')
        .set('Authorization', 'Bearer not-a-key')
        .send({ answer: 'approve' }),
      await post(url, 'direct').send({ answer: 'approve' }),
    ];
    for (const res of refusals) {
      expect([401, 403]).toContain(res.status);
      expect(res.body.code).not.toBe('PASSKEY_CHECK_REQUIRED');
      expect(res.body.options).toBeUndefined();
    }
  });

  it('is refused from another page, with no Origin, or as a form', async () => {
    await post('/api/network-sign-in/start', 'wifi').send({});
    const url = `/api/devices/sign-in-requests/${await newestRequestId()}/decision`;
    const other = await post(url, 'direct', deskCookie)
      .set('Origin', 'http://elsewhere.example')
      .send({ answer: 'approve' });
    const none = await request(target.server)
      .post(url)
      .set('Host', LOCAL)
      .set('Cookie', deskCookie)
      .set('Content-Type', 'application/json')
      .send({ answer: 'approve' });
    const form = await post(url, 'direct', deskCookie)
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('a=1');
    for (const res of [other, none, form]) {
      expect(res.status).toBe(403);
      expect(res.body.options).toBeUndefined();
    }
  });

  it('answers an unknown and a used request alike', async () => {
    await post('/api/network-sign-in/start', 'wifi').send({});
    const viewId = await newestRequestId();
    await approveAtDesk(viewId);
    const used = await decide(viewId, { answer: 'approve' });
    const unknown = await decide('nope', { answer: 'approve' });
    expect(used.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(used.body).toEqual(unknown.body);
  });

  // One door, two answers. Decline only turns a device away: it never asks for a
  // passkey check, and a decline carrying one is refused before anything happens.
  it('declines with no passkey check, and never spends one', async () => {
    await post('/api/network-sign-in/start', 'wifi').send({});
    const viewId = await newestRequestId();
    const asked = await decide(viewId, { answer: 'approve' });
    expect(asked.status).toBe(428);
    const passkey = passkeyResponse(asked.body.options.challenge);
    expect((await decide(viewId, { answer: 'decline', passkey })).status).toBe(400);
    expect((await decide(viewId, { answer: 'approve', passkey })).status).toBe(200);
    await post('/api/network-sign-in/start', 'wifi').send({});
    const next = await newestRequestId();
    expect((await decide(next, { answer: 'decline' })).status).toBe(204);
    expect((await decide(next, { answer: 'approve' })).status).toBe(404);
  });

  it.each([{}, { answer: 'allow' }, { passkey: {} }, { answer: 'approve', extra: 1 }])(
    'refuses %j and approves nothing',
    async (body) => {
      await post('/api/network-sign-in/start', 'wifi').send({});
      const viewId = await newestRequestId();
      const res = await decide(viewId, body);
      expect(res.status).toBe(400);
      expect(res.body.options).toBeUndefined();
      expect((await decide(viewId, { answer: 'approve' })).status).toBe(428);
    }
  );

  it('needs a fresh passkey check for each approval', async () => {
    await post('/api/network-sign-in/start', 'wifi').send({});
    const first = await newestRequestId();
    const asked = await decide(first, { answer: 'approve' });
    // The device asks again, which ends the first request and opens a second.
    await post('/api/network-sign-in/start', 'wifi').send({});
    const second = await newestRequestId();
    expect(second).not.toBe(first);
    const passkey = passkeyResponse(asked.body.options.challenge);
    // A check made for the first request never approves the second.
    const reused = await decide(second, {
      answer: 'approve',
      passkey,
    });
    expect(reused.status).toBe(401);
    expect(reused.body.code).toBe('passkey_refused');
  });

  it('without a passkey on this computer, says to add one and approves nothing', async () => {
    const saved = db.select().from(ownerFactors).all();
    db.delete(ownerFactors).run();
    try {
      await post('/api/network-sign-in/start', 'wifi').send({});
      const url = `/api/devices/sign-in-requests/${await newestRequestId()}/decision`;
      const res = await post(url, 'direct', deskCookie)
        .set('X-DorkOS-Password', PASSWORD)
        .send({ answer: 'approve' });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('passkey_needed');
      expect(res.body.code).not.toBe('STEP_UP_REQUIRED');
    } finally {
      for (const row of saved) db.insert(ownerFactors).values(row).run();
    }
  });
});

describe('what a network device may do', () => {
  /** A turn from the device, with the app page's own headers. */
  const turnFrom = (cookie: string, pageHeaders: boolean) => {
    let req = post('/api/sessions', 'wifi', cookie);
    if (pageHeaders) req = req.set('Sec-Fetch-Site', 'same-origin');
    else req = req.unset('Origin');
    return req.send({});
  };

  it('holds the owner’s own turns while the device is not allowed', async () => {
    const device = await signInOverNetwork();
    for (const pageHeaders of [true, false]) {
      const res = await turnFrom(device, pageHeaders);
      expect(res.status).toBe(200);
      expect(res.body.user).toMatchObject({ route: 'wifi' });
      expect(res.body.held).toBe(true);
    }
  });

  it('starts every device off, and only the desk turns it on', async () => {
    const device = await signInOverNetwork();
    const list = await request(target.server)
      .get('/api/devices/sessions')
      .set('Host', LOCAL)
      .set('Cookie', deskCookie);
    const row = list.body.sessions.find(
      (s: { route: string; runsAgents?: boolean }) => s.route === 'wifi'
    );
    expect(row.runsAgents).toBe(false);
    const url = `/api/devices/sessions/${row.id}/runs-agents`;
    const fromNetwork = await post(url, 'wifi', device, 'put').send({ on: true });
    const asAgent = await post(url, 'direct', deskCookie, 'put')
      .set('X-DorkOS-Agent', 'agent-token')
      .send({ on: true });
    expect(fromNetwork.status).toBe(403);
    expect(fromNetwork.body.code).toBe('not_from_network');
    expect(asAgent.status).toBe(403);
    expect((await turnFrom(device, true)).body.held).toBe(true);

    // A password never turns it on: only a fresh passkey check at the desk.
    const asked = await post(url, 'direct', deskCookie, 'put').send({ on: true });
    expect(asked.status).toBe(428);
    expect((await turnFrom(device, true)).body.held).toBe(true);
    const allowed = await post(url, 'direct', deskCookie, 'put').send({
      on: true,
      passkey: passkeyResponse(asked.body.options.challenge),
    });
    expect(allowed.status).toBe(204);
    expect((await turnFrom(device, true)).body.held).toBe(false);
    const after = await request(target.server)
      .get('/api/devices/sessions')
      .set('Host', LOCAL)
      .set('Cookie', deskCookie);
    expect(
      after.body.sessions.find((s: { id: string; runsAgents?: boolean }) => s.id === row.id)
        .runsAgents
    ).toBe(true);

    // Another device is still held, and that check cannot be used again for it.
    const other = await signInOverNetwork();
    expect((await turnFrom(other, true)).body.held).toBe(true);
    const otherRow = (
      await request(target.server)
        .get('/api/devices/sessions')
        .set('Host', LOCAL)
        .set('Cookie', deskCookie)
    ).body.sessions.find(
      (s: { id: string; route: string }) => s.route === 'wifi' && s.id !== row.id
    );
    const reused = await post(
      `/api/devices/sessions/${otherRow.id}/runs-agents`,
      'direct',
      deskCookie,
      'put'
    ).send({
      on: true,
      passkey: passkeyResponse(asked.body.options.challenge),
    });
    expect(reused.status).toBe(401);
    expect((await turnFrom(other, true)).body.held).toBe(true);

    // Turning it off answers at once.
    const off = await post(url, 'direct', deskCookie, 'put').send({ on: false });
    expect(off.status).toBe(204);
    expect((await turnFrom(device, true)).body.held).toBe(true);
  });

  it('a passkey check made for approving a sign-in never lets a device run agents', async () => {
    const device = await signInOverNetwork();
    await post('/api/network-sign-in/start', 'wifi').send({});
    const viewId = await newestRequestId();
    const asked = await decide(viewId, { answer: 'approve' });
    const row = (
      await request(target.server)
        .get('/api/devices/sessions')
        .set('Host', LOCAL)
        .set('Cookie', deskCookie)
    ).body.sessions.find((s: { route: string }) => s.route === 'wifi');
    const res = await post(
      `/api/devices/sessions/${row.id}/runs-agents`,
      'direct',
      deskCookie,
      'put'
    ).send({
      on: true,
      passkey: passkeyResponse(asked.body.options.challenge),
    });
    expect(res.status).toBe(401);
    expect((await turnFrom(device, true)).body.held).toBe(true);
  });

  it('a device left unused for 12 hours is signed out, and its choice with it', async () => {
    const device = await signInOverNetwork();
    expect((await turnFrom(device, true)).status).toBe(200);
    const id = (await turnFrom(device, true)).body.user.sessionId as string;
    const longAgo = new Date(Date.now() - NETWORK_SESSION_IDLE_SECONDS * 1000 - 60_000);
    db.update(session)
      .set({ lastActiveAt: longAgo, createdAt: longAgo, networkAgentTurnsAt: longAgo })
      .where(eq(session.id, id))
      .run();
    resetNetworkActivityForTests();
    const token = device
      .split('; ')
      .filter((pair) => pair.split('=', 1)[0]!.endsWith('.session_token'))
      .join('; ');
    const res = await turnFrom(token, true);
    expect(res.status).toBe(401);
  });

  it('a code sign-in is stamped when it is made and works on its first request', async () => {
    resetNetworkActivityForTests();
    const device = await signInOverNetwork();
    const unstamped = db
      .select({ id: session.id })
      .from(session)
      .where(and(eq(session.route, 'wifi'), isNull(session.lastActiveAt)))
      .all();
    expect(unstamped).toEqual([]);
    expect((await turnFrom(device, true)).status).toBe(200);
  });

  it('a network sign-in with no use time is signed out at once, and is not opted in again', async () => {
    const device = await signInOverNetwork();
    const id = (await turnFrom(device, true)).body.user.sessionId as string;
    // As a sign-in made before the code sign-in existed: no use time, opted in.
    db.update(session)
      .set({ lastActiveAt: null, createdAt: new Date(), networkAgentTurnsAt: new Date() })
      .where(eq(session.id, id))
      .run();
    resetNetworkActivityForTests();
    const token = device
      .split('; ')
      .filter((pair) => pair.split('=', 1)[0]!.endsWith('.session_token'))
      .join('; ');
    expect((await turnFrom(token, true)).status).toBe(401);
    expect((await turnFrom(token, true)).status).toBe(401);
    const row = db.select().from(session).where(eq(session.id, id)).get();
    expect(row?.lastActiveAt ?? null).toBeNull();
    const again = await signInOverNetwork();
    expect((await turnFrom(again, true)).body.held).toBe(true);
  });

  it('a network sign-in older than 7 days ends, however recently used', async () => {
    const device = await signInOverNetwork();
    const id = (await turnFrom(device, true)).body.user.sessionId as string;
    db.update(session)
      .set({
        createdAt: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000 - 60_000),
        lastActiveAt: new Date(),
      })
      .where(eq(session.id, id))
      .run();
    const token = device
      .split('; ')
      .filter((pair) => pair.split('=', 1)[0]!.endsWith('.session_token'))
      .join('; ');
    expect((await turnFrom(token, true)).status).toBe(401);
  });
});

describe('each step only where it belongs', () => {
  it.each(['direct', 'own-tunnel'] as const)(
    'a code is typed only on the network listener: over %s it is not there',
    async (via) => {
      const started = await post('/api/network-sign-in/start', 'wifi').send({});
      const code = await approveAtDesk(await newestRequestId());
      const res = await post('/api/network-sign-in/finish', via).send({
        requestId: started.body.requestId,
        code,
      });
      expect(res.status).toBe(404);
      expect(cookiesOf(res)).not.toMatch(/session_token/);
    }
  );

  it.each(['own-tunnel', 'managed'] as const)(
    'approving and the per-device switch are refused over %s, even signed in there',
    async (via) => {
      const signedIn = await post('/api/auth/sign-in/email', via).send({
        email: EMAIL,
        password: PASSWORD,
      });
      expect(signedIn.status).toBe(200);
      const cookie = cookiesOf(signedIn);
      const device = await signInOverNetwork();
      const row = (
        await request(target.server)
          .get('/api/devices/sessions')
          .set('Host', LOCAL)
          .set('Cookie', deskCookie)
      ).body.sessions.find((s: { route: string }) => s.route === 'wifi');
      await post('/api/network-sign-in/start', 'wifi').send({});
      const viewId = await newestRequestId();
      const approve = await post(
        `/api/devices/sign-in-requests/${viewId}/decision`,
        via,
        cookie
      ).send({ answer: 'approve' });
      expect(approve.status).toBe(403);
      expect(approve.body.code).toBe('operator_only');
      const opt = await post(
        `/api/devices/sessions/${row.id}/runs-agents`,
        via,
        cookie,
        'put'
      ).send({ on: true });
      expect(opt.status).toBe(403);
      expect(opt.body.code).toBe('operator_only');
      expect(device).toMatch(/session_token/);
    }
  );

  it('approving needs the owner’s own sign-in at this computer, with login on or off', async () => {
    await post('/api/network-sign-in/start', 'wifi').send({});
    const viewId = await newestRequestId();
    const url = `/api/devices/sign-in-requests/${viewId}/decision`;
    // Refused before any passkey check is offered: never a 428, never a code.
    const signedOutOn = await post(url, 'direct').send({ answer: 'approve' });
    expect(signedOutOn.status).toBe(401);
    configManager.set('auth', { enabled: false });
    try {
      const signedOutOff = await post(url, 'direct').send({ answer: 'approve' });
      expect(signedOutOff.status).toBe(401);
      expect(signedOutOff.body.options).toBeUndefined();
    } finally {
      configManager.set('auth', { enabled: true });
    }
  });

  it('an address that is not on the fixed list is refused, whatever Host and Origin say', async () => {
    await post('/api/network-sign-in/start', 'wifi').send({});
    const viewId = await newestRequestId();
    // A Host on another local port, with an Origin that matches it.
    const forged = await post(
      `/api/devices/sign-in-requests/${viewId}/decision`,
      'direct',
      deskCookie,
      'post',
      'localhost:4999'
    ).send({ answer: 'approve' });
    expect(forged.status).toBe(403);
    expect(forged.body.code).toBe('origin_not_allowed');
  });
});

describe('the first sign-in check that works from other devices', () => {
  it('ends network sign-ins too, and keeps the one at this computer', async () => {
    const device = await signInOverNetwork();
    const turnFrom = (cookie: string) =>
      post('/api/sessions', 'wifi', cookie).set('Sec-Fetch-Site', 'same-origin').send({});
    expect((await turnFrom(device)).status).toBe(200);
    const desk = (
      await request(target.server)
        .get('/api/devices/sessions')
        .set('Host', LOCAL)
        .set('Cookie', deskCookie)
    ).body.sessions.find((s: { current: boolean }) => s.current);
    const deskSessionId = db
      .select({ id: session.id })
      .from(session)
      .all()
      .find((row) => deviceIdOf(row.id) === desk.id)!.id;
    await signOutSessionsAway(getAuth()!, readOwnerAccount()!.id, deskSessionId);
    expect((await turnFrom(device)).status).toBe(401);
    const still = await request(target.server)
      .get('/api/devices/sessions')
      .set('Host', LOCAL)
      .set('Cookie', deskCookie);
    expect(still.status).toBe(200);
  });
});
