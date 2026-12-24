/**
 * What the wire suite's runners share (spec `space-computer-contract` §12):
 * delivering what is in flight, reading an answer, the ends' identities, one
 * home process, and the home end of a connection kept on the chat operations.
 *
 * @module test-utils/wire-runner-pieces
 */
import type { RelayError } from '@dorkos/shared/session-relay';
import { WIRE_BOOT, fakeHome, type FakeHome } from './wire-fakes.js';
import {
  WatchedCopies,
  type WireAgentFacts,
  type WireAgentsChannel,
  type WireAgentsHome,
} from './wire-agents.js';
import type { WireRulesChannel, WireRulesComputer, WireRulesHome } from './wire-rules.js';
import type {
  HomeParts,
  InProcessParts,
  WireAgentsView,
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
 * @param idle - Resolves once work an end does off the queue (a copy written to disk, W11) is done.
 */
export async function settle(
  pump: () => void,
  pending: () => number,
  idle?: () => Promise<unknown>
): Promise<void> {
  let quiet = 0;
  for (let round = 0; round < SETTLE_MAX_ROUNDS; round += 1) {
    pump();
    await idle?.();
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
  /** Its agents' facts, by id (step W11). */
  readonly facts: Record<string, WireAgentFacts>;
  /** Its sync of its agents' facts, when the case has agents (step W11). */
  readonly agents: WireAgentsHome | null;
  /** The live connection its sync sends through; the runner sets it. */
  channel: () => WireAgentsChannel | null = () => null;
  /** Its rules copies, when the case has them (step W10). */
  readonly rules: WireRulesHome | null;
  /** The live connection's control lane its rules copies go out on; the runner sets it. */
  rulesChannel: () => WireRulesChannel | null = () => null;

  /**
   * Start a home process.
   *
   * @param parts - The server's pieces.
   * @param options - What the case started its ends with.
   * @param disk - The home's disk: the same across a home restart, so its records stay (W11).
   */
  constructor(parts: HomeParts, options: WireStart, disk: object = {}) {
    this.state = parts.homeState(options.now, this.records);
    this.fake = fakeHome(options.home, options.hold, options.admit);
    this.facts = { ...options.agents?.facts };
    this.agents = options.agents
      ? parts.agentsHome(
          disk,
          this.state,
          () => this.channel(),
          (agentId) => (Object.hasOwn(this.facts, agentId) ? this.facts[agentId]! : null)
        )
      : null;
    for (const agentId of options.agents?.placed ?? []) this.agents?.place(agentId);
    this.rules = options.rules ? parts.rulesHome(this.state) : null;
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

/**
 * A new computer process's copies of its agents (step W11), watched, or
 * `null` when the case has no agents or its computer keeps none.
 *
 * @param parts - The server's pieces.
 * @param options - What the case started its ends with.
 */
export function copiesFor(parts: HomeParts, options: WireStart): WatchedCopies | null {
  return options.agents && options.agents.computerKeeps !== false
    ? new WatchedCopies(parts.agentsComputer(options.agents.runtimes))
    : null;
}

/**
 * A new computer process's rules copies (step W10), on the case's clock, or
 * `null` when the case has none. A new process holds none: copies live in
 * memory, and the disk is never read back.
 *
 * @param parts - The server's pieces.
 * @param options - What the case started its ends with.
 */
export function rulesFor(parts: HomeParts, options: WireStart): WireRulesComputer | null {
  return options.rules ? parts.rulesComputer(options.now) : null;
}

/**
 * A restarted computer process's copies: over the same data folder, read back,
 * when the case keeps its disk (W11 PR2), and otherwise new ones.
 *
 * @param parts - The server's pieces.
 * @param options - What the restarted process starts with.
 * @param before - The earlier process's copies.
 */
export async function restartedCopies(
  parts: HomeParts,
  options: WireStart,
  before: WatchedCopies | null
): Promise<WatchedCopies | null> {
  if (!options.agents?.sameDisk || !before) return copiesFor(parts, options);
  return new WatchedCopies(await before.copies.restart());
}

/**
 * What the computer reports, with its copies' facts and runtimes when it
 * keeps any.
 *
 * @param options - What the case started its ends with.
 * @param copies - The process's copies.
 */
export function reportWithFacts(
  options: WireStart,
  copies: WatchedCopies | null
): WireReport | null {
  const report = wireReport(options);
  return report && copies
    ? { ...report, facts: () => copies.copies.facts(), runtimes: () => copies.copies.runtimes() }
    : report;
}

/**
 * The agents as a case drives and reads them (step W11), over the home and
 * whichever computer process is current, or `null` without agents.
 *
 * @param home - The home process.
 * @param copies - The current computer process's copies.
 */
export function agentsView(
  home: HomeProcess,
  copies: () => WatchedCopies | null
): WireAgentsView | null {
  const sync = home.agents;
  if (!sync) return null;
  return {
    place: (agentId) => sync.place(agentId),
    placeElsewhere: (agentId) => sync.placeElsewhere(agentId),
    changed: (agentId) => sync.changed(agentId),
    sync: (agentId) => sync.sync(agentId),
    remove: (agentId) => sync.remove(agentId),
    placement: (agentId) => sync.placement(agentId),
    pathWrites: (agentId) => sync.pathWrites(agentId),
    claim: (agentId) => sync.claim(agentId),
    launch: (agentId) => sync.launch(agentId),
    get copies() {
      const current = copies();
      if (!current) throw new Error('This computer keeps no copies');
      return current;
    },
    change: (agentId, facts) => {
      home.facts[agentId] = facts;
    },
    send: (request) => {
      const channel = home.channel();
      return channel
        ? channel.syncAgent(request)
        : Promise.resolve({
            ok: false,
            error: { status: 503, code: 'internal', message: 'Not connected.' },
          });
    },
  };
}
