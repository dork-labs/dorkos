/**
 * The space side over the wire (spec `space-computer-contract` §7, step W20
 * S1, the plan's ruling 1): the computer entry's {@link ComputerSpacePorts}
 * when its home is another computer, built from this computer's own data
 * folder and its link to that home, with no space file behind them.
 *
 * Its turns come from the home: the link's turn taker starts, stops, answers
 * and ends them (S2) through the parts of this computer handed in here.
 *
 * No real runtime runs here yet, whatever the ports hold: `real-runtime-gate.ts`.
 *
 * What each port is in this slice, and what fills it later:
 *
 * - P1 tools: every bearer is refused and no tool server is built, until the
 *   run's tokens and the tools client (S3).
 * - P2 rules: each send's object is built from the copy the home signed for its
 *   run, and read only while that copy is good (S2); with none, the send is
 *   refused. A copy that raises marks reaches the running turn, any other
 *   change stops it, and a mark raised here holds before its home has it (S4).
 * - P3 agent facts: the copies the home synced here and the folders this
 *   computer chose (`synced-agent-facts.ts`), and the prompt text each start
 *   carried. An agent the home has not synced has no home, so its start is
 *   refused `invalid_agent_path`.
 * - P4 config: this computer's own settings file, the writer held to
 *   `runtimes` and `providers`.
 * - P5 facts and records: into the outbox, which sends them to the home; the
 *   dispatcher half is the in-memory feed (ruling 4).
 * - P6 pauses: none at boot, when nothing runs either. The home sends the state
 *   of every agent it placed here once it hears of this boot, and each change
 *   after that, and the link holds the agent and stops its turns (W19).
 * - Asks: `asks.raise` to the home; refused at once while it is away.
 * - Space turns: a tool call and a package's hooks at Full go home as records
 *   (`computer-records-home.ts`, with the other writers a Mac's startup fills).
 *   The rest are the unwired answers, each a refusal or a no, until the home
 *   answers them.
 * - Turn-start hooks: every read a chat's birth or launch makes throws, until
 *   the home answers them.
 * - What each turn was sent stays on this computer (`computer-turn-context.ts`).
 *
 * @module startup/compose/computer-wire
 */
import path from 'node:path';
import type { Db } from '@dorkos/db';
import { setHomeIdentityReader } from '@dorkos/shared/agent-facts';
import type { ComputerSpacePorts, ComputerTurnStartHooks } from '../../computer-entry.js';
import { configReadWriter, ownConfigPort } from '../../services/core/config-port.js';
import type { RuntimeRegistry } from '../../services/core/runtime-registry.js';
import {
  composeComputerLink,
  type ComputerDialerOptions,
  type ComputerLink,
} from '../../services/core/session-relay/computer-link/computer-dialer.js';
import { syncedAgentFacts } from '../../services/core/session-relay/agent-sync/synced-agent-facts.js';
import { queueKeyOf } from '../../services/session/resolution/session-key-registry.js';
import {
  onProjectorInteractionChange,
  peekProjector,
} from '../../services/session/session-state-projector.js';
import {
  endChatProcesses,
  listChatProcesses,
} from '../../services/runtimes/claude-code/sessions/processes/chat-processes.js';
import { getComputerTurnPort } from '../../services/session/turn-port/computer-face.js';
import { holdAgentHere, resumeHere } from '../../services/session/turn-port/pause/pause-set.js';
import {
  noteLateMark,
  raiseTurnRules,
  tellMarked,
} from '../../services/session/turn-port/turn-rules/holder.js';
import { composeRecordsHome } from './computer-records-home.js';
import { keepTurnContextHere } from './computer-turn-context.js';
import { gateRuntimeTurns, realRuntimeRefusal } from './real-runtime-gate.js';
import { endChatsUnder } from '../../services/core/session-relay/runner-lease/end-chats.js';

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
  /** The runtimes the entry is about to register: each holds some ports itself. */
  runtimes: readonly object[];
  /** Opens the socket to the home; the real WebSocket by default. */
  connect?: ComputerDialerOptions['connect'];
  /** The steady clock the rules copies run on. */
  steady?: ComputerDialerOptions['steady'];
  /** The wall clock the rules copies run on. */
  wall?: ComputerDialerOptions['wall'];
  /** Test seam: the ports the home does not answer yet. */
  agentPorts?: Pick<ComputerSpacePorts, 'spaceTurns' | 'turnStartHooks'>;
}

/** The wire home: the ports, and the link that carries them. */
export interface ComputerWire {
  /** The space side, as ports. */
  ports: ComputerSpacePorts;
  /** The link to the home. */
  link: ComputerLink;
  /** The chat a held run is in, for a stop of one of its items after its turn. */
  chatOfRun(runId: string): string | undefined;
  /** Close the link and stop watching the chats' asks. */
  close(): void;
}

/** The answer to every tool turn until the run's tokens (S3): no bearer is made here yet. */
class NoToolTurnError extends Error {
  constructor() {
    super('No DorkOS tool turn opens on this computer yet.');
    this.name = 'NoToolTurnError';
  }
}

/** The answer to every space read a chat's birth or launch makes, until the home answers them. */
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
    carryConnectionChoices: noTurnStarts,
    dropConnectionChoices: noTurnStarts,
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
    turns: {
      face: getComputerTurnPort,
      runtimes: () => registry.listRuntimes(),
      refusal: () => realRuntimeRefusal(registry.listRuntimes()),
      listProcesses: listChatProcesses,
      endProcesses: endChatProcesses,
      // The chat's own record of its open approvals, with the input as the runtime sent it.
      asksOf: (chat) =>
        (peekProjector(chat)?.getPendingInteractions() ?? []).flatMap((ask) =>
          ask.type === 'approval' ? [{ id: ask.id, input: ask.input }] : []
        ),
      cwdOf: (chat) => peekProjector(chat)?.cwd,
      chatKeyOf: queueKeyOf,
      raiseRules: raiseTurnRules,
      // As a Mac's mark stores tell the holder (`turn-rules-wiring.ts`).
      chatMarked: (chat) => {
        noteLateMark(chat);
        tellMarked(chat);
      },
    },
    pauses: { hold: holdAgentHere, lift: resumeHere },
    settings: configReadWriter(),
    endChatsUnder: (folder, stopped) => endChatsUnder(registry.listRuntimes(), folder, stopped),
    ...(options.connect ? { connect: options.connect } : {}),
    ...(options.steady ? { steady: options.steady } : {}),
    ...(options.wall ? { wall: options.wall } : {}),
  });
  // An ask opening or closing goes to the home at once (§5.9).
  const unwatchAsks = onProjectorInteractionChange(() => link.turns.changed());
  const { reports } = link;
  const recordsHome = composeRecordsHome(link, options.runtimes);
  const closeTurnContext = keepTurnContextHere(options.db, options.dorkHome);
  const synced = syncedAgentFacts({
    agents: link.agents,
    agentOfChat: (chat) => link.turns.agentOfChat(chat),
    cwdOf: (chat) => peekProjector(chat)?.cwd,
    roomsDir: path.join(options.dorkHome, 'rooms'),
    prompts: link.prompts,
  });
  setHomeIdentityReader(synced.identity);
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
    agents: synced.agents,
    agentFacts: synced.agentFacts,
    facts: {
      report: (fact) => reports.report(fact),
      record: (record) => reports.record(record),
      takes: (kind) => reports.takes(kind),
      dispatcher: link.dispatcher,
    },
    pauses: () => [],
    rules: link.turnRules,
    config: ownConfigPort(),
    asks: link.asks,
    spaceTurns: recordsHome.spaceTurns,
    turnStartHooks: NO_TURN_STARTS,
    ...options.agentPorts,
  };
  Object.assign(
    ports,
    gateRuntimeTurns(ports, () => registry.listRuntimes(), queueKeyOf)
  );
  return {
    ports,
    link,
    chatOfRun: (runId) => link.turns.chatRanIn(runId),
    close: () => {
      unwatchAsks();
      setHomeIdentityReader(undefined);
      recordsHome.close();
      closeTurnContext();
      link.close();
    },
  };
}
