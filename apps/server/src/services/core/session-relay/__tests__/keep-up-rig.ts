/**
 * A computer's dialer against its real home connection, over the in-memory
 * socket pair, with the real channel cryptography (spec
 * `space-computer-contract` step W4). Each dial meets whatever the home is set
 * to be at that moment: up, unreachable, an HTTP refusal, a server that signs
 * with another key, or one that never answers. Timers are the caller's fakes.
 */
import { generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { vi } from 'vitest';
import { Wire } from '@dorkos/test-utils/relay-socket-pair';
import { fakeComputer, fakeHome } from '@dorkos/test-utils/wire-conformance';
import { SESSION_RELAY_FEATURES } from '@dorkos/shared/session-relay';
import { HubComputerConnection } from '../../hub-relay/computer-connection.js';
import { LinkedComputerSchema } from '../../hub-relay/computer-store.js';
import { recordedConnection } from '../../hub-relay/relay-endpoint.js';
import { pinnableKey } from '../channel.js';
import { RELAY_HUB_COMPUTER_LINK, type RelayPin } from '../pin-store.js';
import { RelayDialer } from '../relay-dialer.js';
import type { RelayHomeRefusal } from '../dialer/relay-backoff.js';

/** A date far enough ahead that a `viewer_open` never expires in a test. */
export const LATER = '2099-01-01T00:00:00.000Z';
const ORIGIN = 'https://home.example.test';
const hubKey = generateKeyPairSync('ed25519').privateKey;
const computerKey: KeyObject = generateKeyPairSync('ed25519').privateKey;
const strangerKey = generateKeyPairSync('ed25519').privateKey;

type Role = RelayPin['role'];

/**
 * What the home is when the next dial reaches it: `up`; `down` (the address
 * refuses the connection); an HTTP status the upgrade is answered with;
 * `forged` (it signs with a key the computer never pinned); `refused-version`
 * (it signs a refusal naming a newer relay version); or `mute` (it takes the
 * connection and never answers).
 */
export type HomeMode =
  'up' | 'down' | 'forged' | 'refused-version' | 'mute' | 401 | 404 | 409 | 503;

/** A pin as `role`, paused or not. */
export const pinAs = (role: Role, paused = false): RelayPin => ({
  ...RELAY_HUB_COMPUTER_LINK,
  role,
  computerId: 'computer-1',
  hubOrigin: ORIGIN,
  hubKey: pinnableKey(hubKey),
  relaySecret: randomBytes(32).toString('base64url'),
  pinnedAt: '2026-11-30T00:00:00.000Z',
  computerName: 'Build box',
  level: 'chat',
  paused,
});

/** The home's record of the computer, as `role`. */
const recordAs = (role: Role) =>
  LinkedComputerSchema.parse({
    v: 2,
    role,
    linkedVia: 'https',
    computerId: 'computer-1',
    secretHash: randomBytes(32).toString('base64url'),
    computerKey: pinnableKey(computerKey),
    linkedAt: '2026-11-30T00:00:00.000Z',
  });

/** What a rig starts with. */
export interface RigOptions {
  /** The pin's role; `agent-computer` by default. */
  role?: Role;
  /** The pin as the dialer reads it, each time; the role's pin by default. */
  readPin?: () => RelayPin | null;
  /** Whether an owner exists, each time; yes by default. */
  ownerExists?: () => boolean;
  /** The jitter's random source; `Math.random` by default. */
  random?: () => number;
}

/** A dialer and the home it dials. */
export function rig(options: RigOptions = {}) {
  const role = options.role ?? 'agent-computer';
  const pin = pinAs(role);
  let mode: HomeMode = 'up';
  let wire = new Wire();
  let home: HubComputerConnection | null = null;
  const dials: number[] = [];
  const refusals: RelayHomeRefusal[] = [];
  const refusedDials = { count: 0 };
  const rekeysAsked: number[] = [];
  const connect = () => {
    dials.push(Date.now());
    wire = new Wire();
    const pair = wire;
    home = null;
    if (typeof mode === 'number') {
      const status = mode;
      pair.queue.push(() => {
        pair.computer.fire('refused', status);
        pair.computer.fire('error', new Error(`Unexpected server response: ${status}`));
        pair.computer.lose();
      });
    } else if (mode === 'down') {
      pair.queue.push(() => {
        pair.computer.fire('error', new Error('connect ECONNREFUSED'));
        pair.computer.lose();
      });
    } else {
      if (mode !== 'mute') {
        const key = mode === 'forged' ? strangerKey : hubKey;
        home = new HubComputerConnection({
          socket: pair.hub,
          signer: { sign: (data) => sign(null, data, key), origin: ORIGIN },
          ...recordedConnection(recordAs(role), () => true),
          calls: fakeHome([]),
          ...(mode === 'refused-version' ? { versions: { min: 2, max: 2 } } : {}),
        });
      }
      pair.queue.push(() => pair.computer.fire('open'));
    }
    // Delivered as soon as the dial returns: 1 ms later on the faked clock, which
    // runs a timer set inside another timer no sooner than that.
    setTimeout(() => pair.pump(), 0);
    return pair.computer;
  };
  const dialer = new RelayDialer({
    readPin: options.readPin ?? (() => pin),
    ownerExists: options.ownerExists ?? (() => true),
    computerKey: () => computerKey,
    appVersion: '0.144.0',
    server: fakeComputer([...SESSION_RELAY_FEATURES]),
    connect,
    ...(options.random ? { random: options.random } : {}),
    onHomeProblem: (refusal) => refusals.push(refusal),
    onRefusedDial: () => (refusedDials.count += 1),
    onRekeyNeeded: (status) => void rekeysAsked.push(status),
  });
  return {
    dialer,
    pin,
    /** When each dial began. */
    dials,
    /** Each refusal the dialer named, once per run. */
    refusals,
    /** How many dials the home's address refused, each one counted (W6). */
    refusedDials,
    /** The status of each refused dial the dialer asked to re-key on. */
    rekeysAsked,
    /** What the home is from the next dial on. */
    set home(next: HomeMode) {
      mode = next;
    },
    /** The home's end of the latest connection, if it made one. */
    get homeEnd(): HubComputerConnection | null {
      return home;
    },
    /** The latest socket pair. */
    get wire(): Wire {
      return wire;
    },
    /** Deliver every frame in flight. */
    pump: () => wire.pump(),
    /** Let `ms` pass, delivering frames as it goes unless `quiet`. */
    wait(ms: number, quiet = false): void {
      for (let left = ms; left > 0; left -= 1_000) {
        vi.advanceTimersByTime(Math.min(left, 1_000));
        if (!quiet) wire.pump();
      }
    },
    /** Waits between consecutive dials, from index `from` on. */
    gaps(from = 0): number[] {
      return dials.slice(from + 1).map((at, i) => at - dials[from + i]!);
    },
  };
}
