/**
 * Fork, plugin reload, Switch now and the two DevTools hand-ins on the capability
 * mount (DOR-4978): who may call each, in what order it refuses, and what the audit
 * log keeps, the same on each capability's own path and on `/invoke`. What each does
 * to a real chat is `routes/__tests__/sessions-launch-identity.test.ts`,
 * `session-devtools.test.ts` and `sessions-multi-runtime.test.ts`.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { auditEvents } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import { installProgramReach } from '../../../../lib/program-reach/program-reach.js';
import { createCapabilitiesInvokeRoutes } from '../../../../routes/capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../../../../routes/capability-http.js';
import {
  ANA_PATH,
  CALLER_KINDS,
  roomAuthorInstall,
  type CallerKind,
} from '../../../../routes/__tests__/room-author-harness.js';
import { ActivityService } from '../../../record/activity/activity-service.js';
import { resetAuditTrail } from '../../../record/audit/audit-trail.js';
import { wireAuditTrail } from '../../../record/audit/wire-audit-trail.js';
import { createCapabilityAttributionObserver } from '../../agent-identity/capability-attribution.js';
import { composeRegistry } from '../../capabilities/index.js';
import {
  chatDevtoolsCapabilities,
  setChatDevtoolsControl,
  type ChatDevtoolsControl,
} from '../chat-doors/chat-devtools-capabilities.js';
import {
  chatProcessCapabilities,
  setChatProcessControl,
  type ChatProcessControl,
} from '../chat-doors/chat-process-capabilities.js';

/** A chat nobody but a person may read, and one an agent works in. */
const PRIVATE = '00000000-0000-4000-8000-0000000000a1';
const WORK = '00000000-0000-4000-8000-0000000000b2';
const FORKED = {
  id: '00000000-0000-4000-8000-0000000000c3',
  title: 'Made up',
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
  permissionMode: 'default' as const,
  runtime: 'fake',
};
/** What the made-up page said, which no audit row may hold. */
const PAGE_WORDS = 'made-up-words-from-the-page';
const BATCH = {
  seq: 1,
  console: [{ level: 'log', text: PAGE_WORDS, timestamp: 1 }],
  network: [],
};

const fork = vi.fn<ChatProcessControl['fork']>();
const reloadPlugins = vi.fn<ChatProcessControl['reloadPlugins']>();
const switchNow = vi.fn<ChatProcessControl['switchNow']>();
const ingest = vi.fn<ChatDevtoolsControl['ingest']>();
const resolveAction = vi.fn<ChatDevtoolsControl['resolveAction']>();

const capabilities = [...chatProcessCapabilities, ...chatDevtoolsCapabilities];
let feed: ActivityService | undefined;
const install = roomAuthorInstall(() => {
  feed = new ActivityService(install.stores().db);
  const registry = composeRegistry(
    [{ name: 'sessions', capabilities }],
    { logger: noopLogger },
    createCapabilityAttributionObserver(feed)
  );
  return [
    { path: '/', routes: createCapabilityHttpRoutes({ registry: () => registry, capabilities }) },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
  ];
});

type Door = 'its path' | '/invoke';
const DOORS: Door[] = ['its path', '/invoke'];

interface Action {
  id: string;
  path: string;
  /** Where the body lands in the input, and a body it takes. */
  field?: string;
  body?: object;
  /** Its status on its own path. */
  ok: number;
  ran: () => unknown;
}
const FORK: Action = {
  id: 'sessions.fork',
  path: 'fork',
  field: 'request',
  body: { title: 'Copy' },
  ok: 201,
  ran: () => fork,
};
const RELOAD: Action = {
  id: 'sessions.reload_plugins',
  path: 'reload-plugins',
  ok: 200,
  ran: () => reloadPlugins,
};
const SWITCH: Action = {
  id: 'sessions.switch_now',
  path: 'process/switch',
  ok: 200,
  ran: () => switchNow,
};
const CAPTURES: Action = {
  id: 'sessions.hand_in_page_captures',
  path: 'devtools/ingest',
  field: 'captures',
  body: BATCH,
  ok: 204,
  ran: () => ingest,
};
const ACTED: Action = {
  id: 'sessions.hand_in_browser_result',
  path: 'devtools/action',
  field: 'result',
  body: { requestId: 'made-up-request', ok: false, did: PAGE_WORDS },
  ok: 204,
  ran: () => resolveAction,
};
/** The doors that ask only whether the caller may read the chat. */
const OPEN = [FORK, RELOAD, CAPTURES, ACTED].map((action) => [action.id, action] as const);

/** One call as one caller, through one door. */
function call(
  kind: CallerKind,
  door: Door,
  action: Action,
  chat = WORK,
  body: object | undefined = action.body
) {
  if (door === 'its path') {
    return install.as(kind, 'post', `/api/sessions/${chat}/${action.path}`).send(body);
  }
  return install
    .as(kind, 'post', `/api/capabilities/${action.id}/invoke`)
    .send({ id: chat, ...(action.field && { [action.field]: body }) });
}

/** The read rule, made up: a caller with an agent token reads only the work chat. */
const mayReadChat: ChatProcessControl['mayReadChat'] = (context, chatId) =>
  (context.identity === undefined && !context.agentIdentityPresented) || chatId === WORK;

beforeAll(() => {
  setChatProcessControl({ mayReadChat, fork, reloadPlugins, switchNow });
  setChatDevtoolsControl({ mayReadChat, ingest, resolveAction });
  const { db } = install.stores();
  wireAuditTrail({ db, activity: feed!, installId: 'inst-1', readOwnerAccount: () => null });
});
afterAll(() => {
  setChatProcessControl(undefined);
  setChatDevtoolsControl(undefined);
  resetAuditTrail();
});
beforeEach(() => {
  vi.clearAllMocks();
  fork.mockResolvedValue(FORKED);
  reloadPlugins.mockResolvedValue({ commandCount: 1, pluginCount: 2, errorCount: 0 });
  switchNow.mockResolvedValue({ switched: true });
});

/** Every level a key can have. */
const LEVELS = Object.keys(PROGRAM_LEVELS) as (keyof typeof PROGRAM_LEVELS)[];
const HAND_INS = [CAPTURES, ACTED].map((action) => [action.id, action] as const);

/** Every key reaches all chats, at this level. */
const keysAt = (level: (typeof LEVELS)[number]) =>
  installProgramReach({
    setting: () => ({ reach: 'all', level: PROGRAM_LEVELS[level], wordsTrusted: false }),
    seated: () => new Set(),
    savedKeyId: () => undefined,
  });

describe.each(DOORS)('a key through %s', (door) => {
  afterEach(() => installProgramReach(null));

  it.each([FORK, RELOAD].map((action) => [action.id, action] as const))(
    '%s runs for a key at Full autonomy, and at no other level',
    async (_id, action) => {
      for (const level of LEVELS) {
        keysAt(level);
        const { status } = await call('program key', door, action);
        const ran = door === 'its path' ? action.ok : 200;
        expect(status, level).toBe(level === 'Full autonomy' ? ran : 403);
      }
      expect(action.ran()).toHaveBeenCalledOnce();
    }
  );

  it.each(HAND_INS)(
    '%s comes from the app’s window, and no key at any level',
    async (_id, action) => {
      for (const level of LEVELS) {
        keysAt(level);
        const res = await call('program key', door, action);
        expect([res.status, res.body.code], level).toEqual([403, 'person_only']);
        expect(res.body.detail, level).toBe(
          'A key can’t do this, whatever its level. Do it in the DorkOS app.'
        );
      }
      expect(action.ran()).not.toHaveBeenCalled();
      for (const kind of ['person, login on', 'person, login off'] as const) {
        const res = await call(kind, door, action).set('X-Client-Id', 'window-1');
        expect(res.status, kind).toBe(door === 'its path' ? 204 : 200);
      }
      expect(action.ran()).toHaveBeenCalledTimes(2);
    }
  );
});

describe.each(DOORS)('through %s', (door) => {
  it.each(OPEN)('%s runs for every caller who reaches the chat', async (_id, action) => {
    for (const kind of CALLER_KINDS) {
      const res = await call(kind, door, action);
      // A key made with no choice reaches only its own chats, and this is not one of them.
      const ran = door === 'its path' ? action.ok : 200;
      expect(res.status, kind).toBe(kind === 'program key' ? 404 : ran);
    }
    expect(action.ran()).toHaveBeenCalledTimes(CALLER_KINDS.length - 1);
  });

  it.each(OPEN)('%s checks the id, then the chat, then the body', async (_id, action) => {
    const broken = { seq: 'no', upToMessageId: 5 };
    const badId = await call('verified agent', door, action, 'not-a-chat', broken);
    expect(badId.status).toBe(400);
    expect(badId.body.detail).toBe('That chat id isn’t valid.');
    const hidden = await call('verified agent', door, action, PRIVATE, broken);
    expect(hidden.status).toBe(404);
    expect(hidden.body.code).toBe('session_not_found');
    if (action.field) {
      const refused = await call('verified agent', door, action, WORK, broken);
      expect(refused.status).toBe(400);
      expect(refused.body.code).toBe('invalid_request');
    }
    expect(action.ran()).not.toHaveBeenCalled();
  });

  it('Switch now runs for the signed-in owner, and refuses everyone else first', async () => {
    for (const kind of ['person, login on', 'network'] as const) {
      expect((await call(kind, door, SWITCH)).status, kind).toBe(200);
    }
    expect(switchNow).toHaveBeenCalledTimes(2);
    // An owner exists, so a caller with no session is nobody the server can name.
    for (const chat of [WORK, PRIVATE]) {
      for (const kind of ['person, login off', 'verified agent', 'unverified token'] as const) {
        const res = await call(kind, door, SWITCH, chat);
        expect(res.status, kind).toBe(403);
        expect(res.body.code, kind).toBe('person_only');
      }
    }
    expect(switchNow).toHaveBeenCalledTimes(2);
  });

  it('a fork is asked for as its real caller', async () => {
    await call('verified agent', door, FORK);
    expect(JSON.stringify(fork.mock.calls[0]![1].launcher)).toContain(ANA_PATH);
    await call('unverified token', door, FORK);
    expect(fork.mock.calls[1]![1].launcher).toEqual({ kind: 'unidentified' });
  });

  it('a fork refused its folder keeps the place rule’s status, code and words', async () => {
    const problem = { code: 'desk_not_own', detail: 'Made-up reason.' } as never;
    fork.mockResolvedValue({ refused: 'place', problem });
    const res = await call('verified agent', door, FORK);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'desk_not_own', detail: 'Made-up reason.' });
  });

  it.each([
    ['RELOAD_NEEDS_A_MESSAGE', 409, 'conflict'],
    ['RELOAD_FAILED', 500, 'internal_error'],
    ['RELOAD_NOT_SUPPORTED', 501, 'not_supported'],
    ['not-confirmed', 504, 'temporarily_unavailable'],
  ] as const)('a reload that went wrong (%s) answers %i', async (refused, status, code) => {
    reloadPlugins.mockResolvedValue({ refused });
    const res = await call('person, login on', door, RELOAD);
    expect(res.status).toBe(status);
    expect(res.body.code).toBe(code);
  });

  it('captures over the cap are told apart from broken ones', async () => {
    const console = Array.from({ length: 501 }, () => BATCH.console[0]);
    const res = await call('person, login on', door, CAPTURES, WORK, { ...BATCH, console });
    expect(res.status).toBe(413);
    expect(res.body.code).toBe('request_too_large');
  });

  it('hands on the window’s id as sent, and makes none up', async () => {
    await call('person, login on', door, CAPTURES).set('X-Client-Id', 'made-up-window');
    await call('person, login on', door, CAPTURES);
    expect(ingest.mock.calls.map((args) => args[2])).toEqual(['made-up-window', undefined]);
  });

  it('records what an agent handed in without what the page said', async () => {
    const rows = () => install.stores().db.select().from(auditEvents).all();
    const before = rows().length;
    const mine = () => rows().slice(before);
    await call('person, login on', door, CAPTURES);
    await call('verified agent', door, CAPTURES);
    await call('verified agent', door, ACTED);
    await vi.waitFor(() =>
      expect(
        mine()
          .filter((row) => row.action === 'capability.invoked')
          .map((row) => row.targetId)
      ).toEqual([CAPTURES.id, ACTED.id])
    );
    expect(JSON.stringify(mine())).not.toContain(PAGE_WORDS);
  });
});
