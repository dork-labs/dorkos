/**
 * The computer entry with its home over the wire (spec `space-computer-contract`
 * §7, step W20 S1): the real entry, dialled to a real home end
 * (`HubComputerConnection`, `HomeComputers`) over the in-memory socket pair.
 *
 * - "boots and reports": the home hears this boot's first status.
 * - A fact is owed until the home answers it, and an ask goes only to a home
 *   that answered.
 * - An entry with no pin starts, serves health and dials nothing (ruling 13).
 * - E6 over the wire (Security C9, W20 Should 2): whatever `DORKOS_HOST` says,
 *   every listener is on `127.0.0.1`, and what goes out is the dial and the
 *   re-key, both to the pin's origin.
 * - The home gives it no turn yet: it is away, or not ready, and what it still
 *   lacks is listed here (W18, W20 S1).
 * - It takes the runner leases its home grants, and one that ends here ends the
 *   agent's chats (W18).
 * - The entry's database writes with `synchronous = FULL` (ruling 5).
 */
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Server } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ulid } from 'ulidx';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import type { AskRequest } from '@dorkos/shared/computer-asks';
import type { RelayCall } from '@dorkos/shared/session-relay-agent-computer';
import { spaceTurns } from '@dorkos/shared/space-turn-port';
import { REMOTE_COMPUTER_MIN_FEATURES } from '@dorkos/shared/wire/features';
import { chatBirthSources, reserveCarriedStarter } from '@dorkos/shared/turn-start-hooks';
import { Wire } from '@dorkos/test-utils/relay-socket-pair';
import { env } from '../env.js';
import { openComputerDb, startComputer, type ComputerEntry } from '../computer-entry.js';
import { AgentSyncServer } from '../services/core/session-relay/agent-sync/agent-sync-server.js';
import { remoteComputerWait } from '../services/runs/remote-runs/remote-admission.js';
import { pinnableKey } from '../services/core/session-relay/channel.js';
import {
  RELAY_HUB_COMPUTER_LINK,
  clearRelayPin,
  computerSigningKey,
  writeRelayPin,
  type RelayPin,
} from '../services/core/session-relay/pin-store.js';
import { HubComputerConnection } from '../services/core/hub-relay/computer-connection.js';
import { HomeComputers } from '../services/core/hub-relay/computer-status/home-computers.js';
import { HubRelayRegistry } from '../services/core/hub-relay/hub-relay-registry.js';
import { runtimeRegistry } from '../services/core/runtime-registry.js';
import { runtimeAsks } from '../services/runtimes/computer-asks.js';
import { getSessionEventStore } from '../services/session/session-state-projector.js';
import { turnFacts } from '../services/session/turn-port/facts.js';
import { turnStartOf } from '../services/core/hub-relay/__tests__/wire-turns-parts.js';
import type { HomeCallServer } from '../services/core/hub-relay/agent-computer-hello.js';

const ORIGIN = 'https://home.example.test';
const OTHER_ORIGIN = 'https://other.example.test';
const COMPUTER_ID = 'computer-tide';
const hubKey = generateKeyPairSync('ed25519').privateKey;
const ASK: AskRequest = {
  kind: 'folder_allows',
  request: {
    agentId: 'tide-reader',
    agentName: 'Tide reader',
    home: '/tides',
    rules: ['Bash(ls)'],
  },
};

let root: string;
let dorkHome: string;
const saved = { DORKOS_HOST: env.DORKOS_HOST, DORKOS_BOUNDARY: env.DORKOS_BOUNDARY };
const mutableEnv = env as { -readonly [K in keyof typeof env]: (typeof env)[K] };
const running: ComputerEntry[] = [];

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'computer-entry-')));
  dorkHome = join(root, 'dork');
  mkdirSync(dorkHome, { recursive: true });
  vi.stubEnv('HOME', join(root, 'home'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, 'home', '.claude'));
  mutableEnv.DORKOS_BOUNDARY = root;
});

afterEach(async () => {
  for (const entry of running.splice(0)) await entry.stop();
  vi.useRealTimers();
  Object.assign(mutableEnv, saved);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

/** Link this data folder to the home, as an agent computer. */
async function pinToHome(
  role: RelayPin['role'] = 'agent-computer',
  hubOrigin = ORIGIN
): Promise<void> {
  await writeRelayPin({ ...pinFor(role), hubOrigin }, dorkHome);
}

/** A pin for the home, or for another one by its key. */
function pinFor(role: RelayPin['role'], homeKey = pinnableKey(hubKey)): RelayPin {
  return {
    ...RELAY_HUB_COMPUTER_LINK,
    role,
    computerId: COMPUTER_ID,
    hubOrigin: ORIGIN,
    hubKey: homeKey,
    relaySecret: randomBytes(32).toString('base64url'),
    pinnedAt: '2026-12-24T09:00:00.000Z',
    computerName: 'Tide box',
    level: 'chat',
    paused: false,
  };
}

/** The home's end: its state, and every dial the computer made. */
function homeEnd() {
  const registry = new HubRelayRegistry(() => Date.now());
  const homes = new HomeComputers(registry, { steady: () => Date.now(), wall: () => Date.now() });
  const served: RelayCall[] = [];
  const calls: HomeCallServer = {
    features: ['computer.status', 'computer.status.runs', 'run.fact', 'asks.raise', 'runner.lease'],
    serve: async (call) => {
      served.push(call);
      return call.op === 'asks.raise' ? { outcome: 'denied' } : { ok: true };
    },
  };
  const dials: { url: string; wire: Wire }[] = [];
  const connect = (url: string) => {
    const wire = new Wire();
    new HubComputerConnection({
      socket: wire.hub,
      computer: { computerId: COMPUTER_ID, computerKey: pinnableKey(computerSigningKey(dorkHome)) },
      signer: { sign: (data) => sign(null, data, hubKey), origin: ORIGIN },
      home: homes,
      role: 'agent-computer',
      agentComputers: () => true,
      calls,
      onOpen: (opened) => registry.proved(opened),
    });
    dials.push({ url, wire });
    queueMicrotask(() => wire.computer.fire('open'));
    return wire.computer;
  };
  return { homes, dials, served, connect };
}

/** Pump every wire until `done` holds, or give up. */
async function pumpUntil(wires: () => Wire[], done: () => boolean): Promise<boolean> {
  for (let round = 0; round < 400 && !done(); round += 1) {
    for (const wire of wires()) wire.pump();
    await new Promise((resolve) => setImmediate(resolve));
  }
  return done();
}

/** Every listening server this process holds. */
function listening(): Server[] {
  const handles = (process as unknown as { _getActiveHandles(): unknown[] })._getActiveHandles();
  return handles.filter((h): h is Server => h instanceof Server && h.listening);
}

/** Start the entry with its home over the wire. */
async function startWired(
  connect: ReturnType<typeof homeEnd>['connect'],
  runtimes: FakeAgentRuntime[] = []
): Promise<ComputerEntry> {
  const entry = await startComputer({
    home: 'wire',
    wire: { connect },
    dorkHome,
    port: 0,
    runtimes,
    onRefused: 'throw',
  });
  running.push(entry);
  return entry;
}

describe('the computer entry over the wire', () => {
  it('boots and reports: the home hears this boot’s first status', async () => {
    await pinToHome();
    const home = homeEnd();
    await startWired(home.connect);
    const heard = await pumpUntil(
      () => home.dials.map((dial) => dial.wire),
      () => home.homes.reports.latest(COMPUTER_ID) !== null
    );
    expect(heard).toBe(true);
    const report = home.homes.reports.latest(COMPUTER_ID)!;
    expect(report.runs.bootId).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/u);
    expect(report.runs).toMatchObject({ owed: [], outboxFull: false, runtimes: [] });
    expect(home.dials).toHaveLength(1);
  });

  it('owes the home a fact made before it answered, then sends it and lets it go', async () => {
    await pinToHome();
    const home = homeEnd();
    await startWired(home.connect);
    const runId = ulid();
    turnFacts()!.report({ kind: 'ended', runId, ending: 'completed' });
    const wires = () => home.dials.map((dial) => dial.wire);
    await pumpUntil(wires, () => home.served.length > 0);
    const { runs } = home.homes.reports.latest(COMPUTER_ID)!;
    expect(runs.owed).toEqual([runId]);
    expect(home.served).toEqual([
      expect.objectContaining({
        op: 'run.fact',
        bootId: runs.bootId,
        fact: { kind: 'ended', runId, ending: 'completed' },
      }),
    ]);
  });

  it('dials no other home from its data folder, and sends its own home what it still owes', async () => {
    await pinToHome();
    const runId = ulid();
    const first = await startWired(homeEnd().connect);
    turnFacts()!.report({ kind: 'ended', runId, ending: 'completed' });
    await first.stop();
    clearRelayPin(dorkHome);
    const other = pinFor('agent-computer', randomBytes(32).toString('base64url'));
    await expect(writeRelayPin(other, dorkHome)).rejects.toThrow('another DorkOS');
    writeFileSync(join(dorkHome, 'session-relay', 'pin.json'), JSON.stringify(other));

    const away = homeEnd();
    const second = await startWired(away.connect);
    await pumpUntil(
      () => [],
      () => false
    );
    expect(away.dials).toEqual([]);
    await second.stop();

    await pinToHome();
    const home = homeEnd();
    await startWired(home.connect);
    await pumpUntil(
      () => home.dials.map((dial) => dial.wire),
      () => home.served.length > 0
    );
    expect(home.served).toEqual([
      expect.objectContaining({ op: 'run.fact', fact: expect.objectContaining({ runId }) }),
    ]);
  });

  it('asks nobody until the home answered, then only the home', async () => {
    await pinToHome();
    const home = homeEnd();
    await startWired(home.connect);
    expect(await runtimeAsks().raise(ASK)).toEqual({ outcome: 'unwired' });
    const wires = () => home.dials.map((dial) => dial.wire);
    await pumpUntil(wires, () => home.homes.reports.latest(COMPUTER_ID) !== null);
    // The home heard the status; one more round brings its answer back.
    await pumpUntil(wires, () => false);
    let answer: unknown;
    void runtimeAsks()
      .raise(ASK)
      .then((given) => (answer = given));
    await pumpUntil(wires, () => answer !== undefined);
    expect(answer).toEqual({ outcome: 'denied' });
    expect(home.served.map((call) => call.op)).toEqual(['asks.raise']);
  });

  it('holds an ask across a reconnect until the home answers its status, then sends it once', async () => {
    // The redial and the ask's next look are timers; the test moves them.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await pinToHome();
    const home = homeEnd();
    await startWired(home.connect);
    const wires = () => home.dials.map((dial) => dial.wire);
    const latest = () => home.homes.reports.latest(COMPUTER_ID);
    await pumpUntil(wires, () => latest() !== null);
    await pumpUntil(wires, () => false);
    let answer: unknown;
    void runtimeAsks()
      .raise(ASK)
      .then((given) => (answer = given));
    // The link drops with the ask still in flight: the home never hears it.
    home.dials[0].wire.drop();
    const before = latest();
    for (let look = 0; look < 40 && home.dials.length < 2; look += 1)
      await vi.advanceTimersByTimeAsync(100);
    expect(home.dials).toHaveLength(2);

    // One frame at a time, with time for the ask to look again after each,
    // up to the home hearing the status: its answer is still in flight.
    const { wire } = home.dials[1];
    let held = 0;
    for (; held < 40 && latest() === before; held += 1) {
      wire.queue.shift()?.();
      await vi.advanceTimersByTimeAsync(1_000);
      await new Promise((resolve) => setImmediate(resolve));
      expect({ answer, served: home.served }).toEqual({ answer: undefined, served: [] });
    }
    expect(latest()).not.toBe(before);
    expect(wire.queue.length).toBeGreaterThan(0);

    for (let look = 0; look < 40 && answer === undefined; look += 1) {
      wire.pump();
      await vi.advanceTimersByTimeAsync(100);
      await new Promise((resolve) => setImmediate(resolve));
    }
    await vi.advanceTimersByTimeAsync(3_000);
    await pumpUntil(wires, () => false);
    expect(answer).toEqual({ outcome: 'denied' });
    expect(home.served.map((call) => call.op)).toEqual(['asks.raise']);
  });

  it('starts no turn yet, and keeps each chat’s log in its own database', async () => {
    const runtime = new FakeAgentRuntime('test-mode');
    runtime.getInternalSessionId.mockReturnValue(undefined);
    const entry = await startWired(homeEnd().connect, [runtime]);
    // The turn port, then a send and a command straight to the runtime the entry registered.
    const { run } = turnStartOf(ulid());
    await expect(entry.turns.start({ ...run, cwd: root })).resolves.toHaveProperty('refused');
    const registered = runtimeRegistry.get('test-mode');
    const opts = { runId: ulid(), cwd: root };
    const read = async (stream: AsyncIterable<unknown>) => {
      for await (const _event of stream);
    };
    await expect(read(registered.sendMessage('chat-1', 'Look', opts))).rejects.toThrow();
    await expect(
      read(registered.executeCommandIntent!('chat-1', 'compact', opts))
    ).rejects.toThrow();
    expect(runtime.sendMessage).not.toHaveBeenCalled();
    expect(runtime.executeCommandIntent).not.toHaveBeenCalled();
    expect(() => spaceTurns().withinRules('chat-1', { runId: ulid() })).toThrow(/could not check/u);
    expect(spaceTurns().preGateRefusal('rooms.post', {}, {})).toMatch(/did not run/u);
    expect(() => chatBirthSources().agent({}, 'tide-reader')).toThrow('No turn starts');
    expect(() => reserveCarriedStarter({ sessionId: 'b', parentSessionId: 'a' })).toThrow(
      'No turn starts'
    );
    expect(getSessionEventStore()).toBeDefined();
    await entry.stop();
    running.length = 0;
    expect(getSessionEventStore()).toBeUndefined();
  });

  it('starts with no pin, serves health and dials nothing', async () => {
    const home = homeEnd();
    const entry = await startWired(home.connect);
    expect((await fetch(entry.healthUrl)).status).toBe(200);
    await pumpUntil(
      () => [],
      () => false
    );
    expect(home.dials).toEqual([]);
  });

  it('counts a pin that is not an agent computer’s own as no pin', async () => {
    await pinToHome('computer');
    const home = homeEnd();
    await startWired(home.connect);
    await pumpUntil(
      () => [],
      () => false
    );
    expect(home.dials).toEqual([]);
  });
});

describe('what the home may give the entry', () => {
  /** The features the entry named, once the home heard its first status. */
  async function named(home: ReturnType<typeof homeEnd>): Promise<readonly string[]> {
    let features: readonly string[] = [];
    const none = () => undefined;
    home.homes.setRecord({
      seen: none,
      hello: (_id, hello) => (features = hello.features),
      duplicate: none,
      refused: none,
      leaseEnded: none,
    });
    await startWired(home.connect);
    await pumpUntil(
      () => home.dials.map((dial) => dial.wire),
      () => features.length > 0
    );
    return features;
  }

  /** The home's word on a run bound for the entry now. */
  const waitNow = ({ homes }: ReturnType<typeof homeEnd>, agreed: readonly string[]) => {
    const runs = homes.reports.latest(COMPUTER_ID)?.runs;
    return remoteComputerWait({
      present: homes.present(COMPUTER_ID),
      agreed,
      bootId: runs?.bootId ?? null,
      outboxFull: runs?.outboxFull ?? false,
    });
  };

  it('is no turn while it has no connection, nor while it lacks what a turn needs', async () => {
    const unlinked = homeEnd();
    await startWired(unlinked.connect);
    expect(waitNow(unlinked, REMOTE_COMPUTER_MIN_FEATURES)).toBe('computer_away');
    await running.pop()!.stop();

    await pinToHome();
    const home = homeEnd();
    const features = await named(home);
    expect(waitNow(home, features)).toBe('computer_not_ready');
    // Each slice that serves one takes it off; with none left, the entry is ready for turns.
    expect(REMOTE_COMPUTER_MIN_FEATURES.filter((one) => !features.includes(one))).toEqual([
      'tools.list',
      'tools.call',
      'tools.call.run',
      'agent.pause',
    ]);
  });

  it.each([
    ['removed', () => clearRelayPin(dorkHome), 1],
    ['replaced by another home’s', () => pinToHome('agent-computer', OTHER_ORIGIN), 2],
  ])(
    'is a runner lease, which ends the agent’s chats once the pin is %s',
    async (_, change, dials) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const agentId = ulid();
      const folder = join(new AgentSyncServer(() => dorkHome).agentRootOf(agentId)!, 'home');
      const runtime = new FakeAgentRuntime('test-mode');
      const live = [
        { sessionId: 'theirs', cwd: folder },
        { sessionId: 'other', cwd: join(root, 'elsewhere') },
      ];
      const ended: string[] = [];
      runtime.endSessionsWhere.mockImplementation(async (matches) => {
        const picked = live.filter((chat) => matches(chat)).map((chat) => chat.sessionId);
        ended.push(...picked);
        return picked;
      });
      await pinToHome();
      const home = homeEnd();
      home.homes.setLeases(() => [{ agentId, lifeMs: 60_000 }]);
      await startWired(home.connect, [runtime]);
      const held = () => [...(home.homes.reports.latest(COMPUTER_ID)?.leasesHeld ?? [])];
      await pumpUntil(
        () => home.dials.map((dial) => dial.wire),
        () => held().length === 1
      );
      expect(held()).toEqual([agentId]);
      expect(ended).toEqual([]);

      // The old home stays connected and goes on answering; its next frame ends it (C12).
      await change();
      turnFacts()!.report({ kind: 'ended', runId: ulid(), ending: 'completed' });
      for (
        let look = 0;
        look < 90 && (ended.length === 0 || home.dials.length < dials);
        look += 1
      ) {
        home.dials[0]!.wire.pump();
        await vi.advanceTimersByTimeAsync(1_000);
      }
      expect(ended).toEqual(['theirs']);
      expect(home.dials.map((dial) => new URL(dial.url).host)).toEqual(
        ['home.example.test', 'other.example.test'].slice(0, dials)
      );
    }
  );
});

describe('E6 over the wire: loopback listeners, one dial to the pin’s origin', () => {
  it.each(['0.0.0.0', '::', '192.168.4.20', 'localhost'])(
    'when DORKOS_HOST is %s',
    async (host) => {
      mutableEnv.DORKOS_HOST = host;
      await pinToHome();
      const outbound = vi.spyOn(globalThis, 'fetch');
      const home = homeEnd();
      const before = listening();
      await startWired(home.connect);
      await pumpUntil(
        () => home.dials.map((dial) => dial.wire),
        () => home.homes.reports.latest(COMPUTER_ID) !== null
      );
      const opened = listening().filter((server) => !before.includes(server));
      expect(opened).toHaveLength(2);
      for (const server of opened)
        expect((server.address() as { address: string }).address).toBe('127.0.0.1');
      expect(home.dials.map((dial) => new URL(dial.url).origin)).toEqual([
        'wss://home.example.test',
      ]);
      // No re-key was asked for, so nothing else went out.
      expect(outbound).not.toHaveBeenCalled();
    }
  );
});

describe('E6 over the wire: the re-key', () => {
  it('goes to the pin’s origin too, and follows no redirect', async () => {
    await pinToHome();
    const outbound = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 503 }));
    const wire = new Wire();
    const dialled: string[] = [];
    await startWired((url) => {
      dialled.push(url);
      return wire.computer;
    });
    // The home signed everyone out: it answers the upgrade with a 409.
    wire.computer.fire('refused', 409);
    await vi.waitFor(() => expect(outbound).toHaveBeenCalled());
    expect(dialled.map((url) => new URL(url).origin)).toEqual(['wss://home.example.test']);
    for (const [url, init] of outbound.mock.calls) {
      expect(new URL(String(url)).origin).toBe(ORIGIN);
      expect(init?.redirect).toBe('manual');
    }
  });
});

describe('the entry’s database', () => {
  it('writes with synchronous = FULL', () => {
    const db = openComputerDb(join(dorkHome, 'dork.db'));
    try {
      expect(db.$client.pragma('synchronous', { simple: true })).toBe(2);
    } finally {
      db.$client.close();
    }
  });
});
