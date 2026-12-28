/**
 * A live run's line on every window follows what the home knows of its
 * computer (spec `space-computer-contract` §5.2, `isLive`; step W17, D14):
 * its chat is announced when that changes, and only then.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { eq, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { installRemoteRunRouting } from '../../../services/runs/remote-runs/remote-run-face.js';
import { RunStore } from '../../../services/runs/run-store.js';
import { remoteRunOwner } from '../../../services/runs/wire-receipts/remote-owner.js';
import { RemoteLivenessLines } from '../remote-liveness.js';

const AWAY = 'chat-made-up-away';
let db: Db;
let store: RunStore;
let liveness: 'live' | 'unknown';
let announced: string[];
let lines: RemoteLivenessLines;

beforeEach(() => {
  db = createTestDb();
  store = new RunStore(db, { epoch: 'home-boot' });
  liveness = 'live';
  announced = [];
  installRemoteRunRouting({
    leases: { currentSend: () => undefined },
    controlsOf: () => ({
      stop: async () => ({ outcome: 'closed', runtime: 'codex' }),
      answer: async () => true,
      isLive: () => liveness,
    }),
  });
  lines = new RemoteLivenessLines(() => ({
    liveRuns: () => store.liveRuns(),
    get: (runId) => store.get(runId),
    noteChatChanged: (chatKey) => announced.push(chatKey),
  }));
});
afterEach(() => installRemoteRunRouting(null));

/** A running run of a chat, owned as given. */
function running(chatKey: string, ownerEpoch: string): string {
  const run = store.create({ chatKey, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns).set({ status: 'running', ownerEpoch }).where(eq(turnRuns.id, run.id)).run();
  return run.id;
}
const remote = () =>
  running(
    AWAY,
    remoteRunOwner('dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WH', '01HZY8X3K7Q4M2N6P9R5T1V0WK')
  );

it('announces a chat when its computer goes quiet and when it is heard again, once each', () => {
  running('chat-made-up-here', 'home-boot');
  remote();
  lines.check();
  expect(announced).toEqual([]);
  liveness = 'unknown';
  lines.check();
  lines.check();
  expect(announced).toEqual([AWAY]);
  liveness = 'live';
  lines.check();
  lines.check();
  expect(announced).toEqual([AWAY, AWAY]);
});

it('announces a run first seen while its computer is quiet, and forgets one that ended', () => {
  liveness = 'unknown';
  const runId = remote();
  lines.check();
  expect(announced).toEqual([AWAY]);
  db.update(turnRuns).set({ status: 'ended' }).where(eq(turnRuns.id, runId)).run();
  lines.check();
  // Seen afresh, it is announced again: nothing was kept for it.
  db.update(turnRuns).set({ status: 'running' }).where(eq(turnRuns.id, runId)).run();
  lines.check();
  expect(announced).toEqual([AWAY, AWAY]);
});
