/**
 * The space side over the wire (spec `space-computer-contract` §7, step W20
 * S1, the plan's ruling 1): the computer entry's {@link ComputerSpacePorts}
 * when its home is another computer, built from this computer's own data
 * folder and its link to that home, with no space file behind them.
 *
 * What each port is in this slice, and what fills it later:
 *
 * - P1 tools: every bearer is refused and no tool server is built, until the
 *   run's tokens and the tools client (S3).
 * - P2 rules: every send is refused (Security C2), until the rules holder feed
 *   builds each turn's object from the copy the home signed (S4). So no turn
 *   runs on a copy that is not there.
 * - P3 agent facts: no agent, no home, the unwired facts, until the synced
 *   copies answer them (S4).
 * - P4 config: this computer's own settings file, the writer held to
 *   `runtimes` and `providers`.
 * - P5 facts and records: into the outbox, which sends them to the home; the
 *   dispatcher half is the in-memory feed (ruling 4).
 * - P6 pauses: none at boot; the home's pushes fill the set (S4, W19).
 * - Asks: `asks.raise` to the home; refused at once while it is away.
 * - Space turns: the unwired answers, each a refusal or a no, until the turn
 *   taker and the rules feed fill them (S4).
 * - Turn-start hooks: every read a chat's birth or launch makes throws, until
 *   the start request carries them (S4).
 *
 * @module startup/compose/computer-wire
 */
import type { Db } from '@dorkos/db';
import { UNWIRED_AGENT_FACTS } from '@dorkos/shared/agent-facts';
import { UNWIRED_SPACE_TURNS } from '@dorkos/shared/space-turn-port';
import type { ComputerSpacePorts, ComputerTurnStartHooks } from '../../computer-entry.js';
import { ownConfigPort } from '../../services/core/config-port.js';
import type { RuntimeRegistry } from '../../services/core/runtime-registry.js';
import {
  composeComputerLink,
  type ComputerDialerOptions,
  type ComputerLink,
} from '../../services/core/session-relay/computer-link/computer-dialer.js';
import { endChatsUnder } from '../../services/core/session-relay/runner-lease/end-chats.js';
import { outboxReports } from '../../services/core/session-relay/wire-clients/outbox/outbox-sink.js';
import { wireDispatcherFeed } from '../../services/core/session-relay/wire-clients/wire-dispatcher-feed.js';

/** What the wire home is built from. */
export interface ComputerWireOptions {
  /** The data folder. */
  dorkHome: string;
  /** The entry's database. */
  db: Db;
  /** The runtime registry the entry registered its runtimes in. */
  registry: Pick<
    RuntimeRegistry,
    'listRuntimes' | 'getDefaultType' | 'has' | 'get' | 'resolveForSession' | 'getSessionSettings'
  >;
  /** Opens the socket to the home; the real WebSocket by default. */
  connect?: ComputerDialerOptions['connect'];
  /** The steady clock the rules copies run on. */
  steady?: ComputerDialerOptions['steady'];
}

/** The wire home: the ports, and the link that carries them. */
export interface ComputerWire {
  /** The space side, as ports. */
  ports: ComputerSpacePorts;
  /** The link to the home. */
  link: ComputerLink;
}

/** The answer to every tool turn until the run's tokens (S3): no bearer is made here yet. */
class NoToolTurnError extends Error {
  constructor() {
    super('No DorkOS tool turn opens on this computer yet.');
    this.name = 'NoToolTurnError';
  }
}

/** The answer to every turn until the rules holder feed (S4): no copy decides it yet. */
class NoRulesCopyError extends Error {
  constructor() {
    super('No rules copy from this computer’s home decides this turn yet.');
    this.name = 'NoRulesCopyError';
  }
}

/** The answer to every space read a chat's birth or launch makes, until a start carries them (S4). */
class NoTurnStartError extends Error {
  constructor() {
    super('No turn starts on this computer yet.');
    this.name = 'NoTurnStartError';
  }
}

const noTurnStarts = (): never => {
  throw new NoTurnStartError();
};

/** Opening the launches throws nothing, since the registry does it at boot; every read does. */
const NO_TURN_STARTS: ComputerTurnStartHooks = {
  spinOffObserver: () => undefined,
  carriedStarter: noTurnStarts,
  requiredLaunches: {
    open: () => ({ forSession: noTurnStarts, hasOwnedAttempt: noTurnStarts }),
    forSessionIn: noTurnStarts,
    rekeyIn: noTurnStarts,
    roomHoldsSessionIn: noTurnStarts,
  },
  chatBirthSources: {
    agent: noTurnStarts,
    sessionHasRoomSeat: noTurnStarts,
    roomSeat: noTurnStarts,
    author: noTurnStarts,
    chatReceipt: noTurnStarts,
    draftSource: noTurnStarts,
    recordDraftSource: noTurnStarts,
    retireDraftSource: noTurnStarts,
  },
};

/**
 * Build the space side over the wire. Nothing dials until `link.keepUp()`.
 *
 * @param options - See {@link ComputerWireOptions}.
 */
export function composeComputerWire(options: ComputerWireOptions): ComputerWire {
  const { registry } = options;
  const link = composeComputerLink({
    dorkHome: options.dorkHome,
    db: options.db,
    registry,
    runtimes: {
      registered: () => registry.listRuntimes().map((runtime) => runtime.type),
      defaultType: () => registry.getDefaultType(),
    },
    endChatsUnder: (folder, stopped) => endChatsUnder(registry.listRuntimes(), folder, stopped),
    ...(options.connect ? { connect: options.connect } : {}),
    ...(options.steady ? { steady: options.steady } : {}),
  });
  const reports = outboxReports(link.outbox);
  const ports: ComputerSpacePorts = {
    tools: {
      principals: {
        openTurn: async () => {
          throw new NoToolTurnError();
        },
        resolveToolTurn: async () => {
          throw new NoToolTurnError();
        },
        renew: async () => ({ status: 'refused', reason: 'invalid' }),
        resolve: async () => ({ status: 'refused', reason: 'invalid' }),
        revoke: async () => undefined,
      },
      serverFactory: () => null,
      agentServerFactory: () => null,
    },
    agents: { getProjectPath: () => undefined, listWithPaths: () => [] },
    agentFacts: UNWIRED_AGENT_FACTS,
    facts: {
      report: (fact) => reports.report(fact),
      record: (record) => reports.record(record),
      takes: (kind) => reports.takes(kind),
      dispatcher: wireDispatcherFeed(),
    },
    pauses: () => [],
    rules: {
      build: () => {
        throw new NoRulesCopyError();
      },
      leaseMs: 0,
    },
    config: ownConfigPort(),
    asks: link.asks,
    spaceTurns: UNWIRED_SPACE_TURNS,
    turnStartHooks: NO_TURN_STARTS,
  };
  return { ports, link };
}
