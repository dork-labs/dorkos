/**
 * With "Ask for a password on this computer too" off, a room read that carries
 * no sign-in reads as the install's owner (`room-caller.ts`, branch 3). That
 * holds only for a request the session gate calls this computer (DOR-5534):
 * a header-less read from the network or through a tunnel never gets that far, and
 * an agent header that does not verify is refused even here.
 *
 * Served behind the real `/api` chain and session gate, with a real owner
 * account on a throwaway database and the listener marking where each request
 * came in, the way `front-door-step-up-harness.ts` does.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { RequestListener } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, runMigrations, type Db } from '@dorkos/db';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createTestDb } from '@dorkos/test-utils/db';
import { createApiApp } from '../../http/api-chain.js';
import { frontDoorListener } from '../../http/front-door.js';
import { mountBetterAuth } from '../../http/better-auth.js';
import { MainRequestAdmission } from '../../services/core/lifecycle/main-request-admission.js';
import { getAuth, initAuth } from '../../services/core/auth/index.js';
import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import { markIngress } from '../../services/core/remote/ingress-mark.js';
import { createRoomSubsystem, getRoomService, setRoomService } from '../../services/rooms/index.js';
import { env } from '../../env.js';
import roomsRouter from '../rooms.js';
import { roomDoorGroup } from '../../http/__tests__/composed-listener.js';
import '../../__tests__/wire-member-directory.js';
import { viewerOf } from '../../services/rooms/__tests__/room-viewers.js';

const HOST = `localhost:${env.DORKOS_PORT}`;
const INGRESS = 'x-test-front-door-ingress';
const ENTRY_TEXT = 'the launch checklist is in the shared folder';

const target = swappableServer();
let home: string;
let db: Db;
let roomId: string;

/** A cookie-less read of the room's entries, arriving the way `via` says. */
function read(via: 'direct' | 'lan' | 'own-tunnel' | 'managed') {
  const req = request(target.server).get(`/api/rooms/${roomId}/entries`).set('Host', HOST);
  return via === 'direct' ? req : req.set(INGRESS, via);
}

beforeAll(async () => {
  home = mkdtempSync(path.join(tmpdir(), 'room-read-this-computer-'));
  initConfigManager(home);
  configManager.set('auth', { enabled: true });
  db = createDb(path.join(home, 'auth.db'));
  runMigrations(db);
  initAuth(db, home);
  const app = createApiApp({
    admission: new MainRequestAdmission(),
    beforeBodyParsing: (early) => mountBetterAuth(early, { auth: getAuth()!, maxAttempts: 1000 }),
  });
  // The room reads are capabilities on the mount (DOR-4978), mounted where boot mounts them.
  app.route('/', roomDoorGroup().routes);
  app.route('/api/rooms', roomsRouter);
  const chain = frontDoorListener(app);
  const listener: RequestListener = (req, res) => {
    const via = req.headers[INGRESS];
    if (via === 'own-tunnel' || via === 'managed' || via === 'lan') markIngress(req, via);
    chain(req, res);
  };
  target.mount(listener);
  const created = await request(target.server)
    .post('/api/auth/sign-up/email')
    .set('Host', HOST)
    .set('Origin', `http://${HOST}`)
    .send({
      email: 'owner@northwind.example.test',
      password: 'made-up-correct-horse-battery',
      name: 'Northwind owner',
    });
  expect(created.status).toBe(200);
  // Login off: this computer is trusted, other devices still need a sign-in.
  configManager.set('auth', { enabled: false });

  setRoomService(createRoomSubsystem({ db: createTestDb() }).service);
  const service = getRoomService();
  const owner = service.authorRegistry.localHuman().id;
  roomId = service.createRoom(
    { kind: 'channel', title: 'Launch', members: [], agentPaths: [] },
    viewerOf(service, owner)
  ).id;
  service.post(roomId, viewerOf(service, owner), { authorId: owner, text: ENTRY_TEXT });
}, 60_000);

afterAll(() => {
  db?.$client.close();
  if (home) rmSync(home, { recursive: true, force: true });
});

describe('a room read with no sign-in, login off', () => {
  it('reads as the owner at this computer', async () => {
    const res = await read('direct');
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).toContain(ENTRY_TEXT);
  });

  it.each(['lan', 'own-tunnel', 'managed'] as const)(
    'is refused from %s, with no entry in the answer',
    async (via) => {
      const res = await read(via);
      expect(res.status).toBe(401);
      expect(res.body.code).toBe('AUTH_REQUIRED');
      expect(res.text).not.toContain(ENTRY_TEXT);
    }
  );

  it('is refused at this computer when it carries an agent header that does not verify', async () => {
    const res = await read('direct').set('x-dorkos-agent', 'made-up-unknown-token');
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('agent_identity_unverified');
    expect(res.text).not.toContain(ENTRY_TEXT);
  });
});
