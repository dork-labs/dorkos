/**
 * The relay dialer of an agent computer whose home is another computer, and
 * the stores it serves from (spec `space-computer-contract` §4.3 and §7,
 * step W20 S1): the computer entry's one way out.
 *
 * `index.ts` composes the full server's dialer, which also answers the
 * owner's own DorkOS on the web and so reads Mesh, the audit trail and the
 * person gate. This file composes only what an agent computer needs, from
 * its own data folder, and imports none of those:
 *
 * - **The gate's facts are fixed in code**: this
 *   server's role is `agent-computer`, the experiment, Remote Access and the
 *   owner check are off, so only a pin that says `agent-computer` dials, on
 *   the agent computer's own fact (`attachedToHome`). Any other pin counts as
 *   no pin. Nothing here reads `DORKOS_HOST`, a switch or the config view.
 * - **No pin, no dial.** The entry still starts; the rules copies answer a put
 *   `not_linked` (spec §5.6).
 * - **The owner's web requests are not served.** The dialer names no chat
 *   feature, and a request the home sends anyway is answered not found.
 * - **Every copy on disk from an earlier boot is deleted first, unread**
 *   (§5.6, §14), before the rules copies exist.
 * - **Its turns** come from the home only (W20 S2): the turn taker serves the
 *   home's turn requests, the held runs see every fact before the outbox does,
 *   and the home's answer to a run's `ended` lets that run go.
 * - **A pause and a change of settings** come from the home too (W19): a pause
 *   is acknowledged once every turn of the agent here is known to be over.
 * - **Its reports reach the outbox in the order its home needs**: a run's
 *   `started` before any record about it, and every record kept while the disk
 *   took none before a run's `ended`.
 * - A run of refusals from the home's address is counted for the next status
 *   only: no audit row is written on the computer (the plan's ruling 3).
 *
 * @module services/core/session-relay/computer-link/computer-dialer
 */
import path from 'node:path';
import type { Db } from '@dorkos/db';
import type { ComputerAsks } from '@dorkos/shared/computer-asks';
import type { RelayComputerFrame, RelayWebFrame } from '@dorkos/shared/session-relay';
import type { AgentComputerFeature } from '@dorkos/shared/wire/features';
import { renameRecord } from '@dorkos/shared/computer-records';
import type { PauseConfigFrame } from '@dorkos/shared/wire/pause-config';
import type { TurnRequestFrame } from '@dorkos/shared/wire/turns';
import { logger } from '../../../../lib/logger.js';
import { SERVER_VERSION } from '../../../../lib/version.js';
import { AgentComputerReadServer } from '../agent-computer-server.js';
import { AgentSyncServer, type ComputerRuntimes } from '../agent-sync/agent-sync-server.js';
import { computerReadDeps, type ChatRuntimes } from './computer-read-deps.js';
import { gatedDial, type RelayDialFacts } from '../dialer/relay-dial-gate.js';
import type { RelayDialerDeps, RelayRequestServer } from '../dialer/relay-dialer-types.js';
import { HomeRefusalRun } from '../dialer/home-refusals.js';
import { rekeyWithHubOnce } from '../dialer/relay-rekey.js';
import { connectRelaySocket } from '../dialer/relay-socket.js';
import { computerSigningKey, readRelayPin } from '../pin-store.js';
import { RelayDialer } from '../relay-dialer.js';
import { RELAY_NOT_FOUND } from '../relay-errors.js';
import { ComputerRules } from '../rules-copy/computer-rules.js';
import { RulesDisk } from '../rules-copy/rules-disk.js';
import { chatEnder } from '../runner-lease/end-chats.js';
import { composeRunnerLeases, leasesFollowPin } from '../runner-lease/compose-leases.js';
import type { LeaseHolders } from '../runner-lease/compose-leases.js';
import { wireComputerAsks } from '../wire-clients/asks-client.js';
import { computerReport } from '../wire-clients/computer-report.js';
import { HeldTurns } from '../wire-clients/held-turns.js';
import { LiveRules, type LiveRulesDeps } from '../wire-clients/live-rules.js';
import { LocalMarks, type LocalMarksDeps } from '../wire-clients/local-marks.js';
import { rulesHolderFeed, type RulesHolderFeed } from '../wire-clients/rules-holder-feed.js';
import {
  applyComputerConfigView,
  PauseConfigServed,
  type ComputerPauseEntry,
} from '../wire-clients/hub-served.js';
import { StartPrompts } from '../wire-clients/start-prompts.js';
import { TurnTaker, type TurnTakerDeps } from '../wire-clients/turn-taker.js';
import {
  wireDispatcherFeed,
  type WireDispatcherFeed,
} from '../wire-clients/wire-dispatcher-feed.js';
import { keepRecords } from '../wire-clients/outbox/kept-until-taken.js';
import { outboxReports, type OutboxReports } from '../wire-clients/outbox/outbox-sink.js';
import { ComputerOutbox } from '../wire-clients/outbox/outbox-store.js';
import { OutboxSender } from '../wire-clients/outbox/outbox-sender.js';
import type { ComputerReportSource } from '../wire-clients/status-reporter.js';

/** What the computer entry hands its link. */
export interface ComputerDialerOptions {
  /** The data folder the pin, the key and the copies live in. */
  dorkHome: string;
  /** The entry's database: the outbox's table. */
  db: Db;
  /** This computer's runtimes, as its status names them and the agents' launch facts read them. */
  runtimes: ComputerRuntimes;
  /** The runtime registry the reads find a chat's runtime in. */
  registry: ChatRuntimes;
  /** This computer's face, runtimes and chats, as the turn taker reads them. */
  turns: TurnTakerDeps & {
    raiseRules: LiveRulesDeps['raise'];
    chatMarked: LocalMarksDeps['chatMarked'];
  };
  /** This computer's pause set: which agents no turn may start for. */
  pauses: { hold(entry: ComputerPauseEntry): void; lift(agentId: string): void };
  /** This computer's own settings, which the home's settings notice is applied over. */
  settings: Parameters<typeof applyComputerConfigView>[1];
  /** Ends every chat under an agent's folder, when its runner lease ends (W18) or it is paused. */
  endChatsUnder: LeaseHolders['endChatsUnder'];
  /** Opens the socket; the real WebSocket by default. */
  connect?: RelayDialerDeps['connect'];
  /** The steady clock the rules copies run on; `performance.now` by default. */
  steady?: () => number;
  /** The wall clock the rules copies run on; `Date.now` by default. */
  wall?: () => number;
}

/** An agent computer's link to its home, and the stores it serves from. */
export interface ComputerLink {
  /** The dialer. */
  dialer: RelayDialer;
  /** The signed rules copies (W10). */
  rules: ComputerRules;
  /** The copies of its agents' facts (W11). */
  agents: AgentSyncServer;
  /** Where its facts and records go: the held runs, then the outbox (W14, W20 S2). */
  reports: OutboxReports;
  /** The dispatcher's moments, over the held runs. */
  dispatcher: WireDispatcherFeed;
  /** Builds and checks each turn's rules object (P2). */
  turnRules: RulesHolderFeed;
  /** The prompt text each start carried. */
  prompts: StartPrompts;
  /** The runs held for the home; `changed` sends the status now. */
  turns: HeldTurns;
  /** The marks raised here, and the renames, that the home may not have yet. */
  marks: Pick<LocalMarks, 'renamed' | 'renameOwed'>;
  /** The asks port over the wire (W14). */
  asks: ComputerAsks;
  /** What its status reports. */
  report: ComputerReportSource;
  /** Dial now, and again after every drop. */
  keepUp(): void;
  /** Close the connection and stop sending. */
  close(): void;
}

/**
 * The gate's facts, fixed in code: an agent computer with no owner and no
 * switch of its own.
 *
 * @param dorkHome - The data folder the pin is read from.
 */
function agentComputerGateFacts(dorkHome: string): RelayDialFacts {
  return {
    readPin: () => readRelayPin(dorkHome),
    serverRole: () => 'agent-computer',
    experimentOn: () => false,
    remoteAccessOn: () => false,
    exposureAllowed: () => false,
  };
}

/** What this computer sends its home beyond its status: facts, records and asks (W14). */
const SENT_REPORTS = [
  'run.fact',
  'records.put',
  'asks.raise',
] as const satisfies readonly AgentComputerFeature[];

/** The home's pause, resume and settings notice, which it serves beside the turns (W19). */
const PAUSE_AND_CONFIG = [
  'agent.pause',
  'config.changed',
] as const satisfies readonly AgentComputerFeature[];

/** The owner's web requests, which an agent computer does not serve. */
const NO_WEB_REQUESTS: RelayRequestServer = {
  features: () => [],
  handle(frame: RelayWebFrame, emit: (frame: RelayComputerFrame) => void) {
    if (frame.type === 'request')
      emit({ type: 'error', id: frame.id, ok: false, error: RELAY_NOT_FOUND });
  },
  closeAll: () => undefined,
  endStream: () => false,
};

/** Whether a request is a pause, a resume or the settings notice, rather than a turn's. */
function isPauseOrConfig(frame: TurnRequestFrame | PauseConfigFrame): frame is PauseConfigFrame {
  const { op } = frame.request;
  return op === 'agent.pause' || op === 'agent.resume' || op === 'config.changed';
}

/**
 * Compose an agent computer's link to its home. Nothing dials until
 * {@link ComputerLink.keepUp}.
 *
 * @param options - See {@link ComputerDialerOptions}.
 */
export function composeComputerLink(options: ComputerDialerOptions): ComputerLink {
  const { dorkHome, db } = options;
  const agents = new AgentSyncServer(() => dorkHome);
  agents.useRuntimes(options.runtimes);
  void agents.load();
  // Every copy an earlier boot left is gone before any copy is taken (§5.6).
  const disk = new RulesDisk(() => dorkHome);
  disk.clearAtBoot();
  const rules: ComputerRules = new ComputerRules({
    pin: () => readRelayPin(dorkHome),
    agents,
    leases: { holds: (agentId) => leases.holds(agentId) },
    disk,
    landed: (runId) => live.check(runId),
    ...(options.steady ? { steady: options.steady } : {}),
    ...(options.wall ? { wall: options.wall } : {}),
  });
  const leases = composeRunnerLeases({
    agents: () => agents,
    rules: () => rules,
    endChatsUnder: options.endChatsUnder,
  });
  const refusals = new HomeRefusalRun(() => path.join(dorkHome, 'session-relay'));
  // The boot is fixed when the report is made; the outbox keeps it on each entry.
  const report = computerReport({
    bootId: () => undefined,
    runtimeTypes: () => options.runtimes.registered(),
    refusals,
    facts: () => agents.facts(),
    outbox: () => outbox.owed(),
    turns: { status: () => taker.status(), onChange: (listener) => turns.onChange(listener) },
  });
  const outbox = new ComputerOutbox(
    db,
    () => report.bootId(),
    () => sender.kick()
  );
  const sender = new OutboxSender(outbox, undefined, (entry) => {
    turns.answered(entry);
    localMarks.answered(entry);
  });
  const intoOutbox = outboxReports(outbox);
  const { chatKeyOf } = options.turns;
  const records = keepRecords({
    write: (record) => {
      if (record.runId !== undefined) turns.startedFirst(record.runId);
      intoOutbox.record(record);
    },
    inTransaction: () => db.$client.inTransaction,
    warn: (line, data) => logger.warn(line, data),
  });
  const turns: HeldTurns = new HeldTurns({
    rules,
    report: (fact) => {
      // When this throws, the held runs keep the `ended` and write it with a later status.
      if (fact.kind === 'ended') records.flush();
      intoOutbox.report(fact);
    },
    saved: (runId, kind) => outbox.holdsFact(runId, kind),
    chatKeyOf,
    marksOwed: (chat) => localMarks.owedFor(chat),
    lost: () => records.lost(),
  });
  const dispatcher = wireDispatcherFeed(turns);
  const prompts = new StartPrompts();
  const taker = new TurnTaker(options.turns, {
    rules,
    turns,
    prompts,
    askStop: (runId) => dispatcher.askStop(runId),
  });
  // Each running turn is held to its copy as the home changes, renews or ends it.
  const live: LiveRules = new LiveRules({
    rules,
    turns,
    raise: options.turns.raiseRules,
    held: (chat, outside, sessionId) => localMarks.follow(chat, outside, sessionId),
    stop: (runId) => taker.stopRun(runId),
  });
  const unwatchRules = live.watch();
  const { chatMarked } = options.turns;
  const localMarks: LocalMarks = new LocalMarks({
    outbox,
    turns,
    live,
    chatKeyOf,
    sendRename: (rename) => records.record(renameRecord(rename, Date.now())),
    chatMarked,
  });
  const endChats = chatEnder(async (agentId) => {
    const root = agents.agentRootOf(agentId);
    return (root && (await options.endChatsUnder(root, () => {}))) || false;
  });
  const stopRunsOf = async (agentId: string): Promise<boolean> => {
    const theirs = turns
      .all()
      .filter((run) => run.state !== 'ended' && turns.agentOf(run.runId) === agentId)
      // One whose runtime said it stopped is over, though its turn has yet to say so.
      .filter(({ stopped }) => !stopped || stopped.outcome === 'unconfirmed');
    return (await Promise.all(theirs.map(({ runId }) => taker.stopRun(runId)))).every(Boolean);
  };
  const pauseAndConfig = new PauseConfigServed({
    pause: async (entry) => {
      const { agentId } = entry;
      // Held first, so no turn of the agent starts while the ones going on are stopped.
      options.pauses.hold(entry);
      const stopped = await stopRunsOf(agentId);
      // Then its chats are ended, so none can open a turn of its own, and a turn one
      // opened meanwhile, which may not have been held here yet, is over with it.
      const over = stopped && (await endChats(agentId, 'paused')) && (await stopRunsOf(agentId));
      if (!over) throw new Error('A turn of this agent may still be running');
    },
    resume: (agentId) => options.pauses.lift(agentId),
    agent: (agentId) => {
      // The folder is the same with no copy here yet, so the pause holds once one arrives.
      const home = agents.homeFor(agentId);
      const placed = agents.placed().find((agent) => agent.id === agentId);
      return home === undefined ? undefined : { home, name: placed?.name };
    },
    applyConfig: (view) => applyComputerConfigView(view, options.settings),
  });
  // Whether the home answered this connection's first status. Before that the
  // two have agreed nothing, so an ask would be refused for good, not sent again.
  let answered = false;
  let closed = false;
  const gate = gatedDial(() => agentComputerGateFacts(dorkHome));
  const dialer = new RelayDialer({
    ...gate,
    readPin: () => leasesFollowPin(leases, gate.readPin()),
    computerKey: () => computerSigningKey(dorkHome),
    appVersion: SERVER_VERSION,
    server: NO_WEB_REQUESTS,
    reads: new AgentComputerReadServer(computerReadDeps(options.registry)),
    agents,
    rules,
    turns: {
      features: () => [...taker.features(), ...PAUSE_AND_CONFIG],
      handle: (frame, emit) =>
        isPauseOrConfig(frame)
          ? void pauseAndConfig.handle(frame, emit)
          : taker.handle(frame, emit),
    },
    leases,
    // Attached on the first status answer, detached when the connection ends.
    outbox: {
      features: () => SENT_REPORTS,
      attach: (call) => {
        answered = true;
        sender.attach(call);
      },
      detach: () => {
        answered = false;
        sender.detach();
      },
    },
    // Counted for the next status only; the home writes the row (plan ruling 3).
    onHomeProblem: (problem) =>
      logger.warn('[SessionRelay] The home refused this computer', { problem }),
    onRefusedDial: () => refusals.note(),
    // The home signed everyone out: re-key with this computer's own key, at the pin's origin.
    onRekeyNeeded: (status) =>
      void rekeyWithHubOnce(status === 409 ? 'asked' : 'unknown-secret', { dorkHome }),
    report: () => report,
    connect: options.connect ?? connectRelaySocket,
  });
  const asks = wireComputerAsks({
    call: (ask) => dialer.call(ask),
    connected: () => answered,
    closed: () => closed,
  });
  return {
    dialer,
    rules,
    agents,
    reports: {
      ...intoOutbox,
      report: (fact) => turns.report(fact),
      record: (record) => {
        records.record(record);
        localMarks.saved(record);
      },
    },
    dispatcher,
    turnRules: rulesHolderFeed(rules, turns, live, chatKeyOf),
    prompts,
    turns,
    marks: localMarks,
    asks,
    report,
    keepUp: () => dialer.keepUp(),
    close: () => {
      closed = true;
      unwatchRules();
      records.close();
      dialer.close();
      leases.clear();
      sender.detach();
    },
  };
}
