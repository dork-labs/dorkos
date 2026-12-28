/**
 * @vitest-environment node
 *
 * Tracks connections by credential: a program's streams, sockets and terminals
 * stay in step with its key, through real Better Auth, the real chain, the real
 * upgrade router and real sockets. The app's own doors are in
 * `program-capabilities.test.ts`.
 */
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { apikey, createDb, eq, runMigrations, type Db } from '@dorkos/db';
import {
  PROGRAM_LEVELS,
  type ProgramLevelName,
  type ProgramReach,
} from '@dorkos/shared/program-schemas';

import { env } from '../../../../../env.js';
import { createApiApp } from '../../../../../http/api-chain.js';
import { mountBetterAuth } from '../../../../../http/better-auth.js';
import { frontDoorListener } from '../../../../../http/front-door.js';
import { streamToNodeResponse } from '../../../../../http/raw-node-stream.js';
import { keyLevelGate } from '../../../../../lib/program-reach/key-level-gate.js';
import {
  installProgramReach,
  programReachStoreFor,
} from '../../../../../lib/program-reach/program-reach.js';
import { createStepUpRoutes } from '../../../../../routes/step-up.js';
import { capabilityGroup } from '../../../../../http/__tests__/capability-group.js';
import { noopLogger } from '@dorkos/shared/logger';
import { createCapabilitiesInvokeRoutes } from '../../../../../routes/capabilities-invoke.js';
import { ApprovalService } from '../../../approvals/index.js';
import {
  composeRegistry,
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../../capabilities/index.js';
import { terminalDomain } from '../../../runtime-doors/terminal/terminal-capabilities.js';
import { terminalDoors } from '../../../../../startup/steps/capability-wiring/route-door-deps.js';
import { upgradeGuards } from '../../../../../startup/upgrade-guards.js';
import '../../../../../startup/__tests__/wire-person-gate.js';
import type { DirectSendDeps } from '../../../../runs/sends/send-deps.js';
import type { TerminalManager } from '../../../../terminal/index.js';
import { configManager, initConfigManager } from '../../../config-manager.js';
import { MainRequestAdmission } from '../../../lifecycle/main-request-admission.js';
import { attachUpgradeRouter } from '../../../streams/upgrade-router.js';
import { confirmAuthFixture } from '../../__tests__/confirm-write.js';
import { getAuth, initAuth, verifyRequestAuth } from '../../index.js';
import { sweepLiveConnections } from '../../sessions/live-connections.js';
import { registerWithCredential, settleProgramConnections } from '../live-program-connections.js';
import { programNamesOf, writeProgram } from '../program-store.js';

const target = swappableServer();
const EMAIL = 'owner' + '@' + 'dork.test';
const PASSWORD = 'correct-horse-battery-staple';
const LOCAL = `localhost:${env.DORKOS_PORT}`;
const ORIGIN = `http://${LOCAL}`;

const destroyed: string[] = [];
let made = 0;
const terminals = {
  create: async () => `term-${++made}`,
  destroy: (id: string) => void destroyed.push(id),
} as unknown as TerminalManager;

let home: string;
let db: Db;
let approvals: ApprovalService;
let ownerId: string;
let cookie: string;

/** The owner's own browser. */
const ownerHeaders = () => ({ host: LOCAL, origin: ORIGIN, cookie });

/** A key that reaches all chats at Full autonomy, or as told; a null level is one never set. */
async function program(
  level: ProgramLevelName | null = 'Full autonomy',
  reach: ProgramReach = 'all'
): Promise<{ id: string; auth: { authorization: string } }> {
  const { id, key } = await getAuth()!.api.createApiKey({
    body: { userId: ownerId, name: 'Sync' },
  });
  writeProgram(db, id, { reach, ...(level && { level: PROGRAM_LEVELS[level] }) }, ownerId);
  return { id, auth: { authorization: `Bearer ${key}` } };
}

/** The two doors that open a terminal: its own path, and its id. */
const BY_PATH = { url: '/api/terminal', opened: 201 };
const BY_ID = { url: '/api/capabilities/terminal.create/invoke', opened: 200 };

/** Ask for a terminal, as whoever these headers name. */
const openTerminal = (headers: Record<string, string>, { url } = BY_PATH, cwd = home) =>
  request(target.server)
    .post(url)
    .set({ host: LOCAL, ...headers })
    .send({ cwd });

/** Everything a program can hold open, opened with its key. */
async function openAll(auth: { authorization: string }) {
  const { port } = target.server.address() as AddressInfo;
  const headers = { host: LOCAL, ...auth };
  const stream = await new Promise<{ closed: Promise<void>; isOpen: () => boolean }>(
    (resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port, path: '/api/test/stream', headers },
        (res) => {
          let open = true;
          const closed = new Promise<void>((done) => {
            res.once('close', () => ((open = false), done()));
          });
          res.on('error', () => {});
          // Once the body has started, the route is registered.
          res.once('data', () => resolve({ closed, isOpen: () => open }));
        }
      );
      req.on('error', reject);
      req.end();
    }
  );
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api/test/socket`, { headers });
  const closeCode = new Promise<number>((done) => ws.once('close', done));
  await new Promise((resolve, reject) => (ws.once('open', resolve), ws.once('error', reject)));
  const terminal = await openTerminal(auth);
  expect(terminal.status).toBe(201);
  return { stream, ws, closeCode, terminalId: terminal.body.id as string };
}

/** Change a key through Better Auth's own endpoint, as the owner. */
async function betterAuth(url: string, body: object) {
  const res = await confirmAuthFixture(
    request(target.server).post(`/api/auth/api-key/${url}`).set(ownerHeaders()).send(body),
    target.server,
    { Host: LOCAL, Origin: ORIGIN, Cookie: cookie },
    PASSWORD
  );
  expect(res.status).toBe(200);
}

beforeAll(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-program-connections-'));
  initConfigManager(home);
  configManager.set('auth', { enabled: true });
  db = createDb(path.join(home, 'auth.db'));
  runMigrations(db);
  initAuth(db, home);
  installProgramReach(programReachStoreFor(db, () => undefined));
  const app = createApiApp({
    admission: new MainRequestAdmission(),
    beforeBodyParsing: (early) => mountBetterAuth(early, { auth: getAuth()!, maxAttempts: 1000 }),
  });
  // Ahead of every hand route, as `http/hono-api.ts` mounts it.
  app.use(keyLevelGate);
  app.route('/api/step-up', createStepUpRoutes());
  app.get('/api/test/stream', (c) =>
    streamToNodeResponse(c, (res, { signal }) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(': open\n\n');
      return new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));
    })
  );
  approvals = new ApprovalService(db);
  initCapabilityTierGate({ approvals });
  const programName = (id: string) => programNamesOf(db, [id]).get(id) ?? 'Program';
  const terminalDeps = {
    terminalDoorDeps: terminalDoors(terminals),
    directSendDeps: { programName } as DirectSendDeps,
  };
  app.route('/', capabilityGroup(terminalDomain, terminalDeps).routes);
  app.route(
    '/api/capabilities',
    createCapabilitiesInvokeRoutes(
      composeRegistry([terminalDomain], { logger: noopLogger, ...terminalDeps })
    )
  );
  target.mount(frontDoorListener(app));
  attachUpgradeRouter(
    target.server,
    [
      {
        name: 'test-socket',
        pattern: /^\/api\/test\/socket$/,
        credential: 'required',
        authorize: () => ({ ok: true, open: () => {} }),
      },
    ],
    new MainRequestAdmission(),
    upgradeGuards
  );
  const signUp = await request(target.server)
    .post('/api/auth/sign-up/email')
    .set({ host: LOCAL, origin: ORIGIN })
    .send({ email: EMAIL, password: PASSWORD, name: 'Owner' });
  expect(signUp.status).toBe(200);
  ownerId = signUp.body.user.id;
  cookie = (signUp.headers['set-cookie'] as unknown as string[])
    .map((value) => value.split(';')[0])
    .join('; ');
});

afterAll(() => {
  resetCapabilityTierGate();
  installProgramReach(null);
  fs.rmSync(home, { recursive: true, force: true });
});

describe.each([
  ['its path', BY_PATH],
  ['its id', BY_ID],
])('opening a terminal by %s', (_door, door) => {
  const cards = () => approvals.listPending();

  it.each([
    ['Read only', 'all'],
    [null, 'all'],
    ['Full autonomy', 'own'],
  ] as const)('refuses a key at %s that reaches %s chats, with no card', async (level, reach) => {
    const { auth } = await program(level, reach);
    const [shells, asked] = [made, cards().length];
    expect((await openTerminal(auth, door)).status).toBe(403);
    expect([made, cards().length]).toEqual([shells, asked]);
  });

  it.each(['Ask first', 'Act'] as const)('asks each time for a key at %s', async (level) => {
    const { auth } = await program(level);
    const shells = made;
    const held = await openTerminal(auth, door);
    expect([held.status, held.body.status]).toEqual([202, 'approval_required']);
    expect(made).toBe(shells);
    const card = cards().find(({ approvalId }) => approvalId === held.body.approvalId);
    expect(card?.summary).toContain('"Sync" wants to open a terminal on this computer');
    expect(card?.summary).toContain('It can then run any command here.');

    expect(approvals.grant(held.body.approvalId)).toBeUndefined();
    const yes = { 'x-dorkos-approval': held.body.approvalToken };
    // The yes is for the key that asked.
    const other = await program(level);
    expect((await openTerminal({ ...other.auth, ...yes }, door)).status).not.toBe(door.opened);
    expect(made).toBe(shells);
    expect((await openTerminal({ ...auth, ...yes }, door)).status).toBe(door.opened);
    expect(made).toBe(shells + 1);

    // It is spent: the same yes, or none, opens no second one.
    expect((await openTerminal({ ...auth, ...yes }, door)).status).not.toBe(door.opened);
    expect((await openTerminal(auth, door)).status).toBe(202);
    expect(made).toBe(shells + 1);
  });

  it.each(['Ask first', 'Act', 'Full autonomy'] as const)(
    'refuses a key at %s that also sends an agent token nobody knows, with no card',
    async (level) => {
      const { auth } = await program(level);
      const [shells, asked] = [made, cards().length];
      const res = await openTerminal({ ...auth, 'x-dorkos-agent': 'dork_agent_made-up' }, door);
      expect([res.status, res.body.code]).toEqual([403, 'caller_unidentified']);
      expect([made, cards().length]).toEqual([shells, asked]);
    }
  );

  it.each([
    ['removed', (id: string) => betterAuth('delete', { keyId: id })],
    [
      'lowered',
      (id: string) => {
        writeProgram(db, id, { level: PROGRAM_LEVELS['Ask first'] }, ownerId);
        settleProgramConnections(db);
      },
    ],
  ])('closes one opened after a yes, once its key is %s', async (_how, change) => {
    const { id, auth } = await program('Act');
    const { body } = await openTerminal(auth, door);
    expect(approvals.grant(body.approvalId)).toBeUndefined();
    const yes = { 'x-dorkos-approval': body.approvalToken };
    const opened = await openTerminal({ ...auth, ...yes }, door);
    expect(opened.status).toBe(door.opened);
    expect(destroyed).not.toContain(opened.body.id);
    await change(id);
    expect(destroyed).toContain(opened.body.id);
  });

  it('shows a long folder whole on its card', async () => {
    const { auth } = await program('Act');
    const folder = path.join(home, 'made-up-folder-'.repeat(8));
    const { body } = await openTerminal(auth, door, folder);
    const card = cards().find(({ approvalId }) => approvalId === body.approvalId);
    expect(card?.detail).toBe(folder);
  });

  it('asks nobody for Full autonomy, the person or the saved key at this computer', async () => {
    const asked = cards().length;
    expect((await openTerminal((await program()).auth, door)).status).toBe(door.opened);
    expect((await openTerminal({ origin: ORIGIN, cookie }, door)).status).toBe(door.opened);
    const { id, auth } = await program(null);
    installProgramReach(programReachStoreFor(db, () => id));
    try {
      expect((await openTerminal(auth, door)).status).toBe(door.opened);
    } finally {
      installProgramReach(programReachStoreFor(db, () => undefined));
    }
    expect(cards()).toHaveLength(asked);
  });
});

describe('settles connections when a credential changes', () => {
  it.each([
    ['removed', 4401, (id: string) => betterAuth('delete', { keyId: id })],
    ['turned off', 4401, (id: string) => betterAuth('update', { keyId: id, enabled: false })],
    [
      'past its date',
      4401,
      (id: string) => {
        const expiresAt = new Date(Date.now() - 1_000);
        db.update(apikey).set({ expiresAt }).where(eq(apikey.id, id)).run();
        settleProgramConnections(db);
      },
    ],
    [
      'given another reach',
      1012,
      (id: string) => {
        writeProgram(db, id, { reach: 'own' }, ownerId);
        settleProgramConnections(db);
      },
    ],
  ])('a key %s', async (_how, code, change) => {
    const [changing, other] = [await program(), await program()];
    const held = await openAll(changing.auth);
    const kept = await openAll(other.auth);

    await change(changing.id);

    expect(await held.closeCode).toBe(code);
    await held.stream.closed;
    expect(destroyed).toContain(held.terminalId);
    // Another program's stay as they are.
    settleProgramConnections(db);
    expect(kept.stream.isOpen()).toBe(true);
    expect(kept.ws.readyState).toBe(WebSocket.OPEN);
    expect(destroyed).not.toContain(kept.terminalId);
    kept.ws.close();
  });

  it('a key whose level is lowered loses its terminals, and only those', async () => {
    const [changing, other] = [await program(), await program()];
    const held = await openAll(changing.auth);
    const kept = await openAll(other.auth);

    writeProgram(db, changing.id, { level: PROGRAM_LEVELS.Act }, ownerId);
    settleProgramConnections(db);

    expect(destroyed).toContain(held.terminalId);
    expect(destroyed).not.toContain(kept.terminalId);
    expect(held.stream.isOpen()).toBe(true);
    expect(held.ws.readyState).toBe(WebSocket.OPEN);
    held.ws.close();
    kept.ws.close();
  });

  it('a key lowered while its terminal was still opening', async () => {
    const { id, auth } = await program();
    vi.spyOn(terminals, 'create').mockImplementationOnce(async () => {
      writeProgram(db, id, { level: null }, ownerId);
      return 'term-late';
    });
    expect((await openTerminal(auth)).status).toBe(201);
    settleProgramConnections(db);
    expect(destroyed).toContain('term-late');
  });

  it('a key that changed between its check and its registration', async () => {
    const { id } = await program();
    const user = { userId: ownerId, credential: 'api-key', credentialId: id } as const;
    writeProgram(db, id, { reach: 'own' }, ownerId);
    const late = vi.fn();
    registerWithCredential({ ...user, reachedAll: true }, late);
    settleProgramConnections(db);
    expect(late).toHaveBeenCalledExactlyOnceWith('changed');

    db.delete(apikey).where(eq(apikey.id, id)).run();
    const gone = vi.fn();
    registerWithCredential(user, gone);
    settleProgramConnections(db);
    expect(gone).toHaveBeenCalledExactlyOnceWith('ended');
  });

  it('keeps connections whose key still works', async () => {
    const { id } = await program();
    const close = vi.fn();
    const user = { userId: ownerId, credential: 'api-key', credentialId: id } as const;
    const unregister = registerWithCredential(user, close);
    // A wider reach, the sign-ins' own sweep, and a store that cannot answer.
    settleProgramConnections(db);
    await sweepLiveConnections(async () => new Set());
    const closedDb = createDb(path.join(home, 'closed.db'));
    closedDb.$client.close();
    expect(settleProgramConnections(closedDb)).toBe(0);
    expect(close).not.toHaveBeenCalled();
    unregister();
  });

  it("notes the widest reach when a key's own cannot be read", async () => {
    const { auth } = await program();
    const facts = { headers: { host: LOCAL, ...auth }, peerAddress: '127.0.0.1' };
    installProgramReach({
      ...programReachStoreFor(db, () => undefined),
      setting: () => {
        throw new Error('The database is busy');
      },
    });
    try {
      const user = await verifyRequestAuth({ ...facts, ingress: 'direct' });
      expect(user).toMatchObject({
        credential: 'api-key',
        reachedAll: true,
        levelThen: PROGRAM_LEVELS['Full autonomy'],
      });
    } finally {
      installProgramReach(programReachStoreFor(db, () => undefined));
    }
  });
});
