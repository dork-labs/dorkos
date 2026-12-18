/**
 * @vitest-environment node
 *
 * A repeated tool call over the real channel (spec `space-computer-contract`
 * §5.3, D2; step W12), between the REAL home end and a raw computer that runs
 * the real handshake and reports its boot: a repeat of a call still running
 * joins it, so its tool runs once and both get the same answer.
 */
import { generateKeyPairSync, sign } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_RELAY_FEATURES } from '@dorkos/shared/session-relay';
import type { RelayCall } from '@dorkos/shared/session-relay-agent-computer';
import { Wire } from '@dorkos/test-utils/relay-socket-pair';
import { pinnableKey } from '../../session-relay/channel.js';
import type { HomeCallServer } from '../agent-computer-hello.js';
import { HubComputerConnection } from '../computer-connection.js';
import { HomeComputers } from '../computer-status/home-computers.js';
import { HubRelayRegistry } from '../hub-relay-registry.js';
import { rawComputerOn } from './raw-computer.js';

const ORIGIN = 'https://home.example.test';
const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YM9J';
const CALL: RelayCall = {
  op: 'tools.call',
  agentId: BOOT,
  sessionId: '3f1c2b7a-8d4e-4f6a-9b0c-1d2e3f4a5b6c',
  tool: 'mesh_list',
  input: {},
};
const FEATURES = ['tools.call', 'computer.status', 'computer.status.runs'] as const;
const hubKey = generateKeyPairSync('ed25519').privateKey;
const computerKey = generateKeyPairSync('ed25519').privateKey;

/** Deliver what was sent, letting calls be admitted and answered between rounds. */
async function flush(wire: Wire): Promise<void> {
  for (let round = 0; round < 200; round += 1) {
    wire.pump();
    await Promise.resolve();
  }
}

/** A live agent computer that named its boot, over a home whose tool waits for `release`. */
async function liveComputer() {
  const served: RelayCall[] = [];
  let release: (body: unknown) => void = () => undefined;
  const calls: HomeCallServer = {
    features: FEATURES,
    serve: (call) => {
      served.push(call);
      return new Promise((resolve) => (release = resolve));
    },
  };
  const home = new HomeComputers(new HubRelayRegistry(() => Date.now()), {
    steady: () => Date.now(),
    wall: () => Date.now(),
  });
  const wire = new Wire();
  new HubComputerConnection({
    socket: wire.hub,
    computer: { computerId: 'computer-1', computerKey: pinnableKey(computerKey) },
    signer: { sign: (data) => sign(null, data, hubKey), origin: ORIGIN },
    home,
    role: 'agent-computer',
    agentComputers: () => true,
    calls,
    onOpen: (opened) => home.registry.proved(opened),
  });
  const { received, send } = rawComputerOn(
    wire.computer,
    [...SESSION_RELAY_FEATURES, ...FEATURES],
    { computerId: 'computer-1', hubOrigin: ORIGIN, hubKey: pinnableKey(hubKey), computerKey }
  );
  wire.pump();
  const runs = {
    bootId: BOOT,
    bootKey: 'K'.repeat(43),
    held: [],
    owed: [],
    owedMore: false,
    chats: [],
    facts: [],
    factsMore: false,
    asks: [],
    runtimes: [],
    outboxFull: false,
  };
  send({ type: 'call', id: BOOT, call: { op: 'computer.status', runs } });
  await flush(wire);
  const results = (id: string) =>
    received.filter((frame) => frame.type === 'call.result' && frame.id === id);
  return { wire, send, served, results, release: (body: unknown) => release(body) };
}

describe('a repeated tool call', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('joins the running call: its tool runs once, and each copy gets the same answer', async () => {
    const computer = await liveComputer();
    computer.send({ type: 'call', id: 'c1', call: CALL });
    await flush(computer.wire);
    // Sent again while it runs, as after a dropped connection.
    computer.send({ type: 'call', id: 'c1', call: CALL });
    await flush(computer.wire);
    expect(computer.served).toHaveLength(1);
    computer.release({ ok: true, output: 'listed' });
    await flush(computer.wire);
    expect(computer.results('c1')).toEqual([
      expect.objectContaining({ ok: true, body: { ok: true, output: 'listed' } }),
      expect.objectContaining({ ok: true, body: { ok: true, output: 'listed' } }),
    ]);
  });
});
