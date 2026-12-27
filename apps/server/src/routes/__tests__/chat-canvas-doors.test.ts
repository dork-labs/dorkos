/**
 * A chat's own canvas and cancelling its handoff (DOR-4978): who each caller is
 * told they are, and what is checked first, on every route.
 *
 * Driven over the real `/api` chain, a real owner sign-in and key, the real
 * session routes and a real canvas, so an answer here is the one the app gets.
 * What each route does when it works is `session-canvas.test.ts` and
 * `session-continue.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import * as canvasModule from '../../services/canvas/index.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { chatWindowDomain } from '../../services/core/runtime-doors/chat-window-capabilities.js';
import { continueOptionsDomain } from '../../services/core/runtime-doors/continue-options-capability.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import {
  initSessionVisibility,
  resetSessionVisibility,
} from '../../services/record/audit/session-visibility.js';
import { createRoomSubsystem } from '../../services/rooms/index.js';
import { continueOptionsDeps } from '../../startup/steps/capability-wiring/route-door-deps.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createSessionRoutes } from '../sessions.js';
import { roomAuthorInstall } from './room-author-harness.js';

const WORK = '00000000-0000-4000-8000-0000000000a1';
/** The person's own chat, which no agent may read. */
const PRIVATE = '00000000-0000-4000-8000-0000000000b2';
/** A chat id nothing here ever used. */
const GHOST = '00000000-0000-4000-8000-0000000000c3';
const NOPE = 'nope';
const PAGE = { type: 'url', url: 'https://example.test/report' } as const;

const install = roomAuthorInstall(() => {
  const domains = [chatWindowDomain, continueOptionsDomain];
  const capabilities = domains.flatMap((domain) => [...domain.capabilities]);
  const registry = composeRegistry(domains, { logger: noopLogger, continueOptionsDeps });
  return [
    { path: '/', routes: createCapabilityHttpRoutes({ registry: () => registry, capabilities }) },
    { path: '/api/sessions', routes: createSessionRoutes() },
  ];
});

type Method = 'get' | 'post' | 'patch' | 'delete';
interface Call {
  method: Method;
  /** The path under the chat, or under its canvas document. */
  tail: (documentId: string) => string;
  body?: Record<string, unknown>;
}
const CALLS = {
  list: { method: 'get', tail: () => '/canvas' },
  read: { method: 'get', tail: (doc) => `/canvas/${doc}` },
  open: { method: 'post', tail: () => '/canvas', body: { content: PAGE } },
  update: { method: 'patch', tail: (doc) => `/canvas/${doc}`, body: { pinned: true } },
  close: { method: 'delete', tail: (doc) => `/canvas/${doc}` },
  editing: { method: 'post', tail: (doc) => `/canvas/${doc}/editing`, body: { editing: true } },
  cancel: { method: 'delete', tail: () => '/continue' },
} satisfies Record<string, Call>;
type Name = keyof typeof CALLS;
const ALL = Object.keys(CALLS) as Name[];
const CANVAS = ALL.filter((name) => name !== 'cancel');
const READS: Name[] = ['list', 'read'];
const WRITES = ALL.filter((name) => !READS.includes(name));

type As = (method: Method, url: string) => ReturnType<typeof install.as>;

/** One call, on the path. */
function send(name: Name, as: As, chat = WORK, documentId = 'none', body?: object) {
  const call: Call = CALLS[name];
  const req = as(call.method, `/api/sessions/${chat}${call.tail(documentId)}`);
  const sent = body ?? call.body;
  return sent === undefined ? req : req.send(sent);
}

const person: As = (method, url) => install.as('person, login on', method, url);
const agent: As = (method, url) => install.as('verified agent', method, url);
const key: As = (method, url) => install.as('program key', method, url);

let canvas: ReturnType<typeof createRoomSubsystem>['canvas'];
const canvasOf = (chat: string) => canvas.list(`session:${chat}`);

beforeEach(async () => {
  const { db } = install.stores();
  runtimeRegistry.setDb(db);
  canvas = createRoomSubsystem({ db }).canvas;
  canvasModule.setCanvasService(canvas);
  for (const id of [WORK, PRIVATE]) {
    await runtimeRegistry.persistSessionRuntime(id, 'claude-code', { kind: 'interactive' });
  }
  initSessionVisibility(
    (ids) => new Map(ids.map((id) => [id, id === PRIVATE ? 'participants' : 'space'] as const))
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const chat of [WORK, PRIVATE]) {
    for (const doc of canvasOf(chat)) canvas.close(`session:${chat}`, doc.id);
  }
  resetSessionVisibility();
  installProgramReach(null);
});

describe('a chat’s canvas and its handoff', () => {
  it.each(ALL)('%s: a chat an agent may not read is not found', async (name) => {
    const res = await send(name, agent, PRIVATE);
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'session_not_found', title: 'That chat wasn’t found.' });
    expect(res.body).not.toHaveProperty('detail');
  });

  it.each(ALL)('%s: a key held to its own chats finds no other', async (name) => {
    const res = await send(name, key);
    expect([res.status, res.body.code]).toEqual([404, 'session_not_found']);
  });

  it.each(ALL)('%s: an agent is refused on a chat it may read', async (name) => {
    const res = await send(name, agent);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({
      code: 'person_only',
      detail:
        name === 'cancel'
          ? 'Only a person can move or hold a chat.'
          : 'A chat’s canvas is the person’s own.',
    });
    expect(canvasOf(WORK)).toEqual([]);
  });

  it.each(ALL)('%s: a caller nobody can place is refused', async (name) => {
    const token = await send(name, (m, u) => install.as('unverified token', m, u));
    expect([token.status, token.body.code]).toEqual([401, 'agent_identity_unverified']);
    const revoked = await send(name, (m, u) => install.asRevokedAgent(m, u));
    expect([revoked.status, revoked.body.code]).toEqual([401, 'agent_identity_unverified']);
    if (READS.includes(name)) return;
    // The owner exists and is not signed in, so nobody can say this change is theirs.
    const unsigned = await send(name, (m, u) => install.as('person, login off', m, u));
    expect([unsigned.status, unsigned.body.code]).toEqual([401, 'person_session_required']);
  });

  it.each(WRITES)('%s: a key that reaches every chat still changes nothing', async (name) => {
    everyKeyReachesAll(PROGRAM_LEVELS['Full autonomy']);
    const res = await send(name, key);
    expect([res.status, res.body.code]).toEqual([401, 'person_session_required']);
    expect(canvasOf(WORK)).toEqual([]);
  });

  it('a key that reaches every chat reads its canvas', async () => {
    everyKeyReachesAll();
    const doc = canvas.open(`session:${WORK}`, 'owner', PAGE, {});
    expect((await send('list', key)).body.documents).toHaveLength(1);
    expect((await send('read', key, WORK, doc.id)).body.id).toBe(doc.id);
  });

  it.each(ALL)('%s: an id that is not a chat’s is refused in its own words', async (name) => {
    const res = await send(name, person, NOPE);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      code: 'invalid_request',
      detail: 'That chat id isn’t valid.',
    });
    expect(res.body).not.toHaveProperty('issues');
  });

  it.each(['read', 'update', 'close', 'editing'] as const)(
    '%s: a document that is not on this canvas is not found',
    async (name) => {
      const elsewhere = canvas.open(`session:${PRIVATE}`, 'owner', PAGE, {});
      for (const id of ['none', elsewhere.id]) {
        const res = await send(name, person, WORK, id);
        expect(res.status).toBe(404);
        expect(res.body).toMatchObject({
          code: 'not_found',
          detail: 'No such document on this canvas',
        });
      }
      expect(canvasOf(PRIVATE)).toMatchObject([{ id: elsewhere.id, pinned: false }]);
    }
  );

  it('open: a chat this server does not know is not found, and nothing is kept', async () => {
    const res = await send('open', person, GHOST);
    expect([res.status, res.body.code]).toEqual([404, 'session_not_found']);
    expect(canvasOf(GHOST)).toEqual([]);
  });

  it('cancel: a chat that never ran out has nothing to cancel', async () => {
    const res = await send('cancel', person, GHOST);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: 'conflict',
      detail: 'This chat has not run out of usage, so there is nothing to continue.',
    });
  });

  it.each([
    ['open', { content: 5 }],
    ['update', { pinned: 'yes' }],
    ['editing', { editing: 1 }],
  ] as const)('%s: reads the body before the chat id and the caller', async (name, body) => {
    for (const as of [person, agent]) {
      const res = await send(name, as, as === person ? NOPE : WORK, 'none', body);
      expect([res.status, res.body.code]).toEqual([400, 'invalid_request']);
      expect(res.body.issues).toBeDefined();
    }
  });

  it.each(CANVAS)('%s: says so when this server has no canvas, to the person', async (name) => {
    vi.spyOn(canvasModule, 'peekCanvasService').mockReturnValue(undefined);
    const res = await send(name, person);
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({
      code: 'temporarily_unavailable',
      detail: 'The canvas isn’t available on this server.',
    });
    const refused = await send(name, agent);
    expect([refused.status, refused.body.code]).toEqual([403, 'person_only']);
  });

  it('answers the same person from this computer and from their network', async () => {
    for (const kind of ['person, login on', 'network'] as const) {
      const as: As = (method, url) => install.as(kind, method, url);
      const opened = await send('open', as);
      expect(opened.status, kind).toBe(201);
      const id = opened.body.id as string;
      expect((await send('update', as, WORK, id)).body.pinned, kind).toBe(true);
      expect((await send('editing', as, WORK, id)).status, kind).toBe(200);
      const closed = await send('close', as, WORK, id);
      expect([closed.status, closed.text], kind).toEqual([204, '']);
    }
  });
});
