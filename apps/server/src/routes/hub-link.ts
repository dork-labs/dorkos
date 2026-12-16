/**
 * `POST /api/hub/link`: a computer redeeming the link code its owner copied
 * from this hub (spec `everything-is-a-space` step B3, DOR-2946). Protocol in
 * `@dorkos/shared/session-relay-link`.
 *
 * **It is not a signed-in caller.** The computer never signs in to the hub;
 * the code is its credential, minted only from the owner's own browser
 * sign-in (`hub-computer-links.ts`). So this one exact path is exempt from the
 * session gate, and only on a hub (`services/core/auth/session-gate.ts`).
 * Every other check the chain runs still runs first: admission and Cloud's
 * front door (`hub/hub-serving.ts`). On top of those it refuses:
 *
 * - on a person's own computer, which links nothing (404);
 * - anything a browser sent (an `Origin` or `Sec-Fetch-Site` header), since a
 *   computer's request sends neither (403);
 * - a body over {@link RELAY_LINK_MAX_BODY_BYTES} (413), or one that is not a
 *   link request (400);
 * - every request while the hub is not serving or has no signing key (503),
 *   or while its linked computers' file is there and does not parse (503,
 *   written over by nothing), each checked before the code, so no code is
 *   spent on a link that cannot finish;
 * - past too many wrong codes lately, from anywhere (429, `link-codes.ts`);
 * - a computer id already linked under another key (409): a fresh code never
 *   takes over a computer the hub serves, and its live link stays up. The same
 *   key relinks, rotating the secret;
 * - a wrong, expired or used code, and a signature that does not verify with
 *   the key the request carries: the same 401 and sentence for each. A code
 *   is spent the moment it matches, so a bad signature costs the code too;
 * - a v1 request redeeming a code minted for an agent computer (426, the code
 *   spent): a computer that asks for a v1 answer cannot pin its role;
 * - a relink as another role than the computer's record holds, or, for an
 *   agent computer, as another kind than its computer record holds (409).
 *
 * The answer itself is shared with a Mac home's link route
 * (`routes/link-answer.ts`, step W6); this file is the hub's
 * Hono route around it.
 *
 * Accepted, it stores the computer (its id, key, name and the hash of its
 * relay secret, never the secret; and its role, taken from the code, never
 * from the request). An agent computer also gets its computer record, written
 * before its row and named by it (`services/space-computers/`, spec
 * `space-computer-contract` §8); a Mac linked for its chats gets none. Then it
 * answers with the hub's key, and the owner's account
 * when the hub is assigned to one, signed with the hub key over the request it
 * answers. A v2 request gets a v2 answer, which also signs the role, the pipe
 * and the path to dial (`@dorkos/shared/wire/link`); a v1 request, v1's.
 *
 * Beside it, mounted together by {@link createHubLinkingRoutes} and under the
 * same body cap, a computer the hub's sign-out marked re-keys with its pinned
 * key (`routes/hub-rekey.ts`).
 *
 * @module routes/hub-link
 */
import bodyParser from 'body-parser';
import { Hono, type Context } from 'hono';
import { RELAY_LINK_MAX_BODY_BYTES, RELAY_LINK_PATH } from '@dorkos/shared/session-relay-link';
import { RELAY_REKEY_CHALLENGE_PATH, RELAY_REKEY_PATH } from '@dorkos/shared/wire/rekey';
import { RELAY_LINK_NOT_A_REQUEST } from '@dorkos/shared/wire/link';
import type { ApiEnv } from '../http/api-chain.js';
import type { BodyRule } from '@dorkos/http-kit';
import { problemBody, readJsonBody, sendProblem } from '@dorkos/http-kit';
import { currentServerRole } from '../lib/server-role.js';
import { hubServingState } from '../services/core/hub/hub-serving.js';
import {
  hubLinkCodes,
  hubLinkSigner,
  linkComputer,
  liveServingOrigin,
  readLinkedComputersChecked,
} from '../services/core/hub-relay/index.js';
import {
  ComputerRecordsNotReadyError,
  answerLinkRequest,
  type LinkAnswerDeps,
} from './link-answer.js';
import {
  ComputerLinkRefusedError,
  linkFromCode,
  spaceComputerStore,
  type SpaceComputerStore,
} from '../services/space-computers/index.js';
import { resolveDorkHome } from '../lib/dork-home.js';
import { createHubRekeyRoutes } from './hub-rekey.js';
import { apiNotFound } from '../http/unclaimed.js';

/** What the route reads and writes, injectable for tests. */
export type HubLinkRouteDeps = LinkAnswerDeps;

/**
 * Store a linked computer: a Mac for its chats as its row alone; an agent
 * computer as its record first, then its row naming it (`linkFromCode`).
 *
 * @param where - The data folder and the records; the live ones by default.
 */
export function linkWithRecord(
  where: { dorkHome?: string; store?: () => SpaceComputerStore | undefined } = {}
): HubLinkRouteDeps['link'] {
  const storeOf = where.store ?? spaceComputerStore;
  return async (input, redeemed) => {
    const dorkHome = where.dorkHome ?? resolveDorkHome();
    if (redeemed.role !== 'agent-computer') {
      return linkComputer(input, dorkHome, redeemed.stillGood);
    }
    const store = storeOf();
    if (!store) throw new ComputerRecordsNotReadyError();
    return linkFromCode(store, redeemed, {
      computerId: input.computerId,
      computerKey: input.computerKey,
      computerName: input.computerName ?? input.computerId,
      rows: () => readLinkedComputersChecked(dorkHome),
      writeRow: async (hostId) => {
        await linkComputer({ ...input, hostId }, dorkHome, redeemed.stillGood);
      },
    });
  };
}

/**
 * A computer record's refusal of a link, and its reason; `null` for any other
 * error. Handed to the shared answer, which imports no other domain.
 *
 * @param error - What the link threw.
 */
export function recordRefusal(error: unknown): { reason: string } | null {
  return error instanceof ComputerLinkRefusedError ? { reason: error.reason } : null;
}

const liveDeps: HubLinkRouteDeps = {
  isHub: () => currentServerRole() === 'hub',
  servingOrigin: liveServingOrigin,
  signer: hubLinkSigner,
  owner: () => {
    const state = hubServingState();
    if (state.state !== 'serving') return null;
    const { ownerAccountId, issuer } = state.assignment;
    return { ownerAccountId, issuer };
  },
  consume: (code) => hubLinkCodes.consume(code),
  link: linkWithRecord(),
  readable: () => readLinkedComputersChecked().ok,
};

/** The paths the link body rule caps: the link, and the two re-key steps. */
const CAPPED_PATHS = new Set([RELAY_LINK_PATH, RELAY_REKEY_CHALLENGE_PATH, RELAY_REKEY_PATH]);

/**
 * The body parser for the link path alone: a small cap, since a link request
 * is a few hundred bytes and the path is open to anyone before the code.
 */
export const hubLinkBodyRule: BodyRule = {
  matches: (method, path) => method === 'POST' && CAPPED_PATHS.has(path.toLowerCase()),
  parse: bodyParser.json({ limit: RELAY_LINK_MAX_BODY_BYTES }),
  answerFailure: (error) => {
    const tooLarge = (error as { type?: unknown }).type === 'entity.too.large';
    return tooLarge
      ? {
          status: 413,
          body: problemBody('request_too_large', { detail: 'That link request is too large.' }),
        }
      : {
          status: 400,
          body: problemBody('malformed_request', { detail: RELAY_LINK_NOT_A_REQUEST }),
        };
  },
};

/** Whether a header a browser sends on every such request is present. */
function fromBrowser(c: Context<ApiEnv>): boolean {
  return c.req.header('origin') !== undefined || c.req.header('sec-fetch-site') !== undefined;
}

/**
 * The `/api/hub/link` route.
 *
 * @param deps - Override for tests; defaults to the live hub.
 * @internal Exported for testing.
 */
export function createHubLinkRoutes(deps: HubLinkRouteDeps = liveDeps): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();

  router.post('/', async (c) => {
    const answer = await answerLinkRequest(
      { body: readJsonBody(c), fromBrowser: fromBrowser(c) },
      deps,
      recordRefusal
    );
    if (answer.kind === 'not-found') return apiNotFound(c);
    if (answer.kind === 'problem') return sendProblem(c, answer.problem);
    c.header('Cache-Control', 'no-store');
    return c.json(answer.body);
  });

  return router;
}

/**
 * What a computer reaches on a hub without signing in, mounted at `/api/hub`:
 * linking with a code (`/link`) and re-keying after a sign-out
 * (`/relay-challenges`, `/relay-secrets`).
 */
export function createHubLinkingRoutes(): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  router.route('/link', createHubLinkRoutes());
  router.route('/', createHubRekeyRoutes());
  return router;
}
