/**
 * The home's sender of `kit.call` (spec `space-computer-contract` §5.4, step
 * W13): once the home's gate allowed a kit tool, it runs on the agent's
 * computer, and this waits for its answer across drops.
 *
 * A `kit.call` has no timeout of its own. It ends with the computer's answer,
 * or when the caller's signal gives it up (which sends `cancel`). When the
 * connection drops, the sender waits for the computer's next live connection
 * and decides by {@link kitCallOnReconnect}: to the same boot it sends the
 * call again with the same `callId`, which joins the run or gets its stored
 * outcome; to a boot that has started since, it answers `call_interrupted`
 * and never sends it again. A computer the home drops for good (unlinked,
 * linked again, everyone signed out) ends every call waiting on it the same
 * way, so none waits forever.
 *
 * @module services/core/hub-relay/kit-sender/kit-sender
 */
import type { KitCallAnswer, KitCallRequest } from '@dorkos/shared/wire/kit';
import {
  computerConnection,
  hubRelayRegistry,
  onConnectionPromoted,
} from '../hub-relay-registry.js';
import { RELAY_COMPUTER_OFFLINE } from '../relay-call-errors.js';
import type { WireRequestResult } from '../wire-requests.js';
import { KIT_CALL_INTERRUPTED, kitCallOnReconnect } from './kit-resend.js';

/** One live connection, as far as a kit call needs it. */
export interface KitCallChannel {
  /** The computer the connection is from. */
  readonly computerId: string;
  /** The boot its first status named; `null` before one. */
  readonly bootId: string | null;
  /** Send one `kit.call` and wait for its answer (`wire-requests.ts`). */
  kitCall(request: KitCallRequest, signal?: AbortSignal): Promise<WireRequestResult<KitCallAnswer>>;
}

/** Where the sender finds a computer's live connection. */
export interface KitSenderDeps {
  /** The computer's live connection, or `null` when it is not connected. */
  connection(computerId: string): KitCallChannel | null;
  /** Be told each time a connection becomes its computer's live one; returns stop listening. */
  onPromoted(listener: (channel: KitCallChannel) => void): () => void;
  /** Be told when the home drops every connection a computer has; returns stop listening. */
  onDrop(listener: (computerId: string) => void): () => void;
}

/** What the call waits on after a drop: the next live connection, a drop for good, or nothing. */
type Reconnect = KitCallChannel | 'dropped' | null;

/**
 * The computer's next live connection; `dropped` once the home drops it for
 * good; `null` once `signal` gives the call up or `stop`.
 */
function nextConnection(
  deps: KitSenderDeps,
  computerId: string,
  signal?: AbortSignal
): { next: Promise<Reconnect>; stop: () => void } {
  let done: (channel: Reconnect) => void = () => undefined;
  const next = new Promise<Reconnect>((resolve) => {
    const aborted = () => done(null);
    const unlisten = deps.onPromoted((channel) => {
      if (channel.computerId === computerId) done(channel);
    });
    const undrop = deps.onDrop((id) => {
      if (id === computerId) done('dropped');
    });
    done = (channel) => {
      unlisten();
      undrop();
      signal?.removeEventListener('abort', aborted);
      resolve(channel);
    };
    if (signal?.aborted) done(null);
    else signal?.addEventListener('abort', aborted, { once: true });
  });
  return { next, stop: () => done(null) };
}

/**
 * Send one `kit.call` to the computer and wait for its answer across drops.
 * Never rejects. A computer that is not connected when the call starts gets
 * the offline refusal, and the call is not sent.
 *
 * @param deps - Where the computer's live connection is found.
 * @param computerId - The computer the agent's turn runs on.
 * @param request - The call, with the `callId` every repeat keeps.
 * @param signal - Give the call up.
 */
export async function sendKitCall(
  deps: KitSenderDeps,
  computerId: string,
  request: KitCallRequest,
  signal?: AbortSignal
): Promise<WireRequestResult<KitCallAnswer>> {
  let channel: Reconnect = deps.connection(computerId);
  let sentTo: string | null | undefined;
  while (channel && channel !== 'dropped') {
    if (sentTo !== undefined) {
      // A boot not known on either side is never assumed to be the same one (fail closed).
      const decided =
        sentTo === null || channel.bootId === null
          ? ({ kind: 'answer', answer: KIT_CALL_INTERRUPTED } as const)
          : kitCallOnReconnect(sentTo, channel.bootId);
      if (decided.kind === 'answer') return { ok: true, body: decided.answer };
    }
    sentTo = channel.bootId;
    // Listen before sending, so a reconnect that comes before the drop is read is not missed.
    const reconnect = nextConnection(deps, computerId, signal);
    const result = await channel.kitCall(request, signal);
    // A refusal before the frame went out and a drop after it both come back offline, and
    // are treated alike: on a new boot both answer `call_interrupted`. Deliberate: it fails
    // closed, since the home cannot tell whether the computer read the call.
    if (result.ok || result.error !== RELAY_COMPUTER_OFFLINE || signal?.aborted) {
      reconnect.stop();
      return result;
    }
    channel = await reconnect.next;
  }
  // Dropped for good while the call waited: whether its tool ran is not known.
  if (channel === 'dropped') return { ok: true, body: KIT_CALL_INTERRUPTED };
  return { ok: false, error: RELAY_COMPUTER_OFFLINE };
}

/** This home's live connections, as the sender reads them. */
export const liveKitSenderDeps: KitSenderDeps = {
  connection: computerConnection,
  onPromoted: onConnectionPromoted,
  onDrop: (listener) => hubRelayRegistry.onDrop(listener),
};
