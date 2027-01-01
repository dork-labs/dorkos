/**
 * The forward bar (`api.forward`, DOR-3325): who may forward the person's words through a mini app,
 * and who may read the answers.
 *
 * **Sending** runs the room-write bar (`extensions-rooms-bar.ts`: no relay, no agent, a trusted
 * `Origin` required, the app window's `X-Client-Id`, a browser session) plus three more: the gate
 * must have verified a signed-in browser session (login on, and asking on this computer too when
 * the request is from it), the caller must be the install's owner, and the body must be JSON. Once
 * an owner exists, a request the gate left open proves only "this computer", not "this person",
 * and these words are trusted as the person's, so it refuses. With no owner account nobody can sign
 * in, so the person at this computer passes (`ownerlessPersonHere`, ADR 261215-195850).
 *
 * The owner check needs the room author, so the door runs it after the mini app
 * (`mini-app-caller-doors.ts`).
 *
 * @module routes/extensions-forward-bar
 */
import type { RequestFacts } from '../http/request-facts.js';
import { presentsAgentIdentity } from '../lib/http/agent-identity-header.js';
import { currentServerRole } from '../lib/server-role.js';
import { APPROVAL_TOKEN_HEADER } from '../services/core/capabilities/index.js';
import { ownerlessPersonHere } from '../services/todos/caller.js';
import { refuseRoomWrite, type RoomWriteRefusal } from './extensions-rooms-bar.js';

/** Why the forward bar refused, beyond the room-write bar's reasons. */
type ForwardRefusal = RoomWriteRefusal | 'login-off' | 'not-the-owner' | 'not-json';

/** What the person is told for each refusal. */
export const FORWARD_REFUSAL_MESSAGE: Readonly<Record<ForwardRefusal, string>> = {
  relayed: 'Nothing was sent. A mini app can only forward from your own window of DorkOS.',
  agent: 'Nothing was sent. Only the person can forward a comment, not an agent.',
  'no-origin': 'Nothing was sent. A mini app can only forward from your own window of DorkOS.',
  'other-site': 'Nothing was sent. This request came from a page that is not DorkOS.',
  'no-app-window': 'Nothing was sent. A mini app can only forward from your own window of DorkOS.',
  'not-a-browser-session': 'Nothing was sent. Open DorkOS in your browser first.',
  'login-off': 'Nothing was sent. Set a computer password first, to prove it’s you.',
  'not-the-owner': 'Nothing was sent. Only the person who owns DorkOS can forward to their agents.',
  'not-json': 'Nothing was sent. Send the comment as JSON.',
};

/**
 * Run the forward bar.
 *
 * @param facts - The request's facts.
 * @param contentType - The request's `Content-Type`.
 * @returns `undefined` when the signed-in owner, or with no owner account the person at this
 *   computer, is asking from their own window.
 */
export function refuseForward(
  facts: RequestFacts,
  contentType: string | undefined
): ForwardRefusal | undefined {
  const roomWrite = refuseRoomWrite(facts);
  if (roomWrite) return roomWrite;
  // The room-write bar passes a request the gate left open (login off, or a
  // computer that does not ask for a password) with no credential at all.
  // Here that is not enough once an owner exists: the gate only verifies a
  // session it asked for, so an open request proves "this computer", never
  // "this person". With no owner account nobody can sign in, so the person at
  // this computer is the person (`ownerlessPersonHere`).
  if (facts.user?.credential !== 'cookie' && !ownerlessPersonHere(facts)) return noSession();
  if (!/^application\/json\s*(?:;|$)/iu.test(contentType ?? '')) return 'not-json';
  return undefined;
}

/**
 * The bar for reading a forward's replies: the agent's answers to the person
 * are theirs, so nothing relayed, no agent, no other site, the app window's
 * `X-Client-Id`, and a gate-verified browser session. A browser sends no
 * `Origin` on a same-origin GET, so `Sec-Fetch-Site` stands in for it.
 *
 * @param facts - The request's facts.
 * @returns `undefined` when the signed-in owner, or with no owner account the person at this
 *   computer, is reading from their own window.
 */
export function refuseForwardRead(facts: RequestFacts): ForwardRefusal | undefined {
  if (facts.ingress === 'relay') return 'relayed';
  if (presentsAgentIdentity(facts)) return 'agent';
  if (facts.headers[APPROVAL_TOKEN_HEADER] !== undefined) return 'agent';
  const site = facts.headers['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin') return 'other-site';
  const clientId = facts.headers['x-client-id'];
  if (typeof clientId !== 'string' || clientId.length === 0) return 'no-app-window';
  if (facts.user?.credential !== 'cookie' && !ownerlessPersonHere(facts)) return noSession();
  return undefined;
}

/**
 * Which words a caller with no browser session gets. A DorkOS on the web has
 * no computer password, so there the missing session is the whole reason.
 */
function noSession(): ForwardRefusal {
  return currentServerRole() === 'hub' ? 'not-a-browser-session' : 'login-off';
}
