/**
 * What the wire suite's runners share (spec `space-computer-contract` §12):
 * delivering what is in flight, reading an answer, the ends' identities, one
 * home process, and the home end of a connection kept on the chat operations.
 *
 * @module test-utils/wire-runner-pieces
 */
import type { RelayError } from '@dorkos/shared/session-relay';
import { WIRE_BOOT, fakeHome, type FakeHome } from './wire-fakes.js';
import type {
  HomeParts,
  InProcessParts,
  WireCallOutcome,
  WireHomeState,
  WireHomeView,
  WireIdentity,
  WireInnerFrame,
  WireRecordLog,
  WireReport,
  WireStart,
} from './wire-conformance.js';

/** The longest step {@link BootEnds.wait} takes before it delivers frames. */
export const WAIT_STEP_MS = 1_000;

/** Most rounds {@link settle} runs before it says something never settles. */
const SETTLE_MAX_ROUNDS = 200;

/**
 * Deliver what is queued until nothing is left in flight: pump, let the
 * event loop turn (so served calls answer), and repeat until the queue stays
 * empty across a turn. A call held on purpose is not in flight; it simply
 * never answers.
 *
 * @param pump - Deliver everything queued now.
 * @param pending - How many deliveries are queued.
 */
export async function settle(pump: () => void, pending: () => number): Promise<void> {
  let quiet = 0;
  for (let round = 0; round < SETTLE_MAX_ROUNDS; round += 1) {
    pump();
    await new Promise<void>((resolve) => setImmediate(resolve));
    quiet = pending() === 0 ? quiet + 1 : 0;
    if (quiet >= 2) return;
  }
  throw new Error(`settle: frames still in flight after ${SETTLE_MAX_ROUNDS} rounds`);
}

/** The outcome a `call.result` frame carries. */
export function outcomeOf(frame: Partial<WireInnerFrame>): WireCallOutcome {
  return frame.ok === true
    ? { ok: true, body: frame.body }
    : { ok: false, error: frame.error as RelayError };
}

/**
 * What the computer reports, with the defaults filled in: the case's boot, or
 * nothing for a build from before computers reported themselves.
 *
 * @param options - What the case started its ends with.
 */
export function wireReport(options: WireStart): WireReport | null {
  if (options.reports === false) return null;
  return {
    bootId: options.bootId ?? WIRE_BOOT,
    ...(options.bootKey ? { bootKey: options.bootKey } : {}),
  };
}

/**
 * Who each end is, with the defaults filled in: an agent computer on both
 * records, with nobody forging a key.
 *
 * @param options - What the case started its ends with.
 */
export function wireIdentity(options: WireStart): WireIdentity {
  return {
    homeRole: options.homeRole ?? 'agent-computer',
    pinRole: options.pinRole ?? 'agent-computer',
    ...(options.forged ? { forged: options.forged } : {}),
  };
}

/** One home process: its call server, its view of its computers, and what it wrote. */
export class HomeProcess {
  readonly records: WireRecordLog = { seen: [], hello: [], duplicate: [], refused: [] };
  readonly state: WireHomeState;
  readonly fake: FakeHome;

  constructor(parts: HomeParts, options: WireStart) {
    this.state = parts.homeState(options.now, this.records);
    this.fake = fakeHome(options.home, options.hold, options.admit);
  }

  /** The home's end, as a case reads it, over a connection's own facts. */
  view(agreed: () => readonly string[], connected: () => boolean): WireHomeView {
    const fake = this.fake;
    return {
      agreed,
      connected,
      served: fake.served,
      state: this.state,
      records: this.records,
      release: () => fake.release(),
      cancelled: () => fake.cancelled(),
    };
  }
}

/**
 * The home's end of a connection its record keeps on the chat operations: it
 * names no features, agrees to nothing, and closes on any agent-computer frame,
 * as the real connection does with the chat operations' strict schema.
 */
export const CHAT_ONLY_HOME: NonNullable<ReturnType<InProcessParts['homeLink']>> = {
  agreed: [],
  featuresFrame: null,
  read: () => ({ kind: 'close' }),
};
