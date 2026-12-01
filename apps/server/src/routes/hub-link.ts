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
 * @module routes/hub-link
 */
import bodyParser from 'body-parser';
import { Hono, type Context } from 'hono';
import {
  RELAY_LINK_MAX_BODY_BYTES,
  RELAY_LINK_PATH,
  normalizeRelayLinkCode,
} from '@dorkos/shared/session-relay-link';
import {
  AnyRelayLinkRequestSchema,
  RELAY_HUB_DIAL_PATH,
  RELAY_LINK_NOT_A_REQUEST,
  type AnyRelayLinkResponse,
} from '@dorkos/shared/wire/link';
import type { AuditActor } from '@dorkos/shared/audit-schemas';
import type { ApiEnv } from '../http/api-chain.js';
import type { BodyRule } from '@dorkos/http-kit';
import { problem, problemBody, readJsonBody } from '@dorkos/http-kit';
import { logger } from '../lib/logger.js';
import { currentServerRole } from '../lib/server-role.js';
import { recordAudit } from '../services/audit/audit-trail.js';
import { hubServingState } from '../services/core/hub/hub-serving.js';
import {
  LinkedComputerKeyMismatchError,
  LinkedComputerRefusedError,
  LinkedComputerRoleMismatchError,
  LinkedComputersUnreadableError,
  hubLinkCodes,
  hubLinkSigner,
  linkComputer,
  liveServingOrigin,
  readLinkedComputersChecked,
  type HubLinkSigner,
  type LinkCodeRedemption,
  type LinkComputerInput,
  type RedeemedLinkCode,
} from '../services/core/hub-relay/index.js';
import {
  ComputerLinkRefusedError,
  linkFromCode,
  spaceComputerStore,
  type SpaceComputerStore,
} from '../services/space-computers/index.js';
import { resolveDorkHome } from '../lib/dork-home.js';
import {
  relayLinkAnswerBytes,
  relayLinkCodeHash,
  verifyRelayLinkRequest,
  type RelayLinkAnswerFields,
} from '../services/core/session-relay/link-signature.js';
import { apiNotFound } from '../http/unclaimed.js';

/** What the route reads and writes, injectable for tests. */
export interface HubLinkRouteDeps {
  /** Whether this server is a hub. */
  isHub: () => boolean;
  /** The hub's origin while it serves; `null` otherwise. */
  servingOrigin: () => string | null;
  /** The hub's key, or `null` while it cannot sign. */
  signer: () => HubLinkSigner | null;
  /** The account the hub is assigned to, when it knows it. */
  owner: () => { ownerAccountId: string; issuer: string } | null;
  /** Redeem a code. */
  consume: (code: string) => LinkCodeRedemption;
  /** Store the computer, from the code it spent. */
  link: (input: LinkComputerInput, redeemed: RedeemedLinkCode) => Promise<unknown>;
  /** Whether the linked computers' file reads (missing counts): checked before a code is spent. */
  readable: () => boolean;
}

/** Thrown when an agent computer's link finds no computer records yet (the server is starting). */
class ComputerRecordsNotReadyError extends Error {
  constructor() {
    super('The computer records are not installed yet');
    this.name = 'ComputerRecordsNotReadyError';
  }
}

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
    if (redeemed.role !== 'agent-computer') return linkComputer(input, dorkHome);
    const store = storeOf();
    if (!store) throw new ComputerRecordsNotReadyError();
    return linkFromCode(store, redeemed, {
      computerId: input.computerId,
      computerKey: input.computerKey,
      computerName: input.computerName ?? input.computerId,
      rows: () => readLinkedComputersChecked(dorkHome),
      writeRow: async (hostId) => {
        await linkComputer({ ...input, hostId }, dorkHome);
      },
    });
  };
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

/** The one answer for a wrong, expired or used code and a bad signature. */
const REFUSED = 'That link code didn’t work. Make a new one.';

/**
 * A body that is not a link request. A hub from before v2 answers a v2 request
 * with exactly this, so a newer computer knows to send v1 (`wire/link.ts`).
 */
const NOT_A_LINK_REQUEST = RELAY_LINK_NOT_A_REQUEST;

/** A relink that would change what the computer is, or under another key. */
const ALREADY_LINKED = 'That computer is already linked. Remove it first.';

/** The hub has no address or key to answer a link with yet. */
const NOT_READY = 'This hub can’t link computers yet.';

/** The linked computers' file does not parse, found before the code was spent. */
const UNREADABLE = 'This hub can’t read its linked computers right now. Your code still works.';

/** The same, found only after the code was spent. */
const UNREADABLE_SPENT =
  'This hub can’t read its linked computers. That code is used; make a new one.';

/**
 * The body parser for the link path alone: a small cap, since a link request
 * is a few hundred bytes and the path is open to anyone before the code.
 */
export const hubLinkBodyRule: BodyRule = {
  matches: (method, path) => method === 'POST' && path.toLowerCase() === RELAY_LINK_PATH,
  parse: bodyParser.json({ limit: RELAY_LINK_MAX_BODY_BYTES }),
  answerFailure: (error) => {
    const tooLarge = (error as { type?: unknown }).type === 'entity.too.large';
    return tooLarge
      ? {
          status: 413,
          body: problemBody('request_too_large', { detail: 'That link request is too large.' }),
        }
      : { status: 400, body: problemBody('malformed_request', { detail: NOT_A_LINK_REQUEST }) };
  },
};

/** Whether a header a browser sends on every such request is present. */
function fromBrowser(c: Context<ApiEnv>): boolean {
  return c.req.header('origin') !== undefined || c.req.header('sec-fetch-site') !== undefined;
}

/** Record a link, or a link refused after its code matched. */
function auditLink(
  mintedBy: AuditActor | undefined,
  computer: { computerId: string; computerName: string },
  outcome: 'ok' | 'refused' | 'failed',
  error?: string
): void {
  recordAudit({
    action: 'hub.relay.computer.link',
    operation: 'create',
    outcome,
    ...(error ? { error } : {}),
    target: { type: 'computer', id: computer.computerId, name: computer.computerName },
    summary: outcome === 'ok' ? 'Linked a computer' : 'A computer could not be linked',
    ...(mintedBy
      ? {
          actor: mintedBy,
          visibility: 'participants' as const,
          participants: [mintedBy.accountId],
        }
      : {}),
    source: { surface: 'relay' },
  });
}

/**
 * The `/api/hub/link` route.
 *
 * @param deps - Override for tests; defaults to the live hub.
 */
export function createHubLinkRoutes(deps: HubLinkRouteDeps = liveDeps): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();

  router.post('/', async (c) => {
    if (!deps.isHub()) return apiNotFound(c);
    if (fromBrowser(c)) {
      return problem(c, 'forbidden', { detail: 'Link from the DorkOS app on your computer.' });
    }
    const parsed = AnyRelayLinkRequestSchema.safeParse(readJsonBody(c));
    if (!parsed.success) {
      return problem(c, 'invalid_request', { detail: NOT_A_LINK_REQUEST });
    }
    const request = parsed.data;
    // Before the code: a link that cannot be answered must not spend one.
    const origin = deps.servingOrigin();
    const signer = origin ? deps.signer() : null;
    if (!origin || !signer) return problem(c, 'temporarily_unavailable', { detail: NOT_READY });
    // A file that does not parse would be written over: refuse while the code still works.
    if (!deps.readable()) {
      logger.warn('[HubRelay] Refused a link while the linked computers could not be read');
      return problem(c, 'temporarily_unavailable', { detail: UNREADABLE });
    }
    const code = normalizeRelayLinkCode(request.code);
    const redeemed = deps.consume(request.code);
    if (!redeemed.ok) {
      if (redeemed.reason === 'throttled') {
        return problem(c, 'rate_limited', { detail: 'Too many tries. Wait a few minutes.' });
      }
      logger.warn('[HubRelay] Refused a link request with a wrong or used code');
      return problem(c, 'link_code_refused', { detail: REFUSED });
    }
    const codeHash = relayLinkCodeHash(code ?? '');
    if (!verifyRelayLinkRequest(request, origin, codeHash)) {
      auditLink(redeemed.mintedBy, request, 'refused', 'bad_signature');
      return problem(c, 'link_code_refused', { detail: REFUSED });
    }
    if (request.v === 1 && redeemed.role !== 'computer') {
      // The code is spent: the computer that asked for v1 cannot pin its role.
      auditLink(redeemed.mintedBy, request, 'refused', 'computer_needs_update');
      return problem(c, 'needs_update', {
        status: 426,
        detail: 'That computer needs a newer DorkOS to link.',
      });
    }
    const owner = deps.owner();
    const answer: RelayLinkAnswerFields =
      request.v === 1
        ? { v: 1, hubKey: signer.publicKey, ...(owner ?? {}) }
        : {
            v: 2,
            hubKey: signer.publicKey,
            ...(owner ?? {}),
            role: redeemed.role,
            // A hub links over https only; never from the request. W6 binds the pipe to the code.
            linkedVia: 'https',
            dialPath: RELAY_HUB_DIAL_PATH,
          };
    // Signed before the computer is stored, so a hub that stopped serving in
    // between stores nothing it cannot vouch for.
    let signature: string;
    try {
      signature = Buffer.from(
        signer.sign(relayLinkAnswerBytes(request, origin, codeHash, answer))
      ).toString('base64url');
    } catch (error) {
      logger.warn('[HubRelay] The hub could not sign a link answer', {
        error: (error as Error).name,
      });
      auditLink(redeemed.mintedBy, request, 'failed', 'hub_cannot_sign');
      return problem(c, 'temporarily_unavailable', { detail: NOT_READY });
    }
    try {
      await deps.link(
        {
          computerId: request.computerId,
          secretHash: request.secretHash,
          computerKey: request.computerKey,
          computerName: request.computerName,
          role: redeemed.role,
          linkedVia: 'https',
        },
        redeemed
      );
    } catch (error) {
      logger.warn('[HubRelay] A computer could not be linked', { error: (error as Error).name });
      if (error instanceof LinkedComputerKeyMismatchError) {
        // The code is spent; the computer already linked keeps its link.
        auditLink(redeemed.mintedBy, request, 'refused', 'already_linked');
        return problem(c, 'already_linked', { detail: ALREADY_LINKED });
      }
      if (error instanceof LinkedComputerRoleMismatchError) {
        // A role changes only by unlinking and linking again, never by a code.
        auditLink(redeemed.mintedBy, request, 'refused', 'role_changed');
        return problem(c, 'already_linked', { detail: ALREADY_LINKED });
      }
      if (error instanceof ComputerLinkRefusedError && error.reason !== 'unreadable') {
        // Another key, a Mac's id, or another kind: the computer keeps what it had.
        auditLink(redeemed.mintedBy, request, 'refused', error.reason);
        return problem(c, 'already_linked', { detail: ALREADY_LINKED });
      }
      if (
        error instanceof LinkedComputersUnreadableError ||
        error instanceof ComputerLinkRefusedError
      ) {
        // The file stopped parsing after the check above: nothing was written, the code is spent.
        auditLink(redeemed.mintedBy, request, 'refused', 'unreadable');
        return problem(c, 'temporarily_unavailable', { detail: UNREADABLE_SPENT });
      }
      if (error instanceof ComputerRecordsNotReadyError) {
        auditLink(redeemed.mintedBy, request, 'failed', 'records_not_ready');
        return problem(c, 'temporarily_unavailable', { detail: NOT_READY });
      }
      if (error instanceof LinkedComputerRefusedError) {
        auditLink(redeemed.mintedBy, request, 'refused', 'store_refused');
        return problem(c, 'computer_limit_reached', {
          detail: 'This hub can’t link another computer.',
        });
      }
      auditLink(redeemed.mintedBy, request, 'failed', 'store_failed');
      return problem(c, 'internal_error', {
        detail: 'The computer couldn’t be linked. Try again.',
      });
    }
    auditLink(redeemed.mintedBy, request, 'ok');
    c.header('Cache-Control', 'no-store');
    return c.json({ ...answer, signature } satisfies AnyRelayLinkResponse);
  });

  return router;
}
