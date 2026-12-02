/**
 * Reads have room of their own on the home's connection to a computer (spec
 * `space-computer-contract` §6.2, step W8; review S5): with every stream place
 * taken, a read still opens, and with every read place taken, a stream still
 * does. The real connection and channel cryptography over the socket pair.
 */
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  SESSION_RELAY_FEATURES,
  SESSION_RELAY_MAX_OPEN_STREAMS,
  type RelayError,
} from '@dorkos/shared/session-relay';
import { REMOTE_MAX_OPEN_READS, SERVED_READ_FEATURES } from '@dorkos/shared/wire/reads';
import { Wire } from '@dorkos/test-utils/relay-socket-pair';
import { pinnableKey } from '../../../session-relay/channel.js';
import { HubComputerConnection } from '../../computer-connection.js';
import { HomeComputers } from '../../computer-status/home-computers.js';
import { HubRelayRegistry } from '../../hub-relay-registry.js';
import { rawComputerOn } from '../../__tests__/raw-computer.js';

const ORIGIN = 'https://home.example.test';
const CHAT = '3f1c2b7a-8d4e-4f6a-9b0c-1d2e3f4a5b6c';
const hubKey = generateKeyPairSync('ed25519').privateKey;
const computerKey: KeyObject = generateKeyPairSync('ed25519').privateKey;
const FEATURES = [...SESSION_RELAY_FEATURES, ...SERVED_READ_FEATURES];

/** An agent computer's connection, the reads agreed, its computer never answering. */
function connected() {
  const wire = new Wire();
  const home = new HomeComputers(new HubRelayRegistry(() => Date.now()), {
    steady: () => Date.now(),
    wall: () => Date.now(),
  });
  const hub = new HubComputerConnection({
    socket: wire.hub,
    computer: { computerId: 'computer-1', computerKey: pinnableKey(computerKey) },
    signer: { sign: (data) => sign(null, data, hubKey), origin: ORIGIN },
    role: 'agent-computer',
    agentComputers: () => true,
    home,
    calls: { features: SERVED_READ_FEATURES, serve: () => Promise.resolve({}) },
  });
  rawComputerOn(wire.computer, FEATURES, {
    computerId: 'computer-1',
    hubOrigin: ORIGIN,
    hubKey: pinnableKey(hubKey),
    computerKey,
  });
  wire.pump();
  return hub;
}

/** How a stream opened: whether it was refused at once, and why. */
async function opened(open: (onEnd: (error?: RelayError) => void) => void): Promise<string> {
  let refused: RelayError | undefined;
  open((error) => (refused = error));
  await Promise.resolve();
  return refused?.code ?? 'open';
}

describe('reads have room of their own (S5)', () => {
  it('opens every read with every stream place taken, and refuses one past either', async () => {
    const hub = connected();
    expect(hub.agreedFeatures).toContain('session.snapshot');
    const streams = SESSION_RELAY_MAX_OPEN_STREAMS - REMOTE_MAX_OPEN_READS;
    for (let n = 0; n < streams; n += 1) {
      expect(await opened((end) => hub.openStream(CHAT, undefined, () => undefined, end))).toBe(
        'open'
      );
    }
    expect(await opened((end) => hub.openStream(CHAT, undefined, () => undefined, end))).toBe(
      'rate_limited'
    );

    const read = (end: (error?: RelayError) => void) =>
      hub.openRead({ op: 'session.etag', runtime: 'test', sessionId: CHAT }, () => undefined, end);
    for (let n = 0; n < REMOTE_MAX_OPEN_READS; n += 1) expect(await opened(read)).toBe('open');
    expect(await opened(read)).toBe('rate_limited');
    hub.close();
  });
});
