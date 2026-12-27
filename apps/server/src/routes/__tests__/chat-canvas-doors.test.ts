/**
 * A chat's own canvas and cancelling its handoff (DOR-4978): who each caller is
 * told they are, and what is checked first, on every route and by id.
 *
 * Driven over the real `/api` chain, a real owner sign-in and key, the real
 * session routes and a real canvas, so an answer here is the one the app gets.
 * What each route does when it works is `session-canvas.test.ts` and
 * `session-continue.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import { PROGRAM_LEVELS, type ProgramLevelName } from '@dorkos/shared/program-schemas';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import * as canvasModule from '../../services/canvas/index.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { chatWindowDomain } from '../../services/core/runtime-doors/chat-window-capabilities.js';
import { continueOptionsDomain } from '../../services/core/runtime-doors/continue-options-capability.js';
import { ContinueError } from '../../services/session/fleet/continue-in-flight.js';
import * as continueService from '../../services/session/fleet/continue-service.js';
import { logger } from '../../lib/logger.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import {
  initSessionVisibility,
  resetSessionVisibility,
} from '../../services/record/audit/session-visibility.js';
import { createRoomSubsystem } from '../../services/rooms/index.js';
import { continueOptionsDeps } from '../../startup/steps/capability-wiring/route-door-deps.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes, honoPath, mountedCapabilities } from '../capability-http.js';
import { SKIPPABLE_MIDDLEWARE } from '../capability-mount-skips.js';
import { createSessionRoutes } from '../sessions.js';
import { roomAuthorInstall } from './room-author-harness.js';

const WORK = '00000000-0000-4000-8000-0000000000a1';
/** The person's own chat, which no agent may read. */
const PRIVATE = '00000000-0000-4000-8000-0000000000b2';
/** A chat id nothing here ever used. */
const GHOST = '00000000-0000-4000-8000-0000000000c3';
const NOPE = 'nope';
const PAGE = { type: 'url', url: 'https://example.test/report' } as const;

/** Every call the registry reports, which is what writes an audit row. */
const reported = vi.fn();

const install = roomAuthorInstall(() => {
  const domains = [chatWindowDomain, continueOptionsDomain];
  const capabilities = domains.flatMap((domain) => [...domain.capabilities]);
  const deps = { logger: noopLogger, continueOptionsDeps };
  const registry = composeRegistry(domains, deps, reported);
  return [
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
    { path: '/', routes: createCapabilityHttpRoutes({ registry: () => registry, capabilities }) },
    { path: '/api/sessions', routes: createSessionRoutes() },
  ];
});

type Method = 'get' | 'post' | 'patch' | 'delete';
interface Call {
  id: string;
  method: Method;
  /** The path under the chat, or under its canvas document. */
  tail: (documentId: string) => string;
  body?: Record<string, unknown>;
}
const CALLS = {
  list: { id: 'sessions.list_canvas', method: 'get', tail: () => '/canvas' },
  read: { id: 'sessions.read_canvas_document', method: 'get', tail: (doc) => `/canvas/${doc}` },
  open: {
    id: 'sessions.open_canvas_document',
    method: 'post',
    tail: () => '/canvas',
    body: { content: PAGE },
  },
  update: {
    id: 'sessions.update_canvas_document',
    method: 'patch',
    tail: (doc) => `/canvas/${doc}`,
    body: { pinned: true },
  },
  close: {
    id: 'sessions.close_canvas_document',
    method: 'delete',
    tail: (doc) => `/canvas/${doc}`,
  },
  editing: {
    id: 'sessions.set_canvas_editing',
    method: 'post',
    tail: (doc) => `/canvas/${doc}/editing`,
    body: { editing: true },
  },
  cancel: { id: 'sessions.cancel_continue', method: 'delete', tail: () => '/continue' },
} satisfies Record<string, Call>;
type Name = keyof typeof CALLS;
const ALL = Object.keys(CALLS) as Name[];
const CANVAS = ALL.filter((name) => name !== 'cancel');
const READS: Name[] = ['list', 'read'];
const WRITES = ALL.filter((name) => !READS.includes(name));

type As = (method: Method, url: string) => ReturnType<typeof install.as>;

type Send = (
  name: Name,
  as: As,
  chat?: string,
  documentId?: string,
  body?: object
) => ReturnType<As>;

/** One call, on the path. */
const onPath: Send = (name, as, chat = WORK, documentId = 'none', body) => {
  const call: Call = CALLS[name];
  const req = as(call.method, `/api/sessions/${chat}${call.tail(documentId)}`);
  const sent = body ?? call.body;
  return sent === undefined ? req : req.send(sent);
};

/** The same call by id. */
const byId: Send = (name, as, chat = WORK, documentId = 'none', body) => {
  const call: Call = CALLS[name];
  return as('post', `/api/capabilities/${call.id}/invoke`).send({
    ...(body ?? call.body),
    sessionId: chat,
    ...(call.tail('') === '/canvas' || name === 'cancel' ? {} : { documentId }),
  });
};

const person: As = (method, url) => install.as('person, login on', method, url);
const agent: As = (method, url) => install.as('verified agent', method, url);
const key: As = (method, url) => install.as('program key', method, url);

/** Give every key one reach and level, optionally as the command line's saved key. */
function keyWith(reach: 'own' | 'all', level: ProgramLevelName, saved = false): void {
  const { id } = install.stores().db.$client.prepare('SELECT id FROM apikey').get() as {
    id: string;
  };
  installProgramReach({
    setting: () => ({ reach, level: PROGRAM_LEVELS[level], wordsTrusted: false }),
    seated: () => new Set(),
    savedKeyId: () => (saved ? id : undefined),
  });
}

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
  reported.mockClear();
  vi.restoreAllMocks();
  for (const chat of [WORK, PRIVATE]) {
    for (const doc of canvasOf(chat)) canvas.close(`session:${chat}`, doc.id);
  }
  resetSessionVisibility();
  installProgramReach(null);
});

describe.each([
  ['on its path', onPath, { opened: 201, closed: 204 }],
  ['by id', byId, { opened: 200, closed: 200 }],
] as const)('a chat’s canvas and its handoff, %s', (_door, send, ok) => {
  it.each(ALL)('%s: a chat an agent may not read is not found', async (name) => {
    const res = await send(name, agent, PRIVATE);
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'session_not_found', title: 'That chat wasn’t found.' });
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
      expect(opened.status, kind).toBe(ok.opened);
      const id = opened.body.id as string;
      expect((await send('update', as, WORK, id)).body.pinned, kind).toBe(true);
      expect((await send('editing', as, WORK, id)).status, kind).toBe(200);
      const closed = await send('close', as, WORK, id);
      expect(closed.status, kind).toBe(ok.closed);
      expect(canvasOf(WORK), kind).toEqual([]);
    }
  });

  it.each(['Read only', 'Ask first', 'Act', 'Full autonomy'] as const)(
    'refuses a change from a key that reaches every chat, whatever its level: %s',
    async (level) => {
      for (const saved of [false, true]) {
        for (const name of WRITES) {
          keyWith('all', level, saved);
          const res = await send(name, key);
          expect([res.status, res.body.code], name).toEqual([401, 'person_session_required']);
        }
      }
      expect(canvasOf(WORK)).toEqual([]);
    }
  );

  it('holds the command line’s saved key to its own chats', async () => {
    for (const name of ALL) {
      keyWith('own', 'Full autonomy', true);
      const res = await send(name, key);
      expect([res.status, res.body.code], name).toEqual([404, 'session_not_found']);
    }
  });

  it.each(ALL)('%s: an id that is not a chat’s, from a caller it would refuse', async (name) => {
    // The doors that take a body ask who is calling before they read the chat id.
    const want = 'body' in CALLS[name] ? 401 : 400;
    const statuses: Record<string, number> = {};
    for (const reach of ['own', 'all'] as const) {
      keyWith(reach, 'Full autonomy');
      statuses[`key, ${reach}`] = (await send(name, key, NOPE)).status;
    }
    for (const kind of ['unverified token', 'person, login off'] as const) {
      statuses[kind] = (await send(name, (m, u) => install.as(kind, m, u), NOPE)).status;
    }
    expect(new Set(Object.values(statuses)), JSON.stringify(statuses)).toEqual(new Set([want]));
    expect((await send(name, agent, NOPE)).status).toBe(400);
  });

  it.each([
    [409, 'NOT_HANDING_OFF', 'There is no handoff to cancel.'],
    [409, 'ALREADY_MOVED', 'This work already continued in another chat.'],
    [409, 'MOVING', 'This work is already moving to another account.'],
    [503, 'FLOW_UNREACHABLE', continueService.FLOW_UNREACHABLE_MESSAGE],
  ] as const)('cancel: %s %s in the continue service’s words', async (status, code, says) => {
    const refused = new ContinueError(status, code, says);
    vi.spyOn(continueService, 'cancelAutoContinue').mockRejectedValue(refused);
    const res = await send('cancel', person);
    expect(res.status).toBe(status);
    expect(res.body).toMatchObject({
      code: status === 409 ? 'conflict' : 'temporarily_unavailable',
      detail: says,
    });
  });

  it('reports each change once, and a refused one as not done', async () => {
    const opened = await send('open', person);
    await send('close', person, WORK, opened.body.id as string);
    await send('update', person);
    expect(reported.mock.calls.map(([call]) => [call.capability.id, call.ok])).toEqual([
      [CALLS.open.id, true],
      [CALLS.close.id, true],
      [CALLS.update.id, false],
    ]);
  });

  it('logs a cancel that failed once, by its message only', async () => {
    vi.spyOn(continueOptionsDeps, 'cancel').mockRejectedValue(new Error('marker-7d20'));
    const errors = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const res = await send('cancel', person);
    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({
      code: 'internal_error',
      detail: 'Something went wrong, and nothing was changed.',
    });
    expect(res.text).not.toContain('marker-7d20');
    expect(errors.mock.calls).toEqual([
      ['[session-continue] continue (cancel) failed', { err: 'marker-7d20' }],
    ]);
  });
});

it('every door that skips the chat read guard because it declares it, declares it', () => {
  const guarded = new Set(
    mountedCapabilities().flatMap(({ surfaces: { http } }) =>
      http?.sessionReadGuard ? [`${http.method.toUpperCase()} ${honoPath(http.path)}`] : []
    )
  );
  const skips = Object.entries(SKIPPABLE_MIDDLEWARE)
    .filter(([, { why }]) => why.includes('`http.sessionReadGuard`'))
    .map(([row]) => row.split(' skips ALL ')[0]!);
  expect(skips.length).toBeGreaterThanOrEqual(ALL.length);
  expect(skips.filter((door) => !guarded.has(door))).toEqual([]);
});
