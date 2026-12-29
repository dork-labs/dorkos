/**
 * G7's moved hand routes at their doors (spec `member-checks` V11, V27). `g7-sites.ts` asks
 * copies of the routes' expressions; these rows ask the real routes, for every cell of the
 * matrix: the Direct chats routes, the search (its session scope and its refusal wording) and
 * the receipt status. Each request carries the cell's facts as the `/api` chain leaves them
 * (its identity steps stood in for, its session gate left out, so a cell the gate answers
 * first shows what the route answers if reached, as the literal records), and each answer is
 * held to `g7-answers.ts`: a refusal's problem code and words, or what the route let through.
 * The message search is the exception: a cell the session gate stops is held to the gate's own
 * refusal, which is its real answer.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { Db } from '@dorkos/db';
import { RelayCore, noopLogger } from '@dorkos/relay';
import type { ApiEnv } from '../../../../../http/api-chain.js';
import { capabilityGroup } from '../../../../../http/__tests__/capability-group.js';
import { honoRequestFacts } from '../../../../../http/request-facts.js';
import { installProgramReach } from '../../../../../lib/program-reach/program-reach.js';
import { createDirectChatRoutes } from '../../../../../routes/direct-chats.js';
import { PROBLEM_BY_CODE } from '../../../../../routes/room-error-response.js';
import { searchGroup } from '../../../../../routes/__tests__/search-group.js';
import { RELAY_BUS_DOMAINS } from '../../../../relay/bus-doors/relay-bus-capabilities.js';
import { relayBusDepsFrom } from '../../../../relay/bus-doors/relay-bus-deps.js';
import { RoomRepoConfigUnsafeError, type RoomErrorCode } from '../../../../rooms/index.js';
import type { SearchScope } from '../../../../search/index.js';
import { markIngress } from '../../../remote/ingress-mark.js';
import { OTHER_ACCOUNT, OWNER_ACCOUNT, PARITY_CELLS, requestFactsOf } from './caller-matrix.js';
import type { ParityCell } from './caller-matrix.js';
import { answerOf, type ReceiptKind, type Refusal } from './g7-answers.js';
import { decideSessionGate } from '../../../auth/session-gate.js';
import { closeParityWorld, enterPosture, openParityWorld, type ParityWorld } from './posture.js';

const RECEIPTS: Readonly<Record<ReceiptKind, readonly [string, string | null]>> = {
  owner: ['01ARZ3NDEKTSV4RRFFQ69G5FB1', OWNER_ACCOUNT],
  other: ['01ARZ3NDEKTSV4RRFFQ69G5FB2', OTHER_ACCOUNT],
  ownerless: ['01ARZ3NDEKTSV4RRFFQ69G5FB3', null],
};
/** Thrown by the search's index once the scope is read, so the refusal shows its wording. */
const UNSAFE = new RoomRepoConfigUnsafeError('/made-up/room/repo/.git/config', ['core.pager']);

let world: ParityWorld;
let relayDir: string;
let db: Db;
let core: RelayCore;
let scope: SearchScope['sessions'] | undefined;

beforeAll(() => {
  world = openParityWorld();
  // The key reaches all chats: one held to its own never gets past `/api` to these routes.
  installProgramReach({
    setting: () => ({ reach: 'all', level: null, wordsTrusted: false }),
    seated: () => new Set(),
    savedKeyId: () => undefined,
  });
  relayDir = mkdtempSync(join(tmpdir(), 'member-doors-relay-'));
  db = createTestDb();
  core = new RelayCore({ db, dataDir: join(relayDir, 'relay'), logger: noopLogger });
  // The store behind `getDeliveryReceipt`, reached as the route test reaches it to seed rows.
  const store = (
    core as unknown as {
      database: { receipts: { create(id: string, subject: string, owner: string | null): void } };
    }
  ).database.receipts;
  for (const [id, owner] of Object.values(RECEIPTS)) store.create(id, 'relay.agent.doors', owner);
});

afterAll(async () => {
  installProgramReach(null);
  await core.close();
  db.$client.close();
  rmSync(relayDir, { recursive: true, force: true });
  closeParityWorld(world);
});

/** The routes, behind a stand-in for the chain's identity steps and body parser. */
function doors(cell: ParityCell, method: string) {
  const app = new Hono<ApiEnv>();
  app.use(async (c, next) => {
    const facts = requestFactsOf(cell, method);
    c.set('user', facts.user);
    c.set('agentIdentity', facts.agentIdentity);
    if (method === 'POST') c.set('body', { agentPath: '/made-up/agents/scout' });
    // The route reads exactly the facts the parity rows ask with.
    expect(honoRequestFacts(c)).toEqual(facts);
    await next();
  });
  app.route(
    '/api/direct-chats',
    createDirectChatRoutes(() => undefined)
  );
  const answer = (asked: SearchScope) => {
    scope = asked.sessions;
    throw UNSAFE;
  };
  app.route('/', searchGroup(answer).routes); // on the mount (DOR-4978)
  // The receipt status is `relay.get_delivery_status` on the mount (DOR-4978).
  app.route(
    '/',
    capabilityGroup(RELAY_BUS_DOMAINS[0]!, relayBusDepsFrom({ relayCore: core })).routes
  );
  return app;
}

/** One request through the doors, as the listener would hand it on. */
async function call(cell: ParityCell, method: string, path: string) {
  const { headers, peerAddress, ingress } = requestFactsOf(cell, method);
  const incoming = { headers, socket: { remoteAddress: peerAddress } } as IncomingMessage;
  if (ingress !== 'direct') markIngress(incoming, ingress);
  const outgoing = { headersSent: false, writableEnded: false, destroyed: false };
  const res = await doors(cell, method).request(path, { method }, { incoming, outgoing });
  return { status: res.status, body: (await res.json()) as Record<string, string> };
}

/** A literal refusal as a room route renders it: the code's problem code, the same words. */
const rendered = ({ refuse, words }: Refusal) => ({
  code: PROBLEM_BY_CODE[refuse as RoomErrorCode].code,
  detail: words,
});
/** What a Direct chats route answers only past its check: no Direct chats here, or none found. */
const PAST_THE_CHECK = new Set(['temporarily_unavailable', 'not_found']);
/** A Direct chat door's answer: past the check, or the refusal. */
const gateAnswer = ({ body }: { body: Record<string, string> }) =>
  PAST_THE_CHECK.has(body.code!) ? 'allow' : { code: body.code, detail: body.detail };

describe.each(PARITY_CELLS)('the doors: $id', (cell) => {
  it('direct_chats.open and direct_chats.read answer as the literal', async () => {
    // Purpose: fails if either real Direct chats route lets a caller through, or refuses one,
    // other than the literal, in decision, problem code or words.
    enterPosture(world, cell);
    for (const [site, method, path] of [
      ['direct_chats.open', 'POST', '/api/direct-chats'],
      ['direct_chats.read', 'GET', '/api/direct-chats/by-session/session-made-up'],
    ] as const) {
      const want = answerOf(site, cell.id);
      expect(gateAnswer(await call(cell, method, path))).toEqual(
        want === 'allow' ? want : rendered(want as Refusal)
      );
    }
  });

  it('search.all_sessions and rooms.see_error_detail answer as the literal', async () => {
    // Purpose: fails if the real search covers other sessions than the literal says, refuses
    // other than it, or gives a refusal the owner's fuller wording for anyone else.
    enterPosture(world, cell);
    if (!cell.reachesApi) {
      // On the mount a caller the session gate stops has no "if reached": it is stopped.
      const gate = await decideSessionGate('GET', '/api/search', requestFactsOf(cell, 'GET'));
      return expect(gate.allowed).toBe(false);
    }
    scope = undefined;
    const { body } = await call(cell, 'GET', '/api/search?q=made-up');
    const want = answerOf('search.all_sessions', cell.id);
    if (typeof want === 'object') {
      expect(scope).toBeUndefined();
      return expect({ code: body.code, detail: body.detail }).toEqual(rendered(want as Refusal));
    }
    expect(scope).toBeDefined();
    const seen =
      typeof scope === 'object' ? 'agent-sessions' : scope ? 'every-session' : 'no-session';
    expect(seen).toBe(want);
    const wording = body.detail === UNSAFE.forOwner ? 'fuller' : 'plain';
    expect(wording).toBe(answerOf('rooms.see_error_detail', cell.id));
  });

  it('relay.see_all_receipts: the receipts the real status route shows', async () => {
    // Purpose: fails if the real receipt route shows a cell other receipts than the literal,
    // or answers other than its 401 where the literal refuses.
    enterPosture(world, cell);
    const answers = await Promise.all(
      Object.values(RECEIPTS).map(([id]) => call(cell, 'GET', `/api/relay/messages/${id}/status`))
    );
    const refused = answers.find(({ status }) => status === 401);
    const kinds = Object.keys(RECEIPTS) as ReceiptKind[];
    expect(
      refused
        ? { refuse: refused.body.code, words: refused.body.error }
        : { sees: kinds.filter((_, at) => answers[at]!.status === 200) }
    ).toEqual(answerOf('relay.see_all_receipts', cell.id));
  });
});
