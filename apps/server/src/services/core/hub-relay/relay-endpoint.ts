/**
 * The hub's computer relay endpoint (B1, DOR-2944): `/api/relay/computer`, the
 * WebSocket a linked computer dials when a viewer is open
 * (`session-relay/relay-dialer.ts`).
 *
 * It is not a browser socket and not a signed-in user. It authenticates only
 * by the relay secret in `Authorization: Bearer …`, matched against the hash
 * the hub keeps for each linked computer (`computer-store.ts`), and it grants
 * nothing beyond the relay connection itself: no session, cookie or principal,
 * and it reads and writes no sign-in tables.
 *
 * Every check the upgrade router runs for every socket still runs first:
 * admission, Cloud's front door (the edge proof and the assigned `Host`, in
 * `hub/hub-serving.ts`) and the origin policy. On top of those it refuses:
 *
 * - on a person's own computer, which serves no relay endpoint (404);
 * - anything a browser sent (an `Origin` or `Sec-Fetch-Site` header), since a
 *   computer's dial sends neither (403);
 * - every dial while the hub has no signing key yet (503), checked before the
 *   secret so that a right and a wrong secret get the same answer;
 * - a missing, malformed or unknown secret (401), the same answer for each;
 * - a computer's secret after the hub signed everyone out (409): its own
 *   answer, so the computer knows to re-key with its pinned key
 *   (`computer-rekey.ts`) rather than ask its owner to link it again.
 *
 * **What the computer is** comes from the record its secret matched, never
 * from anything it sends: a `computer` keeps the chat operations' frames, and
 * only an `agent-computer`, with the experiment on, takes the agent-computer
 * path ({@link recordedConnection}; spec `space-computer-contract` §4.2).
 *
 * **The origin in the transcript** is the address of the assignment the hub
 * serves now, never one it has been offered and not yet confirmed
 * (`offerHubAssignment`). So during an address change, a computer that pinned
 * the new address fails verification (closed, nothing served) until the
 * change is confirmed, and one that pinned the old address fails from then on
 * until it re-links. Both fail closed; neither is ever answered under an
 * origin it did not pin.
 *
 * @module services/core/hub-relay/relay-endpoint
 */
import { WebSocketServer } from 'ws';
import { SESSION_RELAY_MAX_FRAME_LENGTH } from '@dorkos/shared/session-relay';
import { RELAY_HUB_DIAL_PATH } from '@dorkos/shared/wire/link';
import type { IncomingHttpHeaders } from 'node:http';
import type { UpgradeDecision, UpgradeRoute } from '../streams/upgrade-router.js';
import { currentServerRole } from '../../../lib/server-role.js';
import { hubServingState } from '../hub/hub-serving.js';
import { findComputerBySecret, type LinkedComputer } from './computer-store.js';
import {
  HubComputerConnection,
  type HubComputerConnectionOptions,
  type HubRelaySigner,
  type HubRelaySocket,
} from './computer-connection.js';
import {
  forgetConnection,
  notePendingConnection,
  promoteConnection,
} from './hub-relay-registry.js';
import { SERVED_READ_FEATURES } from '@dorkos/shared/wire/reads';
import { AGENTS_SYNC_FEATURES, AGENTS_SYNC_LAUNCH_FEATURE } from '@dorkos/shared/wire/agents';
import { RUNNER_LEASE_FEATURE } from '@dorkos/shared/wire/status';
import { forwardingRuntimes } from './forwarding-runtime/index.js';
import type { HomeCallServer } from './agent-computer-hello.js';
import { serveAsk, serveReport } from './records-receiver/index.js';
import { serveTools } from './tools-receiver/index.js';

/**
 * The tools features the home serves (W12, `tools-receiver/`): the two calls, the run they
 * name, how each tool is listed, pictures in an answer, and the computer's marks and turn facts.
 */
const WIRE_TOOLS_FEATURES = [
  'tools.list',
  'tools.call',
  'tools.call.run',
  'tools.list.exposure',
  'tools.call.images',
  'tools.call.marks',
  'tools.call.facts',
] as const;

/** A relay secret as computers present it: 32 random bytes, base64url. */
const SECRET_PATTERN = /^Bearer ([A-Za-z0-9_-]{43})$/;

/** What the endpoint reads, injectable for tests. */
export interface HubRelayEndpointDeps {
  /** Whether this server is a hub. */
  isHub: () => boolean;
  /** The hub's origin while it serves, as computers pin it; `null` otherwise. */
  servingOrigin: () => string | null;
  /** The linked computer a secret belongs to. */
  findComputer: (secret: string) => LinkedComputer | null;
  /** The hub's signing function, or `null` while it has none. */
  sign: () => HubRelaySigner['sign'] | null;
  /** Take over an accepted socket. */
  accept: (socket: HubRelaySocket, computer: LinkedComputer, signer: HubRelaySigner) => void;
}

let hubSign: HubRelaySigner['sign'] | null = null;
let hubPublicKey: (() => string) | null = null;
let remoteComputersOn: () => boolean = () => false;

/**
 * Give the relay the `remoteComputers.enabled` experiment's reader (spec
 * `space-computer-contract` W1). Off until it is called, and read once per
 * connection, when the computer proves itself.
 *
 * @param read - Whether the experiment is on now.
 */
export function setRemoteComputersExperiment(read: () => boolean): void {
  remoteComputersOn = read;
}

/**
 * Give the relay the hub's long-lived Ed25519 signing function and, for
 * linking computers, its public half. **The one wiring point for the hub key**
 * (`signRelayTranscriptWithHubKey` and `hubSigningPublicKey`): until it is called,
 * every computer's dial is refused with 503, and so is every link request
 * until the public half is given too. Pass `null` to withdraw both.
 *
 * @param sign - Signs relay transcripts with the hub's key, and nothing else.
 * @param publicKey - The hub key's public half, raw 32 bytes base64url. May
 *   throw while the hub cannot sign; a link is then refused with 503.
 */
export function setHubRelaySigner(
  sign: HubRelaySigner['sign'] | null,
  publicKey: (() => string) | null = null
): void {
  hubSign = sign;
  hubPublicKey = sign ? publicKey : null;
}

/** The hub key as linking a computer needs it: both halves, or `null`. */
export interface HubLinkSigner {
  /** Sign a relay transcript with the hub's key. */
  sign: HubRelaySigner['sign'];
  /** The key's public half, raw 32 bytes base64url. */
  publicKey: string;
}

/**
 * The hub's key for answering a link request, or `null` while the hub has no
 * key wired in or cannot read its public half right now.
 */
export function hubLinkSigner(): HubLinkSigner | null {
  if (!hubSign || !hubPublicKey) return null;
  try {
    return { sign: hubSign, publicKey: hubPublicKey() };
  } catch {
    return null;
  }
}

/**
 * The serving hub's origin, from the assignment it serves now: the origin the
 * transcript is signed over (see the module doc on address changes).
 */
export function liveServingOrigin(): string | null {
  const state = hubServingState();
  return state.state === 'serving' ? new URL(state.assignment.address).origin : null;
}

/**
 * What a connection is, from the home's record of the computer whose secret
 * opened it (spec `space-computer-contract` §4.2, step W2): its role, never
 * anything the computer sends, and whether the experiment lets an agent
 * computer's path open at all.
 *
 * @param computer - The record the secret matched.
 * @param agentComputers - Whether `remoteComputers.enabled` is on; the live
 *   reader by default.
 * @internal Exported for testing.
 */
export function recordedConnection(
  computer: LinkedComputer,
  agentComputers: () => boolean = () => remoteComputersOn()
): Pick<HubComputerConnectionOptions, 'computer' | 'role' | 'agentComputers'> {
  return { computer, role: computer.role, agentComputers };
}

/**
 * What this home speaks with an agent computer (spec `space-computer-contract`
 * §5): its status, which the connection takes itself (with a run of refusals
 * it met, W6, and the runner leases it holds, W18), giving up a call, the reads it sends (W8), and its agents'
 * facts (W11), which it sends only for a placed agent, so nothing goes before
 * W18 writes a placement, with the runtime each computer says would run one
 * (`agents.sync.launch`, W11 PR2), kept as a label. It serves the records and
 * run facts a computer reports and the asks it raises (W14, `records-receiver/`), each once
 * as that computer's. Each later step adds its own here.
 *
 * @internal Exported for testing.
 */
export const HOME_CALLS: HomeCallServer = {
  features: [
    'computer.status',
    'computer.status.runs',
    'computer.status.refusals',
    RUNNER_LEASE_FEATURE,
    'call.cancel',
    ...SERVED_READ_FEATURES,
    ...AGENTS_SYNC_FEATURES,
    AGENTS_SYNC_LAUNCH_FEATURE,
    'records.put',
    'run.fact',
    'asks.raise',
    ...WIRE_TOOLS_FEATURES,
    'kit.call',
  ],
  serve: async (call, signal, caller) => {
    if (call.op === 'records.put' || call.op === 'run.fact') return serveReport(call, caller);
    if (call.op === 'asks.raise') return serveAsk(call, caller);
    if (call.op === 'tools.list' || call.op === 'tools.call') {
      return serveTools(call, signal, caller);
    }
    throw new Error('No such call is served yet');
  },
};

/**
 * Start a connection and register it, live: the hub's endpoint, and a Mac
 * home's on each of its pipes (`services/core/mac-home/`, step W6), take a
 * proved computer the same way.
 *
 * @param socket - The accepted WebSocket.
 * @param computer - The record its secret matched.
 * @param signer - The home's key and the origin the computer pinned.
 */
export function acceptLive(
  socket: HubRelaySocket,
  computer: LinkedComputer,
  signer: HubRelaySigner
): void {
  if (computer.role === 'agent-computer') forwardingRuntimes.know(computer);
  notePendingConnection(
    new HubComputerConnection({
      socket,
      signer,
      onOpen: promoteConnection,
      onClose: (connection) => {
        forgetConnection(connection);
        forwardingRuntimes.dropped(connection.computerId);
      },
      calls: HOME_CALLS,
      ...recordedConnection(computer),
    })
  );
}

const liveDeps: HubRelayEndpointDeps = {
  isHub: () => currentServerRole() === 'hub',
  servingOrigin: liveServingOrigin,
  findComputer: (secret) => findComputerBySecret(secret),
  sign: () => hubSign,
  accept: acceptLive,
};

/** A refusal at the handshake, saying no more than its status. */
function refuse(status: 401 | 403 | 404 | 409 | 503): UpgradeDecision {
  const message = {
    401: 'Unauthorized',
    403: 'Forbidden',
    404: 'Not Found',
    409: 'Rekey Required',
    503: 'Service Unavailable',
  }[status];
  return { ok: false, status, message, deliver: 'handshake' };
}

/** Whether a header a browser always sends on a WebSocket handshake is present. */
function fromBrowser(headers: IncomingHttpHeaders): boolean {
  return headers.origin !== undefined || headers['sec-fetch-site'] !== undefined;
}

/**
 * The WebSocket server a computer's dial is completed on: one sealed frame at
 * most, never `ws`'s 100 MB default, and no compression. One per route.
 */
export function computerRelaySocketServer(): WebSocketServer {
  return new WebSocketServer({
    noServer: true,
    maxPayload: SESSION_RELAY_MAX_FRAME_LENGTH + 4096,
    perMessageDeflate: false,
  });
}

/**
 * Decide one computer's dial, from its headers alone: the hub's endpoint, and
 * a Mac home's on each pipe (step W6), run these same checks in this order,
 * the relay secret before anything the computer sends is read.
 *
 * @param headers - The upgrade request's headers.
 * @param deps - What this home reads.
 */
export function authorizeComputerDial(
  headers: IncomingHttpHeaders,
  deps: HubRelayEndpointDeps
): UpgradeDecision {
  if (!deps.isHub()) return refuse(404);
  const origin = deps.servingOrigin();
  if (!origin) return refuse(503);
  if (fromBrowser(headers)) return refuse(403);
  // Before the secret: with no key, a right and a wrong secret read the same.
  const sign = deps.sign();
  if (!sign) return refuse(503);
  const secret = SECRET_PATTERN.exec(headers.authorization ?? '')?.[1];
  const computer = secret ? deps.findComputer(secret) : null;
  if (!computer) return refuse(401);
  if (computer.rekeyNeeded) return refuse(409);
  return {
    ok: true,
    open: (ws) => {
      // Read again: a sign-out may have ended this secret since the check.
      const still = deps.findComputer(secret ?? '');
      if (!still || still.rekeyNeeded) {
        (ws as unknown as HubRelaySocket).close();
        return;
      }
      deps.accept(ws as unknown as HubRelaySocket, still, { sign, origin });
    },
  };
}

/**
 * The upgrade route for `/api/relay/computer`.
 *
 * @param deps - Override for tests; defaults to the live store, role and key.
 */
export function hubRelayComputerRoute(deps: HubRelayEndpointDeps = liveDeps): UpgradeRoute {
  return {
    name: 'hub-relay-computer',
    pattern: new RegExp(`^${RELAY_HUB_DIAL_PATH.replaceAll('/', '\\/')}$`),
    // The relay secret is the bearer, checked in `authorize`; the sign-in gate
    // has nothing to say about a computer, which is never a signed-in user.
    credential: 'bearer-of-id',
    webSocketServer: computerRelaySocketServer(),
    authorize: ({ headers }) => authorizeComputerDial(headers, deps),
  };
}
