/**
 * The one gate every dial of this computer's relay reads (spec
 * `space-computer-contract` §4.3 and §16's W6 row; Security's C1): boot, a
 * switch, a resume, `viewer_open`, every redial, and the check on each frame
 * from the home.
 *
 * **An agent computer with no owner of its own** dials on a fact of its own:
 * its pin says `agent-computer` (a role the home signed at link time) and this
 * server's own role is `agent-computer` (fixed for the process). Then an
 * unpaused pin is enough. For it, this gate never reads the experiment, Remote
 * Access or the owner check: it never turns either switch on, never relaxes
 * `canExpose()` (which stays false on an agent computer, so its tunnel, a
 * non-loopback bind and the network still refuse), and reads nothing the home's
 * config view could carry. It reads the pin and the role, and writes nothing.
 *
 * **Every other pin** keeps today's three gates: the `sessionRelay.enabled`
 * experiment, Remote Access and an owner account.
 *
 * @module services/core/session-relay/dialer/relay-dial-gate
 */
import type { ServerRole } from '../../../../lib/server-role.js';
import type { RelayPin } from '../pin-store.js';
import type { RelayDialerDeps } from './relay-dialer-types.js';

/** What the gate reads. Each is read only when the answer needs it. */
export interface RelayDialFacts {
  /** The stored pin, or `null`. */
  readPin(): RelayPin | null;
  /** This server's role, fixed for the process. */
  serverRole(): ServerRole;
  /** Whether `sessionRelay.enabled` is on. */
  experimentOn(): boolean;
  /** Whether Remote Access is on. */
  remoteAccessOn(): boolean;
  /** Whether an owner account exists for other devices to sign in as (`canExpose()`). */
  exposureAllowed(): boolean;
}

/** What the gate came to: the pin to dial, and whether the owner fact holds. */
export interface RelayDialGate {
  /** The pin the dialer may use, or `null`. */
  pin: RelayPin | null;
  /** Whether the dial may go on past the pin: an owner, or the agent computer's own fact. */
  ownerOk: boolean;
}

/**
 * Whether a pin is an agent computer's own link to its home, on an agent
 * computer: the fact that lets one with no owner of its own dial.
 *
 * @param pin - The stored pin.
 * @param role - This server's role.
 */
export function attachedToHome(pin: RelayPin, role: ServerRole): boolean {
  return pin.role === 'agent-computer' && role === 'agent-computer';
}

/**
 * Decide whether this computer may dial now.
 *
 * @param facts - What it reads.
 */
export function relayDialGate(facts: RelayDialFacts): RelayDialGate {
  const pin = facts.readPin();
  if (!pin || pin.paused) return { pin: null, ownerOk: false };
  if (attachedToHome(pin, facts.serverRole())) return { pin, ownerOk: true };
  // Remote Access off closes every way in from another device, this one too (DOR-3650).
  if (!facts.experimentOn() || !facts.remoteAccessOn()) return { pin: null, ownerOk: false };
  return { pin, ownerOk: facts.exposureAllowed() };
}

/**
 * The dialer's two reads of the gate, on facts read each time: the pin to
 * dial, and whether the owner fact holds. The one place a dialer's owner
 * check is made, for the full server's dialer and the computer entry's alike.
 *
 * @param facts - What the gate reads, made fresh for each read.
 */
export function gatedDial(
  facts: () => RelayDialFacts
): Pick<RelayDialerDeps, 'readPin' | 'ownerExists'> {
  return {
    readPin: () => relayDialGate(facts()).pin,
    ownerExists: () => relayDialGate(facts()).ownerOk,
  };
}
