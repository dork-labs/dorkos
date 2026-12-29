/**
 * @vitest-environment node
 *
 * Reading a saved folder back, and starting a chat in one or with an agent, asked on the routes as they were
 * (`session-location-hand-routes.ts`), on the paths that replaced them and by id (DOR-4978), for
 * each kind of caller, behind the real `/api` chain on an install with an owner. Each ask gets a
 * fresh database, and the new chat's id is fixed, so whole answers compare.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agents, sessionBirthAllocations, sessionLocations } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import { createTestDb } from '@dorkos/test-utils/db';
import { initBoundary } from '../../lib/boundary.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { sessionLocationDomain } from '../../services/core/runtime-doors/session-locations/session-location-capability.js';
import {
  personChatOwnerKey,
  sessionLocationStore,
} from '../../services/core/runtime-seam/session-location-store.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createSessionLocationsRoutes } from '../session-locations.js';
import { CALLER_KINDS, roomAuthorInstall } from './room-author-harness.js';
import { handSessionLocationRoutes } from './session-location-hand-routes.js';

const install = roomAuthorInstall(() => []);

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const FOLDER = id(1);
const SOMEBODY_ELSES = id(2);
const OUTSIDE = id(3);
const MOVED = id(4);
const UNKNOWN = id(5);
const NEW_CHAT = id(6);
const AGENT = '01JAKNXY392V20MYAZJ6Q5GD6T';

let root: string;
let db: ReturnType<typeof createTestDb>;

beforeEach(async () => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'session-location-doors-')));
  for (const folder of ['inside', 'inside/a', 'inside/b', 'outside']) {
    mkdirSync(path.join(root, folder));
  }
  // Saved as a folder of its own, and a link to another one since.
  symlinkSync(path.join(root, 'inside/b'), path.join(root, 'inside/moved'));
  await initBoundary(path.join(root, 'inside'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Serve one side over a fresh database. */
function serve(side: 'hand' | 'doors'): void {
  db = createTestDb();
  const createdAt = '2026-10-06T00:00:00Z';
  const ownerId = personChatOwnerKey(install.ownerId());
  db.insert(sessionLocations)
    .values([
      { id: FOLDER, ownerId, cwd: path.join(root, 'inside/a'), createdAt },
      { id: SOMEBODY_ELSES, ownerId: 'sam', cwd: path.join(root, 'inside/b'), createdAt },
      { id: OUTSIDE, ownerId, cwd: path.join(root, 'outside'), createdAt },
      { id: MOVED, ownerId, cwd: path.join(root, 'inside/moved'), createdAt },
    ])
    .run();
  db.insert(agents)
    .values({
      id: AGENT,
      name: 'made-up',
      runtime: 'claude-code',
      projectPath: '/agents/made-up',
      registeredAt: createdAt,
      updatedAt: createdAt,
    })
    .run();
  const store = sessionLocationStore(db);
  const agentPath = (agent: string) => (agent === AGENT ? '/agents/made-up' : undefined);
  const mintChatId = () => NEW_CHAT;
  if (side === 'hand') {
    const meshCore = { getProjectPath: agentPath };
    install.serve([
      {
        path: '/api/session-locations',
        routes: handSessionLocationRoutes(store, { meshCore, mintChatId }),
      },
    ]);
    return;
  }
  const registry = composeRegistry([sessionLocationDomain], {
    logger: noopLogger,
    sessionLocationDeps: { store, agentPath, mintChatId },
  });
  install.serve([
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
    {
      path: '/',
      routes: createCapabilityHttpRoutes({
        registry: () => registry,
        capabilities: sessionLocationDomain.capabilities,
      }),
    },
    { path: '/api/session-locations', routes: createSessionLocationsRoutes() },
  ]);
}

interface Ask {
  readonly name: string;
  readonly capability: string;
  readonly url: string;
  readonly named: Record<string, unknown>;
  readonly body?: unknown;
  readonly status: number;
}

const base = '/api/session-locations';
const start = (name: string, folder: string, status: number, body?: unknown): Ask => ({
  name: `start in ${name}`,
  capability: 'sessions.create_location_chat',
  url: `${base}/${folder}/chats`,
  named: { id: folder },
  body,
  status,
});
const withAgent = (name: string, status: number, body?: unknown): Ask => ({
  name: `start with ${name}`,
  capability: 'sessions.create_agent_chat',
  url: `${base}/chats`,
  named: {},
  body,
  status,
});
const chosen = { kind: 'registered-agent', agentId: AGENT };

const ASKS: readonly Ask[] = [
  start('a saved folder', FOLDER, 201, {}),
  start('a saved folder, with no body', FOLDER, 201),
  start('a saved folder, with a filled body', FOLDER, 400, { extra: 1 }),
  start('an unknown folder', UNKNOWN, 404, {}),
  start('somebody else’s folder', SOMEBODY_ELSES, 404, {}),
  start('an id that is no id, with a filled body', 'nope', 404, { extra: 1 }),
  start('a folder outside', OUTSIDE, 403, {}),
  start('a folder that moved', MOVED, 404, {}),
  withAgent('a registered agent', 201, chosen),
  withAgent('an unknown agent', 404, { ...chosen, agentId: '01JAKNXY392V20MYAZJ6Q5GD6V' }),
  withAgent('an id that is no id', 400, { ...chosen, agentId: 'nope' }),
  withAgent('no body', 400),
  withAgent('an extra field', 400, { ...chosen, extra: 1 }),
];
const WORKING = ASKS.filter((ask) => ask.status < 300);

type Send = (url: string) => ReturnType<typeof install.as>;

/** What a caller is told, and whether a chat's id was set aside. */
async function answer(req: ReturnType<Send>, body: unknown) {
  const res = await (body === undefined ? req : req.send(body as object));
  return {
    status: res.status,
    type: res.headers['content-type'],
    body: res.body,
    chats: db.select().from(sessionBirthAllocations).all().length,
  };
}
async function byPath(side: 'hand' | 'doors', ask: Ask, send: Send) {
  serve(side);
  return answer(send(ask.url), ask.body);
}
async function byId(ask: Ask, send: Send) {
  serve('doors');
  const request = ask.body === undefined ? {} : { request: ask.body };
  return answer(send(`/api/capabilities/${ask.capability}/invoke`), {
    ...ask.named,
    ...request,
  });
}

describe.each(ASKS)('$name', (ask) => {
  it.each(CALLER_KINDS)('answers %s on its path as the hand route did', async (kind) => {
    const send: Send = (url) => install.as(kind, 'post', url);
    expect(await byPath('doors', ask, send)).toEqual(await byPath('hand', ask, send));
  });

  it('answers the owner the same by id', async () => {
    const send: Send = (url) => install.as('person, login on', 'post', url);
    const path = await byPath('doors', ask, send);
    expect(path.status).toBe(ask.status);
    // By id, success is always 200.
    const status = ask.status < 300 ? 200 : ask.status;
    expect(await byId(ask, send)).toMatchObject({ ...path, status });
  });
});

/** The folders a read is asked for, and what the owner is told. */
const READS: readonly { name: string; folder: string; status: number; opens?: string }[] = [
  { name: 'a saved folder', folder: FOLDER, status: 200, opens: 'inside/a' },
  { name: 'a folder that moved', folder: MOVED, status: 200, opens: 'inside/b' },
  { name: 'an unknown folder', folder: UNKNOWN, status: 404 },
  { name: 'somebody else’s folder', folder: SOMEBODY_ELSES, status: 404 },
  { name: 'an id that is no id', folder: 'nope', status: 404 },
  { name: 'a folder outside', folder: OUTSIDE, status: 403 },
];

describe.each(READS)('reading $name back', ({ folder, status, opens }) => {
  /** The folder read by one caller, on the route as it was or the door that replaced it. */
  const read = (side: 'hand' | 'doors', kind: (typeof CALLER_KINDS)[number], site?: string) => {
    serve(side);
    const req = install.as(kind, 'get', `${base}/${folder}`);
    return answer(site ? req.set('sec-fetch-site', site) : req, undefined);
  };

  it.each(CALLER_KINDS)('answers %s on its path as the hand route did', async (kind) => {
    expect(await read('doors', kind)).toEqual(await read('hand', kind));
    const crossSite = await read('doors', kind, 'cross-site');
    expect(crossSite).toEqual(await read('hand', kind, 'cross-site'));
    expect(crossSite.status).not.toBe(200);
  });

  it('answers the owner, and refuses who is no person', async () => {
    const told = await read('doors', 'person, login on');
    expect(told.status).toBe(status);
    if (opens) expect(told.body).toEqual({ cwd: path.join(root, opens) });
    for (const kind of ['verified agent', 'unverified token', 'program key'] as const) {
      expect((await read('doors', kind)).status).toBe(403);
    }
  });

  it('has no way in by id', async () => {
    serve('doors');
    const byName = install.as(
      'person, login on',
      'post',
      '/api/capabilities/sessions.read_location/invoke'
    );
    expect((await byName.send({ id: folder })).status).toBe(404);
  });
});

describe.each(WORKING)('$name, for a caller who is no person', (ask) => {
  it.each(['verified agent', 'unverified token', 'program key'] as const)(
    'refuses %s on both doors, and sets nothing aside',
    async (kind) => {
      const send: Send = (url) => install.as(kind, 'post', url);
      for (const told of [await byPath('doors', ask, send), await byId(ask, send)]) {
        expect([told.status, told.chats]).toEqual([403, 0]);
      }
    }
  );
});

it.each(WORKING)('answers a chat id already in use as the hand route did: $name', async (ask) => {
  const send: Send = (url) => install.as('person, login on', 'post', url);
  const twice = async (side: 'hand' | 'doors') => {
    await byPath(side, ask, send);
    return answer(send(ask.url), ask.body);
  };
  const told = await twice('doors');
  expect(told).toEqual(await twice('hand'));
  expect([told.status, told.chats]).toEqual([409, 1]);
});
