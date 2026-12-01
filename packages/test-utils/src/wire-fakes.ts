/**
 * The fake home and the fake computer the wire conformance suite connects
 * (spec `space-computer-contract` §12, step W3). Each is what sits behind one
 * end of the channel: the home's call server and the computer's request
 * server. Neither knows how it is reached, so the same pair runs in process
 * and over the wire.
 *
 * Later steps grow them: the fake home gains the turn port's space face, and
 * the fake computer the test runtime behind its computer face.
 *
 * @module test-utils/wire-fakes
 */
import type { RelayCall } from '@dorkos/shared/session-relay-agent-computer';
import type { RelayComputerFrame, RelayError, RelayWebFrame } from '@dorkos/shared/session-relay';
import type { AgentComputerFeature } from '@dorkos/shared/wire/features';

/** The boot a computer reports when a case names none. */
export const WIRE_BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB00';

/** The id every case's computer links with. */
export const WIRE_COMPUTER_ID = 'computer-1';

/** A home's own policy for one call: a refusal, or `null` to serve it. */
export type WireAdmit = (call: RelayCall) => RelayError | null | Promise<RelayError | null>;

/** The home's side: the calls it serves, and a record of every call it served. */
export interface FakeHome {
  /** The features this home serves: what its `features` frame names. */
  readonly features: readonly AgentComputerFeature[];
  /** Every call served, in the order its work began. */
  readonly served: RelayCall[];
  /** How many served calls had their signal aborted by a `cancel`. */
  readonly cancelled: () => number;
  /** The home's policy, run in arrival order before a call is served. */
  readonly admit?: WireAdmit;
  /** Serve one call. A held call never answers on its own, so a drop can land mid-call. */
  serve(call: RelayCall, signal: AbortSignal): Promise<unknown>;
  /** Answer every held call that is still waiting, in the order it began. */
  release(): void;
}

/**
 * A home that serves `features`, answering `tools.list` with no tools and
 * `tools.call` with `done`. Calls whose op is in `hold` wait until
 * {@link FakeHome.release}.
 *
 * @param features - The features it serves.
 * @param hold - Calls it takes and holds.
 * @param admit - Its policy, run before each call is served.
 */
export function fakeHome(
  features: readonly AgentComputerFeature[],
  hold: readonly RelayCall['op'][] = [],
  admit?: WireAdmit
): FakeHome {
  const served: RelayCall[] = [];
  const held: (() => void)[] = [];
  let cancelled = 0;
  const answer = (call: RelayCall) =>
    call.op === 'tools.list' ? { tools: [] } : { ok: true, output: 'done' };
  return {
    features,
    served,
    cancelled: () => cancelled,
    ...(admit ? { admit } : {}),
    serve: (call, signal) => {
      served.push(call);
      signal.addEventListener('abort', () => (cancelled += 1), { once: true });
      if (!hold.includes(call.op)) return Promise.resolve(answer(call));
      return new Promise((resolve) => held.push(() => resolve(answer(call))));
    },
    release: () => {
      for (const go of held.splice(0)) go();
    },
  };
}

/** The computer's side: the request server behind its relay connection. */
export interface FakeComputer {
  /** The features it names in `hello`. */
  features(): readonly string[];
  /** Answer one frame from the home; `chats.list` gets an empty list. */
  handle(frame: RelayWebFrame, emit: (frame: RelayComputerFrame) => void): void;
  /** The connection ended. */
  closeAll(): void;
  /** No streams are open here. */
  endStream(): boolean;
  /** Every frame the home sent it, in order. */
  readonly handled: RelayWebFrame[];
}

/**
 * A computer that names `features` and answers `chats.list`.
 *
 * @param features - What it names in `hello`.
 */
export function fakeComputer(features: readonly string[]): FakeComputer {
  const handled: RelayWebFrame[] = [];
  return {
    features: () => features,
    handled,
    handle(frame, emit) {
      handled.push(frame);
      if (frame.type === 'request' && frame.request.op === 'chats.list') {
        emit({ type: 'result', id: frame.id, ok: true, body: { chats: [] } });
      }
    },
    closeAll: () => undefined,
    endStream: () => false,
  };
}
