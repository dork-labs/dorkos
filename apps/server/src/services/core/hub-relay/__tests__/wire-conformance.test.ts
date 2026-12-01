/**
 * @vitest-environment node
 *
 * The wire conformance suite (spec `space-computer-contract` §12, step W3) on
 * this server's real pieces: in process, the home's `AgentComputerLink` and
 * the computer's `HubFeatureLink` joined with no channel; over the wire, the
 * real `HubComputerConnection` and `RelayDialer` with the real channel
 * cryptography. `@dorkos/test-utils` holds the cases and the runners; this
 * file only hands them the parts, since that package never imports the server.
 *
 * The home's connection takes what the computer is from the home's record
 * through the endpoint's own `recordedConnection` (step W2), and the dialer
 * from its pin, so the identity cases run the production path.
 */
import { generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import {
  wireConformance,
  type WireIdentity,
  type WireParts,
  type WireRole,
} from '@dorkos/test-utils/wire-conformance';
import { pinnableKey } from '../../session-relay/channel.js';
import { RelayDialer } from '../../session-relay/relay-dialer.js';
import { RELAY_HUB_COMPUTER_LINK, type RelayPin } from '../../session-relay/pin-store.js';
import { HubFeatureLink } from '../../session-relay/wire-clients/hub-features.js';
import { AgentComputerLink } from '../agent-computer-hello.js';
import { HubComputerConnection } from '../computer-connection.js';
import { LinkedComputerSchema } from '../computer-store.js';
import { recordedConnection } from '../relay-endpoint.js';
import { rawComputerOn } from './raw-computer.js';

const ORIGIN = 'https://home.example.test';
const LATER = '2099-01-01T00:00:00.000Z';
const hubKey = generateKeyPairSync('ed25519').privateKey;
const computerKey: KeyObject = generateKeyPairSync('ed25519').privateKey;
/** A key neither end pinned: what a forged end proves itself with (H7). */
const strangerKey: KeyObject = generateKeyPairSync('ed25519').privateKey;
/** The experiment is on: only the home's record decides. */
const EXPERIMENT_ON = () => true;

/** The computer's pin, linked as `role`. */
const pinAs = (role: WireRole): RelayPin => ({
  ...RELAY_HUB_COMPUTER_LINK,
  role,
  computerId: 'computer-1',
  hubOrigin: ORIGIN,
  hubKey: pinnableKey(hubKey),
  relaySecret: randomBytes(32).toString('base64url'),
  pinnedAt: '2026-11-28T00:00:00.000Z',
  computerName: 'Build box',
  level: 'chat',
  paused: false,
});

/** The home's stored record of the computer, as `role`. */
const recordAs = (role: WireRole) =>
  LinkedComputerSchema.parse({
    v: 2,
    role,
    linkedVia: 'https',
    computerId: 'computer-1',
    secretHash: randomBytes(32).toString('base64url'),
    computerKey: pinnableKey(computerKey),
    linkedAt: '2026-11-28T00:00:00.000Z',
  });

/** The key each end proves itself with. */
const keysOf = (identity: WireIdentity) => ({
  home: identity.forged === 'home' ? strangerKey : hubKey,
  computer: identity.forged === 'computer' ? strangerKey : computerKey,
});

const parts: WireParts = {
  inProcess: {
    homeLink: (hello, home, send, now, role) =>
      AgentComputerLink.open(
        { ...recordedConnection(recordAs(role), EXPERIMENT_ON), calls: home, now },
        hello,
        send
      ),
    computerLink: (named, role) => new HubFeatureLink(named, role),
  },
  overWire: {
    home: (socket, home, now, identity) => {
      const key = keysOf(identity).home;
      return new HubComputerConnection({
        socket,
        signer: { sign: (data) => sign(null, data, key), origin: ORIGIN },
        ...recordedConnection(recordAs(identity.homeRole), EXPERIMENT_ON),
        calls: home,
        now,
      });
    },
    computer: (connect, server, now, identity) => {
      const pin = pinAs(identity.pinRole);
      const dialer = new RelayDialer({
        readPin: () => pin,
        ownerExists: () => true,
        computerKey: () => keysOf(identity).computer,
        appVersion: '0.143.0',
        server,
        connect,
        now,
      });
      return {
        get connected() {
          return dialer.connected;
        },
        get agreedFeatures() {
          return dialer.agreedFeatures;
        },
        call: (call) => dialer.call(call),
        open: () => void dialer.onViewerOpen(LATER),
        boot: () => dialer.keepUp(),
        close: () => dialer.close(),
      };
    },
    rawComputer: (socket, features, identity) =>
      rawComputerOn(socket, features, {
        computerId: 'computer-1',
        hubOrigin: ORIGIN,
        hubKey: pinnableKey(hubKey),
        computerKey: keysOf(identity).computer,
      }),
  },
};

wireConformance(parts);
