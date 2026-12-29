/**
 * Message search and sending a report on the capability mount (`search.list`, `feedback.create`,
 * DOR-4978): each answers every caller what its deleted hand route did, on its REST path and on
 * `/invoke`. The hand routes are rebuilt as they were in `one-off-hand-routes.ts`. Beside them, who
 * may turn network access on or off, or choose what the web may do here, and what a program's key
 * may do with each, on its path and by its id.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import { createLanAccessStatus } from '@dorkos/test-utils';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import { createTestDb } from '@dorkos/test-utils/db';
import type { Test } from '@dorkos/test-utils/supertest';

import { logger } from '../../lib/logger.js';
import { everyKeyReachesAll } from '../../lib/program-reach/__tests__/program-fixture.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { ApprovalService } from '../../services/core/approvals/approval-service.js';
import {
  composeRegistry,
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../services/core/capabilities/index.js';
import { createLanAccessDomain } from '../../services/core/lan-access/lan-access-capabilities.js';
import { getRoomService } from '../../services/rooms/index.js';
import { readerFor } from '../../services/record/audit/audit-capabilities.js';
import { readableSessionIds } from '../../services/record/audit/session-visibility.js';
import type { SearchScope } from '../../services/search/index.js';
import { searchDomain } from '../../services/search/search-capability.js';
import { sessionRelayDomain } from '../../services/core/session-relay-doors/session-relay-capabilities.js';
import { sessionRelayRefusal } from '../session-relay-precheck.js';
import { feedbackDomain } from '../../services/telemetry/reporters/feedback-history-capability.js';
import type { FeedbackSendDeps } from '../../services/telemetry/reporters/feedback-send-capability.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { deletedHandRoutes } from './one-off-hand-routes.js';
import { roomAuthorInstall, type CallerKind } from './room-author-harness.js';

// Spec right, setup changes (§8.7): these rows test each door's own answer to a key, so every
// key reaches every chat at the highest level.
beforeEach(() => everyKeyReachesAll(PROGRAM_LEVELS['Full autonomy']));
afterEach(() => installProgramReach(null));

/** Every query the index was handed, in order. */
const queries: unknown[] = [];

/** What the index was asked for, spelled out, so a wider scope shows in the answer itself. */
const answer = ({ rooms, sessions }: SearchScope, raw: unknown) => {
  queries.push(raw);
  if ((raw as { q?: unknown }).q === 'long') {
    return { ok: false as const, detail: `Nothing is called '${'x'.repeat(12_000)}'.` };
  }
  if ((raw as { q?: unknown }).q === 'bad') {
    return { ok: false as const, detail: 'A made-up reason the search can’t read.' };
  }
  const seen =
    typeof sessions === 'boolean' ? String(sessions) : `only ${[...sessions.readable(['c-1'])]}`;
  const where = rooms === 'all' ? 'all' : JSON.stringify([...rooms]);
  return {
    ok: true as const,
    response: { results: [], warnings: [{ source: seen, message: where }] },
  };
};

const sent = vi.fn(async (..._args: Parameters<FeedbackSendDeps['send']>) => ({ ok: true }));
const send: FeedbackSendDeps = {
  identityOf: async (userId) => ({ userId, email: 'made-up@example.test', name: 'Made Up' }),
  serverLog: async () => undefined,
  chatExcerpt: async () => 'chat words',
  roomExcerpt: async (roomId, reader) => ({ text: `${roomId} as ${reader.authorId}` }),
  send: sent,
};

const writeSetting = vi.fn();
let status = createLanAccessStatus({ supported: true });

const updatePin = vi.fn(async () => null);
const relay = { isHub: () => false, enabled: () => true };
const link = vi.fn();

const domains = [
  searchDomain,
  feedbackDomain,
  sessionRelayDomain,
  createLanAccessDomain({
    status: () => status,
    reconcile: async () => status,
    needsLogin: () => null,
    writeSetting,
  }),
];

const install = roomAuthorInstall(() => {
  const registry = composeRegistry(domains, {
    logger: noopLogger,
    searchDoorDeps: {
      answer,
      roomScope: (viewer) => getRoomService().searchScope(viewer),
      readableSessions: (context, ids) => readableSessionIds(readerFor({}, context), ids),
    },
    feedbackHistoryDeps: { list: async () => [] },
    feedbackSendDeps: send,
    sessionRelayDeps: {
      ...relay,
      ownerExists: () => true,
      readPin: () => null,
      updatePin,
      link,
      suggestedName: () => 'Made-up Mac',
      withPinLock: (change: () => unknown) => change(),
    } as never,
  });
  const ports = { prechecks: { 'session-relay': () => sessionRelayRefusal(relay) } };
  return [
    {
      path: '/',
      routes: createCapabilityHttpRoutes({
        registry: () => registry,
        capabilities: domains.flatMap((domain) => domain.capabilities),
        ports,
      }),
    },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry, ports) },
    { path: '/api/twin', routes: deletedHandRoutes({ answer, send, status: () => status }) },
  ];
});

const ROWS = [
  'person, login on',
  'person, login off',
  'verified agent',
  'unverified token',
  'program key',
  'network',
  'revoked agent',
] as const;
type Row = (typeof ROWS)[number];

/** One request as one caller. */
const ask = (row: Row, method: 'get' | 'post' | 'patch', url: string): Test =>
  row === 'revoked agent'
    ? install.asRevokedAgent(method, url)
    : install.as(row as CallerKind, method, url);

/** What a door answered, in full. */
async function answered(req: Test, body?: unknown) {
  const res = await (body === undefined ? req : req.send(body as object));
  return { status: res.status, body: res.body };
}

const byId = (row: Row, id: string, input: object) =>
  answered(ask(row, 'post', `/api/capabilities/${id}/invoke`), input);

/** The two ways in to each action a program's key is tested on. */
const DOORS = ['on its path', 'by id'] as const;
const PATHS = { 'feedback.create': '/api/feedback', 'lan-access.set': '/api/lan-access' } as const;

/** A program's key asking for one action, through one of its doors. */
function keyAsks(door: (typeof DOORS)[number], id: keyof typeof PATHS, input: object) {
  if (door === 'by id') return byId('program key', id, input);
  return answered(ask('program key', 'post', PATHS[id]), input);
}

/** What a key hears for what no key may do. */
const NO_KEY = 'A key can’t do this, whatever its level. Do it in the DorkOS app.';

describe('GET /api/search answers as its hand route did', () => {
  it.each(ROWS.flatMap((row) => ['hello', 'bad'].map((q) => ({ row, q }))))(
    '$row, q=$q',
    async ({ row, q }) => {
      const hand = await answered(ask(row, 'get', `/api/twin/search?q=${q}`));
      expect(await answered(ask(row, 'get', `/api/search?q=${q}`))).toEqual(hand);
      expect(await byId(row, 'search.list', { q })).toEqual(hand);
      if (row === 'unverified token' || row === 'revoked agent') {
        expect(hand.status).toBe(401); // before the query is read
      } else {
        expect(hand.status).toBe(q === 'bad' ? 400 : 200);
      }
    }
  );

  it('says the whole sentence when it names a very long source', async () => {
    const hand = await answered(ask('person, login on', 'get', '/api/twin/search?q=long'));
    expect(hand.body.detail).toHaveLength(12_021);
    expect(await answered(ask('person, login on', 'get', '/api/search?q=long'))).toEqual(hand);
  });

  it.each(['', 'q=123&limit=5&other=1', 'q=true&limit=abc', 'q=a&q=b', 'q%5Bx%5D=1'])(
    'hands the index the query as its hand route did: ?%s',
    async (query) => {
      queries.length = 0;
      await answered(ask('person, login on', 'get', `/api/twin/search?${query}`));
      await answered(ask('person, login on', 'get', `/api/search?${query}`));
      expect(queries).toHaveLength(2);
      expect(queries[1]).toEqual(queries[0]);
    }
  );

  it('answers a person whose request carries an approval token, unlike the room routes', async () => {
    for (const url of ['/api/twin/search?q=hello', '/api/search?q=hello']) {
      const res = await ask('person, login on', 'get', url).set('X-DorkOS-Approval', 'x');
      expect([url, res.status]).toEqual([url, 200]);
    }
  });

  it('never shows an agent a person’s own chats, and shows the owner every one', async () => {
    const agent = await answered(ask('verified agent', 'get', '/api/search?q=hello'));
    expect(agent.body.warnings[0]).toEqual({ source: 'only ', message: '[]' });
    const owner = await answered(ask('person, login on', 'get', '/api/search?q=hello'));
    expect(owner.body.warnings[0]).toEqual({ source: 'true', message: 'all' });
  });
});

describe('POST /api/feedback answers as its hand route did', () => {
  const REPORT = { kind: 'bug', message: 'made up', roomId: 'room-1', includeTranscript: true };
  beforeEach(() => sent.mockClear());

  // A revoked agent and a program's key have their own rows below.
  const alike = ROWS.filter((row) => row !== 'revoked agent' && row !== 'program key');
  it.each(alike)('%s', async (row) => {
    const hand = await answered(ask(row, 'post', '/api/twin/feedback'), REPORT);
    const rest = await answered(ask(row, 'post', '/api/feedback'), REPORT);
    expect(rest).toEqual(hand);
    const [first, second] = sent.mock.calls;
    expect(second).toEqual(first);
    expect(await byId(row, 'feedback.create', REPORT)).toEqual(hand);
    expect(sent.mock.calls[2]).toEqual(first);
    const agent = row === 'verified agent' || row === 'unverified token';
    expect(hand.status).toBe(agent ? 403 : 200);
    if (agent) expect(hand.body.code).toBe('person_only');
    else expect(first![0].transcriptExcerpt).toMatch(/^room-1 as ./u);
  });

  it.each([null, ...Object.values(PROGRAM_LEVELS)])(
    'a program’s key on the path, and by id, at level %j',
    async (level) => {
      everyKeyReachesAll(level);
      for (const door of DOORS) {
        const res = await keyAsks(door, 'feedback.create', REPORT);
        expect([res.status, res.body.code, res.body.detail]).toEqual([403, 'person_only', NO_KEY]);
      }
      expect(sent).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['an unknown kind', { kind: 'praise', message: 'x' }],
    ['a field it does not have', { kind: 'bug', message: 'x', reporterEmail: 'a@example.test' }],
    ['nothing', {}],
  ])('refuses %s with the same body, and an agent before it is read', async (_what, body) => {
    const hand = await answered(ask('person, login on', 'post', '/api/twin/feedback'), body);
    expect(hand.status).toBe(400);
    expect(await answered(ask('person, login on', 'post', '/api/feedback'), body)).toEqual(hand);
    expect(await byId('person, login on', 'feedback.create', body)).toEqual(hand);
    const agent = await answered(ask('verified agent', 'post', '/api/feedback'), body);
    expect(agent.body.code).toBe('person_only');
    expect(sent).not.toHaveBeenCalled();
  });

  it('refuses a list as the report, and an agent sending one', async () => {
    const person = await answered(ask('person, login on', 'post', '/api/feedback'), []);
    expect([person.status, person.body.code]).toEqual([400, 'invalid_request']);
    const agent = await answered(ask('verified agent', 'post', '/api/feedback'), []);
    expect([agent.status, agent.body.code]).toEqual([403, 'person_only']);
  });

  it('takes nothing from the address, as the hand route read only the body', async () => {
    const url = '/api/feedback?anonymous=true&nonsense=1';
    const rest = await answered(ask('person, login on', 'post', url), REPORT);
    expect(rest.status).toBe(200);
    expect(sent.mock.calls[0]![1]).toMatchObject({ name: 'Made Up' });
  });

  it('refuses an agent whose access was turned off with the gate’s 403', async () => {
    const res = await answered(ask('revoked agent', 'post', '/api/feedback'), REPORT);
    expect([res.status, res.body.code]).toEqual([403, 'forbidden']);
    expect(sent).not.toHaveBeenCalled();
  });

  it('answers a failure inside with the server’s own 500, its words never in the log', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    sent.mockRejectedValueOnce(new Error('MARKER-made-up-secret'));
    const res = await answered(ask('person, login on', 'post', '/api/feedback'), REPORT);
    expect([res.status, res.body.code]).toEqual([500, 'internal_error']);
    expect(res.body.detail).toBe('DorkOS hit an error. It’s in the server log.');
    expect(JSON.stringify(error.mock.calls)).not.toContain('MARKER');
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});

describe('lan-access.set by its id', () => {
  beforeEach(() => writeSetting.mockClear());

  it.each(['verified agent', 'unverified token', 'program key', 'network'] as const)(
    'never opens network access for %s',
    async (row) => {
      const rest = await answered(ask(row, 'post', '/api/lan-access'), { enabled: true });
      const invoke = await byId(row, 'lan-access.set', { enabled: true });
      expect([rest.status, invoke.status]).toEqual([403, 403]);
      expect(writeSetting).not.toHaveBeenCalled();
    }
  );

  it.each(
    ROWS.filter((row) => row !== 'revoked agent').flatMap((row) =>
      [true, false].map((supported) => ({ row, supported }))
    )
  )('answers $row opening it as its hand route did, supported=$supported', async (cell) => {
    status = createLanAccessStatus({ supported: cell.supported });
    try {
      const said = ({ status: code, body }: Awaited<ReturnType<typeof answered>>) => [
        code,
        body.code,
        body.detail ?? body.error,
      ];
      const input = { enabled: true };
      const hand = said(await answered(ask(cell.row, 'post', '/api/twin/lan-access'), input));
      const invoke = said(await byId(cell.row, 'lan-access.set', input));
      const rest = said(await answered(ask(cell.row, 'post', '/api/lan-access'), input));
      if (cell.row === 'network') {
        // The path is on the network's own refusal list, which the made-up twin is not.
        expect(rest.slice(0, 2)).toEqual([403, 'not_from_network']);
        expect(invoke.slice(0, 2)).toEqual([403, 'not_from_network']);
      } else expect([rest, invoke]).toEqual([hand, hand]);
      expect(writeSetting).not.toHaveBeenCalled();
    } finally {
      status = createLanAccessStatus({ supported: true });
    }
  });

  it('refuses an agent whose access was turned off with the gate’s 403, either way', async () => {
    for (const enabled of [true, false]) {
      const rest = await answered(ask('revoked agent', 'post', '/api/lan-access'), { enabled });
      const invoke = await byId('revoked agent', 'lan-access.set', { enabled });
      expect([rest.status, rest.body.code]).toEqual([403, 'forbidden']);
      expect([invoke.status, invoke.body.code]).toEqual([403, 'forbidden']);
    }
    expect(writeSetting).not.toHaveBeenCalled();
  });

  it.each([
    ['post', '/api/lan-access', 'enabled'],
    ['patch', '/api/session-relay/level', 'level'],
  ] as const)('names the missing field for %s %s with no body at all', async (verb, url, field) => {
    const res = await ask('person, login on', verb, url);
    expect([res.status, res.body.code]).toEqual([400, 'invalid_request']);
    expect(Object.keys(res.body.issues.fieldErrors)).toEqual([field]);
  });

  it.each(['person, login on', 'person, login off', 'verified agent', 'program key'] as const)(
    'closes it for %s, as on its path',
    async (row) => {
      expect((await answered(ask(row, 'post', '/api/lan-access'), { enabled: false })).status).toBe(
        200
      );
      expect((await byId(row, 'lan-access.set', { enabled: false })).status).toBe(200);
      expect(writeSetting.mock.calls).toEqual([[false], [false]]);
    }
  );
});

describe.each(DOORS)('lan-access.set for a program’s key, %s', (door) => {
  let approvals: ApprovalService;
  const turn = (enabled: boolean) => keyAsks(door, 'lan-access.set', { enabled });
  beforeEach(() => {
    writeSetting.mockClear();
    approvals = new ApprovalService(createTestDb());
    initCapabilityTierGate({ approvals });
  });
  afterEach(() => resetCapabilityTierGate());

  it('turns it off at Full autonomy, and never on, and asks nobody', async () => {
    everyKeyReachesAll(PROGRAM_LEVELS['Full autonomy']);
    const on = await turn(true);
    expect([on.status, on.body.code]).toEqual([403, 'person_only']);
    expect(writeSetting).not.toHaveBeenCalled();
    expect((await turn(false)).status).toBe(200);
    expect(writeSetting.mock.calls).toEqual([[false]]);
    expect(approvals.listPending()).toEqual([]);
  });

  it.each([null, 'Read only', 'Ask first', 'Act'] as const)(
    'changes nothing at %s',
    async (level) => {
      everyKeyReachesAll(level && PROGRAM_LEVELS[level]);
      for (const enabled of [true, false]) {
        const res = await turn(enabled);
        expect([res.status, res.body.code]).toEqual([403, 'forbidden']);
        expect(res.body.detail).toContain('A key needs Full autonomy');
      }
      expect(approvals.listPending()).toEqual([]);
      expect(writeSetting).not.toHaveBeenCalled();
    }
  );
});

describe('session-relay.set_level by its id', () => {
  beforeEach(() => updatePin.mockClear());
  afterEach(() => Object.assign(relay, { isHub: () => false, enabled: () => true }));

  it.each([
    ...(['verified agent', 'unverified token', 'program key', 'network', 'revoked agent'] as const),
    'person, login on' as const,
  ])('answers or refuses %s as its path does, for both levels', async (row) => {
    for (const level of ['chat', 'full']) {
      const own = await answered(ask(row, 'patch', '/api/session-relay/level'), { level });
      const invoked = await byId(row, 'session-relay.set_level', { level });
      if (row === 'network') {
        // The path is on the network's own refusal list; its id is refused by the owner's bar.
        expect([own.body.code, invoked.body.code]).toEqual(['not_from_network', 'operator_only']);
        expect(invoked.status).toBe(403);
      } else {
        expect([invoked.status, invoked.body.code]).toEqual([own.status, own.body.code]);
      }
      if (row === 'person, login on') {
        // Lowering an absent link is `conflict`; Full control waits for the owner.
        expect(own.status).toBe(level === 'chat' ? 409 : 428);
      } else expect(own.status).toBe(403);
    }
  });

  it.each([
    ['a hub', { isHub: () => true }],
    ['a computer with the experiment off', { enabled: () => false }],
  ])('is not there on %s, by either way in', async (_where, change) => {
    Object.assign(relay, change);
    const rest = await answered(
      install.as('person, login on', 'patch', '/api/session-relay/level'),
      { level: 'chat' }
    );
    const invoked = await byId('person, login on', 'session-relay.set_level', { level: 'chat' });
    expect([rest.status, rest.body.code]).toEqual([404, 'not_found']);
    expect([invoked.status, invoked.body.code]).toEqual([404, 'not_found']);
    expect(updatePin).not.toHaveBeenCalled();
  });
});

describe('session-relay.link_hub by its id', () => {
  const CODE = { linkCode: 'ABCD-EFGH-JKMN-PQRS@northwind.example.test' };

  it.each([
    ...(['verified agent', 'unverified token', 'program key', 'network', 'revoked agent'] as const),
    'person, login on' as const,
  ])('answers or refuses %s as its path does, and links nothing', async (row) => {
    const own = await answered(ask(row, 'post', '/api/session-relay/hub-link'), CODE);
    const invoked = await byId(row, 'session-relay.link_hub', CODE);
    const wanted = row === 'person, login on' ? 428 : 403;
    expect([own.status, invoked.status]).toEqual([wanted, wanted]);
    // The path is on the network's own refusal list; its id is refused by the owner's bar.
    if (row !== 'network') expect(invoked.body.code).toBe(own.body.code);
    expect(link).not.toHaveBeenCalled();
  });
});

describe('the command line’s saved key', () => {
  /** The key every request carries is the saved one, reaching what its owner set. */
  function savedKey(reach: 'own' | 'all') {
    let keyId: string | undefined;
    installProgramReach({
      setting: (id) => {
        keyId = id;
        return { reach, level: null, wordsTrusted: false };
      },
      seated: () => new Set(),
      savedKeyId: () => keyId,
    });
  }
  let approvals: ApprovalService;
  beforeEach(() => {
    [sent, writeSetting, updatePin].forEach((mock) => mock.mockClear());
    approvals = new ApprovalService(createTestDb());
    initCapabilityTierGate({ approvals });
  });
  afterEach(() => resetCapabilityTierGate());

  describe.each(DOORS)('%s', (door) => {
    it.each(['own', 'all'] as const)('with %s chats, sends no report', async (reach) => {
      savedKey(reach);
      const res = await keyAsks(door, 'feedback.create', { kind: 'bug', message: 'made up' });
      expect([res.status, res.body.code]).toEqual([403, 'person_only']);
      expect(res.body.detail).toBe(NO_KEY);
      expect(sent).not.toHaveBeenCalled();
    });

    it.each(['own', 'all'] as const)(
      'with %s chats, turns network access off at this computer unasked, and never on',
      async (reach) => {
        savedKey(reach);
        expect((await keyAsks(door, 'lan-access.set', { enabled: false })).status).toBe(200);
        expect(writeSetting.mock.calls).toEqual([[false]]);
        const open = await keyAsks(door, 'lan-access.set', { enabled: true });
        expect([open.status, open.body.code]).toEqual([403, 'person_only']);
        expect(writeSetting).toHaveBeenCalledTimes(1);
        expect(approvals.listPending()).toEqual([]);
      }
    );
  });

  it('by id, never opens Full control, and with its own chats only searches nothing', async () => {
    for (const reach of ['all', 'own'] as const) {
      savedKey(reach);
      const full = await byId('program key', 'session-relay.set_level', { level: 'full' });
      expect(full.status).toBe(403);
    }
    expect(updatePin).not.toHaveBeenCalled();
    const found = await byId('program key', 'search.list', { q: 'hello' });
    expect([found.status, found.body.code]).toEqual([403, 'person_only']);
  });
});
