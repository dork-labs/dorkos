/**
 * @vitest-environment node
 *
 * A stop or a pause whose answer was lost, then a home restart (spec
 * `space-computer-contract` §5.2 "The per-run stop"; W18): the turn itself ends
 * on its computer, not only the home's record of it. The computer is the real
 * computer entry with the test runtime, and its turn makes no call to the home,
 * so nothing but the stop can end it. Only the connection between is made up.
 */
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@dorkos/db';
import type { StreamEvent } from '@dorkos/shared/types';
import { wireOriginOf, type TurnOrigin, type TurnStartRequest } from '@dorkos/shared/turn-port';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import { startComputer, type ComputerEntry } from '../../../computer-entry.js';
import { env } from '../../../env.js';
import { homeComputers } from '../../../services/core/hub-relay/index.js';
import {
  ComputerFaces,
  installComputerFaces,
} from '../../../services/core/hub-relay/remote-face/computer-faces.js';
import {
  HomeRules,
  type RulesChannel,
} from '../../../services/core/hub-relay/rules-copy/home-rules.js';
import { RULES } from '../../../services/core/session-relay/rules-copy/__tests__/rules-fixture.js';
import {
  getRunRecord,
  installRunRecord,
  uninstallRunRecord,
} from '../../../services/runs/index.js';
import { remoteRunLeases } from '../../../services/runs/remote-runs/remote-lease.js';
import { writeStopReceipt, writeStopRequest } from '../../../services/runs/run-stops.js';
import { remoteRunOwner } from '../../../services/runs/wire-receipts/remote-owner.js';
import { setTurnFactsSink } from '../../../services/session/turn-port/facts.js';
import { createSpaceDouble, type SpaceDouble } from '../../compose/__tests__/space-double.js';
import { reconcileRemoteRuns } from '../remote-reconcile.js';

const COMPUTER = 'stop-ends-turn-computer';
const RECORD = '01KJXYKJYW4N8QGQ5W4GB6YH02';
const HOST = `dork:host:${RECORD}`;
const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB02';
const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA02';
const { privateKey } = generateKeyPairSync('ed25519');
const mutableEnv = env as { -readonly [K in keyof typeof env]: (typeof env)[K] };
const savedBoundary = env.DORKOS_BOUNDARY;

let root: string;
let home: string;
let db: Db;
let space: SpaceDouble;
let computer: ComputerEntry;
let faces: ComputerFaces<never>;
/** Whether what the home sends reaches the computer. */
let connected: boolean;
/** Whether the runtime's own turn is running on the computer. */
let turnRunning: boolean;
let statusSeq = 0;

/** The connection: a stop that gets through is the real computer's to answer. */
const channel: RulesChannel = {
  computerId: COMPUTER,
  async sendControl(_features, encode, parse) {
    const { request } = JSON.parse(encode('c1')!) as { request: { op: string; runId: string } };
    const lost = {
      ok: false,
      error: { status: 503, code: 'internal', message: 'Not connected.' },
    } as const;
    if (!connected) return lost;
    if (request.op !== 'turn.stop') return { ok: true, body: parse({ runId: request.runId }) };
    const receipt = await computer.turns.stop(request.runId);
    return receipt ? { ok: true, body: parse(receipt) } : lost;
  },
};

/** One process of the home over the same database: its memory starts empty. */
function bootHome(epoch: string): void {
  installComputerFaces(null);
  uninstallRunRecord();
  installRunRecord(db, { epoch, ownerHolds: () => true });
  // One process stands for both here: the computer goes on reporting to its own space side.
  setTurnFactsSink(space.ports.facts);
  const rules = new HomeRules({
    builder: { rules: () => RULES },
    lease: { leftMs: () => 300_000 },
    versions: { next: () => 1 },
    sign: (data) => sign(null, data, privateKey),
  });
  faces = new ComputerFaces<never>(
    () => undefined,
    () => null,
    () => ({
      channel: () => channel,
      latest: () => homeComputers.reports.latest(COMPUTER)?.runs ?? null,
      rules,
      hostId: () => RECORD,
      cards: () => null,
      kept: () => null,
    })
  );
  installComputerFaces(faces);
}

/** A turn that says one thing, then works on alone until the runtime is told to stop it. */
function longTurn(): FakeAgentRuntime {
  let end = (): void => undefined;
  const ended = new Promise<void>((resolve) => (end = resolve));
  const runtime = new FakeAgentRuntime('test-mode').withScenarios([
    async function* (): AsyncGenerator<StreamEvent> {
      turnRunning = true;
      try {
        yield { type: 'text_delta', data: { text: 'working' } };
        await ended;
        yield { type: 'done', data: {} };
      } finally {
        turnRunning = false;
      }
    },
  ]);
  runtime.getInternalSessionId.mockReturnValue(undefined);
  runtime.interruptQuery.mockImplementation(async () => {
    end();
    return { outcome: 'closed', runtime: 'test-mode' };
  });
  return runtime;
}

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'remote-stop-ends-turn-')));
  home = join(root, 'agents', 'tide-reader');
  mkdirSync(home, { recursive: true });
  vi.stubEnv('HOME', join(root, 'home'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, 'home', '.claude'));
  mutableEnv.DORKOS_BOUNDARY = root;
  turnRunning = false;
  connected = true;
  space = createSpaceDouble({ id: AGENT, name: 'tide-reader', home });
  computer = await startComputer({
    home: 'in-process',
    ports: space.ports,
    dorkHome: join(root, 'dork'),
    port: 0,
    runtimes: [longTurn()],
    onRefused: 'throw',
  });
  db = createTestDb();
  bootHome('home-1');
});
afterEach(async () => {
  vi.restoreAllMocks();
  installComputerFaces(null);
  uninstallRunRecord();
  await computer.stop();
  mutableEnv.DORKOS_BOUNDARY = savedBoundary;
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

/** A turn running on the computer, and the home's record of it. */
async function running(): Promise<string> {
  const { store } = getRunRecord()!;
  const sessionId = crypto.randomUUID();
  const run = store.create({
    chatKey: sessionId,
    status: 'queued',
    openedBy: 'caller',
    origin: null,
  });
  const origin: TurnOrigin = { kind: 'session-relay', newChat: true };
  const answer = await computer.turns.start({
    runId: run.id,
    attempt: 1,
    sessionId,
    content: 'read the tide table',
    tier: 'owner',
    origin,
    wireOrigin: wireOriginOf(origin),
    cwd: home,
    agentId: AGENT,
  } as TurnStartRequest);
  expect(answer).toEqual({ accepted: true });
  await vi.waitFor(() => expect(turnRunning).toBe(true));
  const ownerEpoch = remoteRunOwner(HOST, BOOT);
  const starting = store.move(run, 'starting', { ownerEpoch, leaseUntil: null });
  store.move(starting, 'started', { startedAt: store.stamp() });
  return run.id;
}

/** Ask the turn to end while its computer is out of reach: the answer is `unconfirmed`. */
async function askedAndLost(runId: string, via: 'stop' | 'pause'): Promise<void> {
  const { store } = getRunRecord()!;
  const ask = writeStopRequest(store, { runId }, { via })!;
  const face = faces.for(COMPUTER);
  if (face?.kind !== 'remote') throw new Error('no remote face');
  connected = false;
  const receipt = await face.face.stop(runId);
  expect(receipt).toMatchObject({ outcome: 'unconfirmed' });
  writeStopReceipt(store, ask, receipt!);
}

/** A status from the computer that holds these runs, applied as startup applies one. */
function status(held: string[]): void {
  homeComputers.reports.apply(
    COMPUTER,
    `01KJXYKJYW4N8QGQ5W4GB6Y${String(++statusSeq).padStart(3, '0')}`,
    {
      bootId: BOOT,
      held: held.map((runId) => ({ runId, rulesVersion: 1 })),
      owed: [],
      owedMore: false,
      chats: [],
      facts: [],
      factsMore: false,
      asks: [],
      runtimes: [],
      outboxFull: false,
    }
  );
  reconcileRemoteRuns(RECORD, COMPUTER);
}

describe.each(['stop', 'pause'] as const)(
  'a %s whose answer was lost before the home restarted',
  (via) => {
    it('ends the runtime’s turn on its computer once the computer is back', async () => {
      const runId = await running();
      await askedAndLost(runId, via);
      bootHome('home-2');
      expect(turnRunning).toBe(true);

      connected = true;
      status([runId]);

      expect(await space.turnEnded(runId)).toMatchObject({ kind: 'ended', runId });
      expect(turnRunning).toBe(false);
    });

    it('is renewed by no status after it, so the run’s lease ends at the home too', async () => {
      const runId = await running();
      await askedAndLost(runId, via);
      bootHome('home-2');
      const bootAt = performance.now();
      remoteRunLeases.drop(runId);
      remoteRunLeases.ensure(runId, bootAt);

      const clock = vi.spyOn(performance, 'now');
      clock.mockReturnValue(bootAt + 100_000);
      status([runId]);
      expect(remoteRunLeases.holds(runId)).toBe(true);
      clock.mockReturnValue(bootAt + 390_001);
      expect(remoteRunLeases.holds(runId)).toBe(false);
    });
  }
);
