/**
 * The session relay on this computer, wired to the live pieces: the pin and
 * key in the data folder, the owner check, a real WebSocket, and the request
 * server that answers relayed requests as the `relayed` caller
 * (`relay-request-server.ts`).
 *
 * Nothing is built at import: the dialer and its request server are made on
 * first use, and the request server reads Mesh, the origin lookups and the
 * room port from {@link wireSessionRelay}, which the server calls once they
 * exist. Before that there are no agents, so every request is answered as not
 * found. No computer has a pin before the owner links it to a hub (B3), and
 * nothing dials while the `sessionRelay.enabled` experiment is off or the
 * owner has paused the link, pin or not.
 *
 * @module services/core/session-relay
 */
import path from 'node:path';
import { logger } from '../../../lib/logger.js';
import { resolveDorkHome } from '../../../lib/dork-home.js';
import { noticeProducer } from '../record-producer/record-producer.js';
import { eventFanOut, type BroadcastAudience } from '../event-fan-out.js';
import { ownerOnlyAudience } from '../../../lib/caller-principal.js';
import { SERVER_VERSION } from '../../../lib/version.js';
import { personGate } from '../person-gate/person-gate.js';
import { configReader, type ConfigReader } from '../config-port.js';
import {
  computerSigningKey,
  readRelayPin,
  updateRelayPin,
  withRelayPinLock,
  type RelayPin,
} from './pin-store.js';
import {
  liveReadDeps,
  liveRelayDeps,
  relayOwnerActor,
  type SessionRelayWiring,
} from './live-deps.js';
import { AgentComputerReadServer } from './agent-computer-server.js';
import { AgentSyncServer } from './agent-sync/agent-sync-server.js';
import { ComputerRules } from './rules-copy/computer-rules.js';
import { RulesDisk } from './rules-copy/rules-disk.js';
import { chatEnder } from './runner-lease/end-chats.js';
import { RunnerLeases } from './runner-lease/runner-leases.js';
import { recordRelayAudit, recordRelayHomeRefusal, relayAuditWriter } from './relay-audit.js';
import { RelayDeviceStore, announceNewDevice } from './relay-devices.js';
import { RelayPresence } from './relay-presence.js';
import type { RelayHomeProblem, RelayHomeRefusal } from './dialer/relay-backoff.js';
import { RelayDialer } from './relay-dialer.js';
import type { RelayDialerDeps } from './dialer/relay-dialer-types.js';
import { connectRelaySocket } from './dialer/relay-socket.js';
import { HomeRefusalRun } from './dialer/home-refusals.js';
import { attachedToHome, relayDialGate, type RelayDialFacts } from './dialer/relay-dial-gate.js';
import { linkOverPipe, type PipeLinkTicket } from './link/link-over-pipe.js';
import type { LinkToHubResult } from './relay-link.js';
import { currentServerRole } from '../../../lib/server-role.js';
import { SessionRelayRequestServer } from './relay-request-server.js';
import { rekeyWithHubOnce } from './dialer/relay-rekey.js';
import { KitServer } from './wire-clients/kit-server.js';
import type { KitRunner } from '../capability-kit/capability-kit.js';

export type { SessionRelayWiring } from './live-deps.js';

let wiring: SessionRelayWiring | null = null;

/**
 * Hand the relay the server's startup pieces. Called once, after the session
 * routes' origin lookups and the room port are set up; read on every request.
 *
 * @param pieces - See {@link SessionRelayWiring}.
 */
export function wireSessionRelay(pieces: SessionRelayWiring): void {
  wiring = pieces;
}

/**
 * Whether the Remote Access switch is on, as the wiring reads it. Off until the
 * server has handed its pieces over, so nothing dials before then.
 */
function remoteAccessOn(): boolean {
  return wiring?.remoteAccessOn() ?? false;
}

/**
 * Whether the person turned on chatting from the web (`sessionRelay.enabled`,
 * an experiment, off by default). Read on every call, so turning it off stops
 * the next dial and the next viewer report closes an open connection.
 */
export function sessionRelayEnabled(): boolean {
  return configReader().get('sessionRelay')?.enabled === true;
}

/**
 * The live facts of the one dial gate (`dialer/relay-dial-gate.ts`): the pin,
 * this server's role, the two switches and the owner check, each read only
 * when the gate needs it.
 *
 * @param read - Reads the stored pin; the live file by default.
 */
function liveDialFacts(read: () => RelayPin | null = () => readRelayPin()): RelayDialFacts {
  return {
    readPin: read,
    serverRole: currentServerRole,
    experimentOn: sessionRelayEnabled,
    remoteAccessOn,
    // One source for "an owner exists for other devices to sign in as" (ADR rule 5).
    exposureAllowed: () => personGate().canExpose(),
  };
}

/**
 * The pin the dialer may use: none while the owner has paused the link, or,
 * for any pin but an agent computer's own link to its home, while the
 * experiment or Remote Access is off. So the dialer's every check (at the dial
 * and on each frame) treats either as no pin.
 *
 * @param read - Reads the stored pin; the live file by default.
 */
export function dialablePin(read: () => RelayPin | null = () => readRelayPin()): RelayPin | null {
  return relayDialGate(liveDialFacts(read)).pin;
}

/**
 * Whether the dial may go on past the pin: an owner account exists, or this
 * is an agent computer's own link to its home, which has no owner of its own.
 */
function dialOwnerFact(): boolean {
  return relayDialGate(liveDialFacts()).ownerOk;
}

let devices: RelayDeviceStore | null = null;

/** The new-device notice, as a record the space side raises: this computer's own, no agent's. */
const reportNotice = noticeProducer('session-relay', (line, data) => logger.warn(line, data));

/** The most characters of the hub's label a notice record carries; the space side shows fewer. */
const DEVICE_LABEL_RECORD_MAX = 200;

/**
 * The browsers that have used chat from the web here, made on first use. A
 * new one raises one `web.new_device` notification and one audit entry,
 * naming the hub's label for it and nothing it said.
 */
export function sessionRelayDevices(): RelayDeviceStore {
  devices ??= new RelayDeviceStore({
    onNewDevice: announceNewDevice({
      notify: async (notice) =>
        reportNotice(
          'label' in notice
            ? {
                notificationKind: 'web.new_device',
                deviceRef: notice.deviceRef,
                label: [...notice.label].slice(0, DEVICE_LABEL_RECORD_MAX).join(''),
              }
            : { notificationKind: 'web.new_device', severalSince: notice.severalSince },
          { actor: { kind: 'runtime', runtime: 'dorkos' } }
        ),
      audit: (entry) =>
        recordRelayAudit(
          { owner: relayOwnerActor, recordAudit: (row) => relayAuditWriter()?.recordAudit(row) },
          entry
        ),
    }),
  });
  return devices;
}

/**
 * Who on the global stream hears the relay's presence: the audience the space
 * side handed over in {@link wireSessionRelay}, read on each frame, or the
 * operator alone before it has (fail-closed, spec `computer-side-starts-alone`
 * §5.12).
 *
 * @param principal - What the connection registered itself as.
 * @internal Exported for testing.
 */
export const sessionRelayPresenceAudience: BroadcastAudience = (principal) =>
  (wiring?.ownerAudience ?? ownerOnlyAudience)(principal);

let presence: RelayPresence | null = null;

/**
 * Whether someone is using this computer from the web now, made on first use.
 * Each change goes out as `session_relay_presence` on the global stream, to
 * the owner's windows only ({@link sessionRelayPresenceAudience}).
 */
export function sessionRelayPresence(): RelayPresence {
  presence ??= new RelayPresence({
    devices: sessionRelayDevices(),
    onChange: (next) =>
      eventFanOut.broadcast('session_relay_presence', next, sessionRelayPresenceAudience),
  });
  return presence;
}

/** What the audit log says once per run of refusals of one kind from the home. */
const REFUSAL_SUMMARY: Record<RelayHomeRefusal, string> = {
  unrecognised: 'The home does not recognise this computer',
  unproved: 'The server at the home’s address could not prove it is the home',
  duplicate: 'Another copy of this computer is connected to the home',
};

let refusalRun: HomeRefusalRun | null = null;
let agentCopies: AgentSyncServer | null = null;

/**
 * This computer's copies of its agents' facts (W11): what its home syncs, and
 * what its status reports holding. Made on first use; reads back what it held
 * before a restart.
 */
export function agentSyncServer(): AgentSyncServer {
  if (!agentCopies) {
    agentCopies = new AgentSyncServer(() => resolveDorkHome());
    void agentCopies.load();
  }
  return agentCopies;
}

let rulesCopies: ComputerRules | null = null;

/**
 * This computer's signed rules copies (W10), checked against the pinned home
 * key and channel id. Made on first use, which is at boot: every copy left on
 * disk by an earlier boot is deleted first, unread (spec §5.6, §14).
 */
function computerRules(): ComputerRules {
  if (!rulesCopies) {
    const disk = new RulesDisk(() => resolveDorkHome());
    disk.clearAtBoot();
    rulesCopies = new ComputerRules({
      pin: () => readRelayPin(),
      agents: agentSyncServer(),
      leases: { holds: (agentId) => computerRunnerLeases().holds(agentId) },
      disk,
    });
  }
  return rulesCopies;
}

let runnerLeases: RunnerLeases | null = null;

/**
 * This computer's runner leases (W18): which agents it may run now, by its own
 * clock. Made on first use. When one ends here, in the same tick, every copy
 * of that agent is dropped and every chat under its folder is ended on each
 * runtime here (`endChatsUnder`); why is logged, and told to the home when this
 * computer decided it (`lease-ends.ts`). A remove gives a lease up only when no copy
 * of the agent is held, and says so only once those chats have ended.
 *
 * @internal Exported for testing.
 */
export function computerRunnerLeases(): RunnerLeases {
  if (!runnerLeases) {
    const leases = new RunnerLeases();
    const endChats = chatEnder(async (agentId, why) => {
      const asked = why === 'released' || why === 'cleared';
      const tellHome = asked ? undefined : leases.stopped.counter(why);
      const stopped = (chats: number): void => {
        if (chats < 1) return;
        logger.info('[SessionRelay] Ended an agent’s chats with its runner lease', { why, chats });
        tellHome?.(chats);
      };
      const root = agentSyncServer().agentRootOf(agentId);
      return (root && (await wiring?.endChatsUnder?.(root, stopped))) || false;
    });
    leases.onLapse((agentId, why) => {
      computerRules().dropAgent(agentId);
      void endChats(agentId, why);
    });
    agentSyncServer().useLeases({
      releaseIfIdle: async (agentId) => {
        if (computerRules().holdsCopyOf(agentId)) return false;
        leases.release(agentId);
        return endChats(agentId, 'released');
      },
    });
    runnerLeases = leases;
  }
  return runnerLeases;
}

/** The pin's home, as one key the leases follow: a new one, or none, ends them (C12). */
function leasesFollowPin(pin: RelayPin | null): RelayPin | null {
  computerRunnerLeases().homeIs(pin ? `${pin.hubOrigin}\n${pin.hubKey}\n${pin.computerId}` : null);
  return pin;
}

/**
 * The run of refusals from the home's address that the home has not heard of
 * yet, counted on disk and reported in the next status (W6). Made on first use.
 */
export function homeRefusalRun(): HomeRefusalRun {
  refusalRun ??= new HomeRefusalRun(() => path.join(resolveDorkHome(), 'session-relay'));
  return refusalRun;
}

/**
 * Record a run of refusals from the home as DorkOS's own event, not the
 * owner's: the home caused it, and nobody here acted. Readable by the owner.
 * An agent computer with no owner of its own writes it for whoever runs the
 * machine, and its home hears of it in its next status instead
 * ({@link homeRefusalRun}).
 *
 * @param refusal - Which refusal.
 */
function recordHomeRefusal(refusal: RelayHomeRefusal): void {
  recordRelayHomeRefusal(refusal, {
    summary: REFUSAL_SUMMARY[refusal],
    ...(attachedNow()
      ? { visibility: 'admins' as const }
      : { visibility: 'participants' as const, participants: [relayOwnerActor().accountId] }),
  });
}

/**
 * A relay dialer on the live facts: the dialable pin, the owner check, the
 * computer key and the request server. Every way in (boot, a switch, resume,
 * `viewer_open`, a redial) reads these same facts.
 *
 * @param connect - Opens the socket; the real WebSocket by default.
 * @internal Exported for testing.
 */
export function createSessionRelayDialer(
  connect: RelayDialerDeps['connect'] = connectRelaySocket
): RelayDialer {
  return new RelayDialer({
    // Every way in reads the one gate (`dialer/relay-dial-gate.ts`).
    readPin: () => leasesFollowPin(dialablePin()),
    ownerExists: () => dialOwnerFact(),
    computerKey: () => computerSigningKey(),
    appVersion: SERVER_VERSION,
    server: new SessionRelayRequestServer(liveRelayDeps(() => wiring)),
    reads: new AgentComputerReadServer(liveReadDeps()),
    agents: agentSyncServer(),
    rules: computerRules(),
    leases: computerRunnerLeases(),
    kit: sessionRelayKitServer(),
    onLinkState: (state) => sessionRelayPresence().update(state),
    onDevice: (device) => {
      sessionRelayDevices().seen(device);
      sessionRelayPresence().deviceSeen(device.id);
    },
    onHomeProblem: (refusal) => recordHomeRefusal(refusal),
    // Only an agent computer's own link reports the run to its home.
    onRefusedDial: () => {
      if (attachedNow()) homeRefusalRun().note();
    },
    // The hub signed everyone out: re-key with this computer's own key.
    onRekeyNeeded: (status) => void rekeyWithHubOnce(status === 409 ? 'asked' : 'unknown-secret'),
    report: () => wiring?.report ?? null,
    connect,
  });
}

/** The kit runner the wiring handed over, read per call; none runs no tool. */
const liveKitRunner: KitRunner = {
  runs: (toolId) => wiring?.kit?.runner.runs(toolId) ?? false,
  call: (toolId, input, context, signal) => {
    const runner = wiring?.kit?.runner;
    if (!runner) throw new Error('The computer tools kit is not wired yet.');
    return runner.call(toolId, input, context, signal);
  },
};

let kitServer: KitServer | null = null;

/** This computer's kit server for the home's `kit.call`s (W13), made on first use. */
function sessionRelayKitServer(): KitServer {
  kitServer ??= new KitServer(
    liveKitRunner,
    (name) => wiring?.kit?.toolIdOf(name),
    // The agent's folder is this computer's own placement, never the home's (S8).
    (agentId) => agentSyncServer().placementOf(agentId)
  );
  return kitServer;
}

let dialer: RelayDialer | null = null;

/** This computer's relay dialer, made on first use. */
export function sessionRelayDialer(): RelayDialer {
  dialer ??= createSessionRelayDialer();
  return dialer;
}

/**
 * Keep an agent-computer pin connected (spec `space-computer-contract` §4.3):
 * at boot, and whenever the pin or a switch may have changed. A `computer` pin,
 * no pin, a paused pin, a switch off or no owner: nothing.
 */
export function keepSessionRelayUp(): void {
  sessionRelayDialer().keepUp();
}

/** Why the relay's last dial failed, or `null`; `null` when it never started. */
export function sessionRelayHomeProblem(): RelayHomeProblem | null {
  return dialer?.homeProblem ?? null;
}

/**
 * Close the relay, if it was ever started. At shutdown, when the pin is
 * removed, and when the owner pauses it.
 */
export function closeSessionRelay(): void {
  dialer?.close();
}

let stopWatching: (() => void) | null = null;

/**
 * Close a live relay the moment the person switches the experiment or Remote
 * Access off,
 * rather than at the next frame from the hub, and pause the link (under the
 * pin lock, if there is one), so switching it back on never dials again
 * without the owner's Resume and password. Called once at startup; a later
 * call replaces the earlier watch.
 *
 * @param onChange - Subscribe to config writes; the live config by default.
 * @param dorkHome - The data folder; the live one by default.
 */
export function watchSessionRelaySwitch(
  onChange: ConfigReader['onChange'] = (listener) => configReader().onChange(listener),
  dorkHome?: string
): void {
  stopWatching?.();
  stopWatching = onChange((change) => {
    // Neither switch reaches an agent computer's own link to its home: its
    // dial does not read them (spec `space-computer-contract` W6).
    if (attachedNow(dorkHome)) return;
    // Remote Access off ends the live relay too; the pin stays as it is, and no
    // dial happens until it is back on (DOR-3650).
    const remotePaths = change.paths.some(
      (p) => p === 'remoteAccess' || p.startsWith('remoteAccess.')
    );
    if (remotePaths && !remoteAccessOn()) closeSessionRelay();
    const relayPaths = change.paths.some(
      (p) => p === 'sessionRelay' || p.startsWith('sessionRelay.')
    );
    // Switched on: an agent-computer pin dials again, if every fact allows it.
    if (remotePaths || relayPaths) keepSessionRelayUp();
    if (!relayPaths || sessionRelayEnabled()) return;
    closeSessionRelay();
    void withRelayPinLock(async () => {
      const pin = readRelayPin(dorkHome);
      if (pin && !pin.paused) await updateRelayPin({ paused: true }, dorkHome);
    }).catch((error: unknown) => {
      logger.warn('[SessionRelay] Could not pause the link when switched off', {
        error: (error as Error).name,
      });
    });
  });
}

/** Whether the stored pin is an agent computer's own link to its home, on an agent computer. */
function attachedNow(dorkHome?: string): boolean {
  const pin = readRelayPin(dorkHome);
  return pin !== null && attachedToHome(pin, currentServerRole());
}

/**
 * Link this computer, as an agent computer, to a Mac home through a pipe, and
 * dial it at once, with no restart (spec `space-computer-contract` W6). The
 * ticket comes from the Mac on the exec channel's standard input.
 *
 * @param ticket - The code, the Mac's origin and key, and the pipe.
 * @param computerName - The name to link with.
 * @param deps - Seams for tests.
 * @internal Exported for testing.
 */
export async function linkAgentComputer(
  ticket: PipeLinkTicket,
  computerName: string,
  deps: Parameters<typeof linkOverPipe>[2] = {}
): Promise<LinkToHubResult> {
  const result = await withRelayPinLock(() => linkOverPipe(ticket, computerName, deps));
  if (result.ok) keepSessionRelayUp();
  return result;
}

/** Whether the relay connection is open right now; `false` when it never started. */
export function sessionRelayConnected(): boolean {
  return dialer?.connected ?? false;
}
