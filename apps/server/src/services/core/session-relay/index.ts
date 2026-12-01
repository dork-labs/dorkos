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
import { logger } from '../../../lib/logger.js';
import { auditTrail, recordAudit } from '../../audit/audit-trail.js';
import { notify } from '../../notifications/notification-service.js';
import { eventFanOut, type BroadcastAudience } from '../event-fan-out.js';
import { ownerOnlyAudience } from '../../../lib/caller-principal.js';
import { SERVER_VERSION } from '../../../lib/version.js';
import { personGate } from '../person-gate/person-gate.js';
import { configManager } from '../config-manager.js';
import {
  computerSigningKey,
  readRelayPin,
  updateRelayPin,
  withRelayPinLock,
  type RelayPin,
} from './pin-store.js';
import { liveRelayDeps, relayOwnerActor, type SessionRelayWiring } from './live-deps.js';
import { recordRelayAudit } from './relay-audit.js';
import { RelayDeviceStore, announceNewDevice } from './relay-devices.js';
import { RelayPresence } from './relay-presence.js';
import type { RelayHomeProblem, RelayHomeRefusal } from './dialer/relay-backoff.js';
import { RelayDialer } from './relay-dialer.js';
import type { RelayDialerDeps } from './dialer/relay-dialer-types.js';
import { connectRelaySocket } from './dialer/relay-socket.js';
import { SessionRelayRequestServer } from './relay-request-server.js';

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
  return configManager.get('sessionRelay')?.enabled === true;
}

/**
 * The pin the dialer may use: none while the experiment is off, Remote Access
 * is off, or the owner has paused the link, so the dialer's every check (at the dial and on each
 * viewer report) treats either as no pin.
 *
 * @param read - Reads the stored pin; the live file by default.
 */
export function dialablePin(read: () => RelayPin | null = () => readRelayPin()): RelayPin | null {
  // Remote Access off closes every way in from another device, this one too (DOR-3650).
  if (!sessionRelayEnabled() || !remoteAccessOn()) return null;
  const pin = read();
  return pin && !pin.paused ? pin : null;
}

let devices: RelayDeviceStore | null = null;

/**
 * The browsers that have used chat from the web here, made on first use. A
 * new one raises one `web.new_device` notification and one audit entry,
 * naming the hub's label for it and nothing it said.
 */
export function sessionRelayDevices(): RelayDeviceStore {
  devices ??= new RelayDeviceStore({
    onNewDevice: announceNewDevice({
      notify: (notice) => notify('web.new_device', notice),
      audit: (entry) => recordRelayAudit({ owner: relayOwnerActor, recordAudit }, entry),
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

/**
 * Record a run of refusals from the home as DorkOS's own event, not the
 * owner's: the home caused it, and nobody here acted. Readable by the owner.
 *
 * @param refusal - Which refusal.
 */
function recordHomeRefusal(refusal: RelayHomeRefusal): void {
  const system = auditTrail()?.accounts.system();
  recordAudit({
    ...(system ? { actor: system } : {}),
    source: { surface: 'relay' },
    action: 'relay.home.refused',
    operation: 'auth',
    outcome: 'refused',
    summary: REFUSAL_SUMMARY[refusal],
    error: refusal,
    target: null,
    visibility: 'participants',
    participants: [relayOwnerActor().accountId],
  });
}

/**
 * A relay dialer on the live facts: the dialable pin, the owner check, the
 * computer key and the request server. Every way in (boot, a switch, resume,
 * `viewer_open`, a redial) reads these same facts.
 *
 * @param connect - Opens the socket; the real WebSocket by default.
 */
export function createSessionRelayDialer(
  connect: RelayDialerDeps['connect'] = connectRelaySocket
): RelayDialer {
  return new RelayDialer({
    readPin: () => dialablePin(),
    // One source for "an owner exists for other devices to sign in as" (ADR rule 5).
    ownerExists: () => personGate().canExpose(),
    computerKey: () => computerSigningKey(),
    appVersion: SERVER_VERSION,
    server: new SessionRelayRequestServer(liveRelayDeps(() => wiring)),
    onLinkState: (state) => sessionRelayPresence().update(state),
    onDevice: (device) => {
      sessionRelayDevices().seen(device);
      sessionRelayPresence().deviceSeen(device.id);
    },
    onHomeProblem: (refusal) => recordHomeRefusal(refusal),
    report: () => wiring?.report ?? null,
    connect,
  });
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
  onChange: typeof configManager.onChange = (listener) => configManager.onChange(listener),
  dorkHome?: string
): void {
  stopWatching?.();
  stopWatching = onChange((change) => {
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

/** Whether the relay connection is open right now; `false` when it never started. */
export function sessionRelayConnected(): boolean {
  return dialer?.connected ?? false;
}
