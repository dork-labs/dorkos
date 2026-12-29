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
import { composeRunnerLeases, leasesFollowPin } from '../runner-lease/compose-leases.js';
import type { LeaseHolders } from '../runner-lease/compose-leases.js';
import { wireComputerAsks } from '../wire-clients/asks-client.js';
import { computerReport } from '../wire-clients/computer-report.js';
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
  /** Ends every chat under an agent's folder when its runner lease ends (W18). */
  endChatsUnder: LeaseHolders['endChatsUnder'];
  /** Opens the socket; the real WebSocket by default. */
  connect?: RelayDialerDeps['connect'];
  /** The steady clock the rules copies run on; `performance.now` by default. */
  steady?: () => number;
}

/** An agent computer's link to its home, and the stores it serves from. */
export interface ComputerLink {
  /** The dialer. */
  dialer: RelayDialer;
  /** The signed rules copies (W10). */
  rules: ComputerRules;
  /** The copies of its agents' facts (W11). */
  agents: AgentSyncServer;
  /** Every fact and record not yet answered by the home (W14). */
  outbox: ComputerOutbox;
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
  const rules = new ComputerRules({
    pin: () => readRelayPin(dorkHome),
    agents,
    leases: { holds: (agentId) => leases.holds(agentId) },
    disk,
    ...(options.steady ? { steady: options.steady } : {}),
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
  });
  const outbox = new ComputerOutbox(
    db,
    () => report.bootId(),
    () => sender.kick()
  );
  const sender = new OutboxSender(outbox);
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
    outbox,
    asks,
    report,
    keepUp: () => dialer.keepUp(),
    close: () => {
      closed = true;
      dialer.close();
      leases.clear();
      sender.detach();
    },
  };
}
