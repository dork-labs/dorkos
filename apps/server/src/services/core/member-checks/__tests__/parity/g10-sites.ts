/**
 * G10's thirteen sites, asked through their real routers (spec `member-checks` V14, V18, V19).
 * Each router is mounted at its `http/hono-api.ts` path, behind one stand-in step that leaves the
 * cell's caller as the `/api` chain leaves it ("if reached" for a cell the gate answers first)
 * and the chain's own person-session step. A session cell carries a real sign-in made on its own
 * route and read back by the real session gate, so a route that asks the gate again sees the same
 * person. The viewer stream and its controls are on, as they must be for the checks to run. The
 * browser and its viewers are stand-ins that answer at once, and each site's request is chosen so
 * that what follows its check answers with a status no refusal uses: that status is `allow`.
 *
 * @module services/core/member-checks/__tests__/parity/g10-sites
 */
import { randomBytes } from 'node:crypto';
import { Hono } from 'hono';
import { nodeTransportFacts } from '@dorkos/http-kit';
import { PERSON_PROOF_HEADER } from '@dorkos/shared/person-session';
import { createTestDb } from '@dorkos/test-utils/db';
import type { ApiEnv } from '../../../../../http/api-chain.js';
import type { RequestFacts } from '../../../../../http/request-facts.js';
import { personSessionRefusal } from '../../../../../http/person-session-refusal.js';
import { classifyRequest } from '../../../../../lib/request-classifier.js';
import { currentServerRole } from '../../../../../lib/server-role.js';
import { createBrowserViewerRoutes } from '../../../../../routes/browser-viewers.js';
import { createLocalBrowserRoutes } from '../../../../../routes/local-browser.js';
import { capabilityGroup } from '../../../../../http/__tests__/capability-group.js';
import { localBrowserDoorDomain } from '../../../runtime-doors/local-browser/local-browser-doors.js';
import { createYourBrowserRoutes } from '../../../../../routes/your-browser.js';
import type { BrowserViewerRegistry } from '../../../../session/browser-viewers/viewer-registry.js';
import { LocalBrowserError } from '../../../../session/local-browser/errors.js';
import { createLocalBrowserProfileStore } from '../../../../session/local-browser/profile-store.js';
import type { LocalBrowserService } from '../../../../session/local-browser/service.js';
import { getAuth } from '../../../auth/index.js';
import { personProofFor } from '../../../auth/person-proof.js';
import { withRegistrationCaller } from '../../../auth/registration-policy.js';
import { decideSessionGate } from '../../../auth/session-gate.js';
import { takeHeldStepUp } from '../../../auth/step-up/step-up-holds.js';
import { markIngress } from '../../../remote/ingress-mark.js';
import { isAgentComputer } from '../../../server-role/role-checks.js';
import { OTHER_ACCOUNT, OWNER_ACCOUNT, PARITY_CELLS, requestFactsOf } from './caller-matrix.js';
import type { ParityCell } from './caller-matrix.js';
import type { G10Answer, G10SiteName } from './g10-answers.js';
import { enterPosture, type ParityWorld } from './posture.js';

const SECRET = 'made-up-viewer-secret'.padEnd(43, '-');
const STOP = 'chat-stop'; // the viewer state's address read stops here, past :181
const VIEWER = { 'x-viewer-id': SECRET, 'x-viewer-nonce': SECRET };
const LB = '/api/local-browser';
const MISSING = '0'.repeat(36); // no profile has this id

interface SiteRequest {
  readonly method: string;
  readonly url: string;
  readonly allow: number;
  readonly body?: unknown;
  readonly headers?: Record<string, string>;
}
const ask = (method: string, url: string, allow: number, more = {}): SiteRequest => ({
  method,
  url,
  allow,
  ...more,
});
const VIEWERS = `/api/browser-viewers/${SECRET}`;
const CANCEL = { nonce: SECRET, controllerId: SECRET, controlEpoch: 0, ticketId: SECRET };
const SHARE = { body: { agentId: 'atlas' } };
const BIND = (id: string) => `${LB}/profiles/${id}/agents?sessionId=chat-atlas`;

/** Each site's request, and the status that means it got past the check (`allow`). */
const REQUESTS = (profileId: string): Readonly<Record<G10SiteName, SiteRequest>> => ({
  // The handler runs and refuses the empty body: 400.
  'viewers.gate': ask('DELETE', VIEWERS, 400, { body: {} }),
  // The viewer is closed: 204.
  'viewers.principal': ask('DELETE', VIEWERS, 204, { body: { nonce: SECRET } }),
  // A file pick is cancelled, the session asked again before and after: 200.
  'viewers.still_person': ask('POST', `${VIEWERS}/files`, 200, {
    body: { ...CANCEL, action: 'cancel' },
  }),
  'profile_removal.person': ask('POST', `${LB}/profiles/default/forget-sign-ins`, 200),
  // No such profile, after the check: 404.
  'profiles.share': ask('POST', BIND(MISSING), 404, SHARE),
  'profiles.unshare': ask('DELETE', `${LB}/profiles/${MISSING}/agents/atlas`, 404),
  // The hold the commit runs on, asked by the owner at the desk: 428. The commit's allow is 200.
  'profiles.share_commit': ask('POST', BIND(profileId), 428, SHARE),
  'local_browser.owner_read': ask('GET', `${LB}/capabilities`, 200),
  // The one write behind the owner check alone (a stop must be easy to press).
  'local_browser.owner_write': ask('POST', `${LB}/pause`, 200),
  'local_browser.person_only': ask('POST', `${LB}/resume`, 200),
  // The address read refuses this chat as a paused browser: 409, before :200 runs.
  'local_browser.viewer': ask('GET', `${LB}/state?sessionId=${STOP}`, 409, { headers: VIEWER }),
  'local_browser.viewer_fresh': ask('GET', `${LB}/state`, 200, { headers: VIEWER }),
  'your_browser.scan': ask('POST', '/api/your-browser/profile-scans', 200),
});

/** The incoming request the stand-in step reads its caller from. */
type StandIn = Record<string, unknown> & { caller: Partial<RequestFacts> & { body?: unknown } };

const done = async () => ({});
/** The browser, answering at once. */
const service = {
  capabilities: () => ({}),
  personState: done,
  personSession: () => ({ handover: { pause: done, resume: done } }),
  profileRemoval: { forget: done, delete: done },
} as unknown as LocalBrowserService;
/** The viewers, answering at once; the address read refuses {@link STOP}. */
const viewers = {
  unsubscribe: async () => undefined,
  control: () => ({ cancel: async () => undefined }),
  metadata: () => ({}),
  disableInput: () => undefined,
  assertLive: () => undefined,
  address: async (...[, , , chat, read]: [unknown, unknown, unknown, string, () => unknown]) => {
    if (chat === STOP) throw new LocalBrowserError('paused', 'Paused.');
    return read();
  },
} as unknown as BrowserViewerRegistry;

/** The routers as `http/hono-api.ts` mounts them, behind the stand-in and the person-session step. */
export function g10Routes() {
  const profiles = createLocalBrowserProfileStore(createTestDb(), () => randomBytes(32));
  const atlas = { name: 'Atlas', projectPath: '/made-up/agents/atlas' };
  const agent = (id: string) => (id === 'atlas' ? atlas : undefined);
  const app = new Hono<ApiEnv>();
  app.use(async (c, next) => {
    const { user, agentIdentity, body } = (c.env.incoming as unknown as StandIn).caller;
    if (user) c.set('user', user);
    if (agentIdentity) c.set('agentIdentity', agentIdentity);
    if (body !== undefined) c.set('body', body);
    await next();
  });
  app.use(personSessionRefusal());
  app.route(
    '/api/your-browser',
    createYourBrowserRoutes(done as never, () => true)
  );
  const local = { agent, mayShare: async () => true };
  // The modes, sharing and stopping a share are on the capability mount (DOR-4978), mounted first as the
  // app mounts it, behind the same `local-browser` bar.
  const doors = capabilityGroup(localBrowserDoorDomain, {
    localBrowserDoorDeps: {
      modes: () => service.capabilities(),
      profiles,
      sharing: local,
      controls: service,
      removal: { forget: async () => undefined, delete: async () => undefined },
      refusalOf: (error) => (error instanceof LocalBrowserError ? error : undefined),
      audit: () => undefined,
    },
  });
  app.route(doors.path, doors.routes);
  app.route(LB, createLocalBrowserRoutes(service, viewers));
  app.route(
    '/api/browser-viewers',
    createBrowserViewerRoutes(
      viewers,
      () => true,
      () => true
    )
  );
  return { app, requests: REQUESTS(profiles.create('Made-up profile').id) };
}

/** The app and its requests. */
export type G10Routes = ReturnType<typeof g10Routes>;

/** Sign a session cell's account in on the cell's own route: its cookie and the app's proof. */
async function signIn(cell: ParityCell) {
  if (cell.credential.kind !== 'session' || isAgentComputer()) return undefined; // no person there
  const userId = cell.credential.account === 'other' ? OTHER_ACCOUNT : OWNER_ACCOUNT;
  const requestClass = classifyRequest(requestFactsOf(cell, 'GET'), currentServerRole());
  const { headers, response } = await withRegistrationCaller(requestClass, () =>
    getAuth()!.api.signInCheckedAccount({ body: { userId }, returnHeaders: true })
  );
  const cookie = headers.getSetCookie().map((value) => value.split(';')[0]);
  return { cookie: cookie.join('; '), proof: (await personProofFor(response.sessionId))! };
}

/** A cell's request as it reaches the routers: its headers, transport and caller. */
async function callerOf(cell: ParityCell, request: SiteRequest) {
  const { method, url, body } = request;
  const base = requestFactsOf(cell, method);
  const signedIn = await signIn(cell);
  const app = cell.credential.kind === 'session' || cell.credential.kind === 'none';
  const headers = {
    ...(base.headers as Record<string, string>), // the matrix's headers are all strings
    ...(signedIn && { cookie: signedIn.cookie, [PERSON_PROOF_HEADER]: signedIn.proof }),
    ...(app && { 'x-client-id': 'parity-window' }),
    ...(body !== undefined && { 'content-type': 'application/json' }),
    ...request.headers,
  };
  const socket = { remoteAddress: base.peerAddress };
  const incoming = { headers, rawHeaders: Object.entries(headers).flat(), socket, complete: true };
  const transport = { ...nodeTransportFacts(incoming as never, method), ingress: base.ingress };
  const path = url.split('?')[0]!;
  const read = signedIn && (await decideSessionGate(method, path, transport));
  const user = read ? (read.allowed ? read.user : undefined) : base.user;
  if (signedIn && !user) throw new Error(`The session gate did not read ${cell.id}'s sign-in.`);
  const facts: RequestFacts = { ...transport, user, agentIdentity: base.agentIdentity };
  return { headers, facts, incoming: { ...incoming, body, caller: { ...facts, body } } };
}

/** Send one request as a cell, and read its answer against the request's `allow` status. */
async function send(routes: G10Routes, cell: ParityCell, request: SiteRequest) {
  const { headers, facts, incoming } = await callerOf(cell, request);
  if (facts.ingress !== 'direct') markIngress(incoming as never, facts.ingress);
  const init = { method: request.method, headers };
  const env = { incoming, outgoing: { headersSent: false } };
  const response = await routes.app.request(request.url, init, env);
  return { response, answer: await answerOf(response.status, request.allow, response) };
}

async function answerOf(
  status: number,
  allow: number,
  from: { json(): Promise<unknown> }
): Promise<G10Answer> {
  if (status === allow) return 'allow';
  const { code, detail } = (await from.json()) as { code: string; detail: string };
  return { status, code, words: detail };
}

const OWNER_AT_THE_DESK = PARITY_CELLS[0];

/**
 * Ask one site for a cell, in the posture the cell names. The share's commit is held by the owner
 * at the desk, then run with the cell's request as the confirming one, which is what the commit
 * re-checks (if reached: the confirm route lets only the holding session confirm).
 */
export async function askG10(
  site: G10SiteName,
  cell: ParityCell,
  world: ParityWorld,
  routes: G10Routes
): Promise<G10Answer> {
  const request = routes.requests[site];
  if (site !== 'profiles.share_commit') {
    enterPosture(world, cell);
    return (await send(routes, cell, request)).answer;
  }
  enterPosture(world, OWNER_AT_THE_DESK);
  const held = await send(routes, OWNER_AT_THE_DESK, request);
  if (held.answer !== 'allow') return held.answer;
  const { heldActionId } = (await held.response.json()) as { heldActionId: string };
  enterPosture(world, cell);
  const { facts } = await callerOf(cell, request);
  const hold = takeHeldStepUp(heldActionId)!;
  // The confirm route asks the hold's own bar first, and says these words when it refuses.
  if (hold.admit?.(facts)) {
    const refused = hold.refusedConfirm!;
    return answerOf(refused.status, 200, { json: async () => refused });
  }
  const { status, body } = await hold.commit(facts);
  return answerOf(status, 200, { json: async () => body });
}
