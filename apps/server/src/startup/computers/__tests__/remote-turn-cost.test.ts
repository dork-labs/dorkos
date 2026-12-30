/**
 * A teammate's turn on another computer counts once at its home against the
 * space it came from (W20, S4a), through the home's own report receiver.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ulid } from 'ulidx';
import { eq, turnRuns, type Db } from '@dorkos/db';
import { hostIdOfRef, hostRefOf } from '@dorkos/shared/space-computers';
import { createTestDb } from '@dorkos/test-utils/db';
import { homeComputers } from '../../../services/core/hub-relay/index.js';
import { setChatTurnRecordDb } from '../../../services/core/turn-power/chat-row/chat-turn-record.js';
import {
  setTeammateTurnCostSink,
  type TeammateTurnCost,
} from '../../../services/core/turn-power/teammate-turn-cost.js';
import {
  getRunRecord,
  installRunRecord,
  uninstallRunRecord,
} from '../../../services/runs/index.js';
import { RemoteLeases } from '../../../services/runs/remote-runs/remote-lease.js';
import { keepRunBounds } from '../../../services/runs/remote-runs/run-bounds.js';
import { createRunWireReceiver } from '../../../services/runs/wire-receipts/index.js';
import { remoteRunOwner } from '../../../services/runs/wire-receipts/remote-owner.js';
import { remoteFactPorts } from '../remote-fact-ports.js';
import { endRemoteRunsOutOfContact } from '../remote-lost-contact.js';
import { reconcileRemoteRuns } from '../remote-reconcile.js';

const HOST = hostRefOf(ulid());
const BOOT = ulid();
const TEAMMATE = [
  { roomId: 'room-tides', authorId: 'member-1' },
  { roomId: 'room-tides', authorId: 'member-2' },
  { roomId: 'room-dunes', authorId: 'member-1' },
];

let db: Db;
let home: string;
let runId: string;
const counted = vi.fn<(turn: TeammateTurnCost) => void>();

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'remote-turn-cost-'));
  vi.stubEnv('DORK_HOME', home);
  db = createTestDb();
  setChatTurnRecordDb(db);
  installRunRecord(db, { epoch: 'home-boot', ownerHolds: () => true });
  counted.mockReset();
  setTeammateTurnCostSink(counted);
  runId = running(TEAMMATE);
});

afterEach(() => {
  setTeammateTurnCostSink(null);
  setChatTurnRecordDb(undefined);
  uninstallRunRecord();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

/** A run that computer holds, carrying these teammates' marks. */
function running(teammate: typeof TEAMMATE | undefined): string {
  const { store } = getRunRecord()!;
  const run = store.create({ chatKey: ulid(), status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({ status: 'running', ownerEpoch: remoteRunOwner(HOST, BOOT), startedAt: store.stamp() })
    .where(eq(turnRuns.id, run.id))
    .run();
  keepRunBounds(store.frozen, run.id, {}, teammate ? { teammate } : { outsider: true });
  return run.id;
}

/** That computer's fact; the returned call sends the same report again. */
function tell(fact: object): () => void {
  const report = { op: 'run.fact', id: ulid(), bootId: BOOT, fact } as never;
  const receiver = createRunWireReceiver(
    db,
    getRunRecord()!,
    remoteFactPorts(db, () => null)
  );
  const send = () => receiver.receive(report, { hostId: HOST });
  send();
  return send;
}

const usage = (over: object = {}) => ({
  kind: 'usage',
  runId,
  runtime: 'codex',
  durationMs: 10,
  toolCalls: 0,
  toolCallsByKind: {},
  ...over,
});
const ended = (ending = 'completed') => ({ kind: 'ended', runId, ending });
const each = (costUsd: number | undefined, more: object = {}) => [
  [{ roomId: 'room-tides', costUsd, ...more }],
  [{ roomId: 'room-dunes', costUsd, ...more }],
];

it('counts once for each room, also when every report is sent again', () => {
  const usageAgain = tell(usage({ costUsd: 0.25 }));
  expect(counted).not.toHaveBeenCalled();
  const endedAgain = tell(ended());
  usageAgain();
  endedAgain();
  // A second end under an id of its own finds the run over.
  tell(ended('failed'));
  expect(counted.mock.calls).toEqual(each(0.25));
});

it.each([
  ['at the estimate when no cost was told', 'completed', undefined, undefined],
  [
    'at the estimate when it failed after a model answered',
    'failed',
    { outputTokens: 4 },
    undefined,
  ],
  ['as nothing when it failed before a model answered', 'failed', {}, 0],
  ['what a refused turn says it cost', 'refused', { costUsd: 0.25 }, 0.25],
])('counts %s', (_name, ending, told, costUsd) => {
  if (told) tell(usage(told));
  tell(ended(ending));
  expect(counted.mock.calls).toEqual(each(costUsd));
});

it.each([
  ['completed', undefined],
  ['failed', 0],
])(
  'replaces what a %s turn was counted at when its usage comes after its end',
  (ending, before) => {
    tell(ended(ending));
    const usageAgain = tell(usage({ costUsd: 0.75 }));
    usageAgain();
    expect(counted.mock.calls).toEqual([
      ...each(before),
      ...each(0.75, { counted: { costUsd: before, at: expect.any(String) } }),
    ]);
  }
);

it('counts a turn its computer’s restart cut, and not again when its end comes late', () => {
  const runs = { bootId: ulid(), held: [], owed: [], chats: [], asks: [] };
  const latest = vi.spyOn(homeComputers.reports, 'latest').mockReturnValue({ runs } as never);
  reconcileRemoteRuns(hostIdOfRef(HOST), 'channel');
  latest.mockRestore();
  tell(ended());
  expect(counted.mock.calls).toEqual(each(undefined));
});

it('counts nothing for a turn that no teammate reached', () => {
  runId = running(undefined);
  tell(usage({ costUsd: 0.25 }));
  tell(ended());
  expect(counted).not.toHaveBeenCalled();
});

it('goes on to the next run when one can’t be read', () => {
  const lost = runId;
  runId = running(TEAMMATE);
  const { usage: read } = getRunRecord()!;
  const get = read.get.bind(read);
  vi.spyOn(read, 'get').mockImplementation((id) => {
    if (id === lost) throw new Error('disk I/O error');
    return get(id);
  });
  const leases = new RemoteLeases(() => 0);
  vi.spyOn(leases, 'holds').mockReturnValue(false);
  endRemoteRunsOutOfContact(leases);
  expect(counted.mock.calls).toEqual(each(undefined));
});

it('counts a turn lost contact ended once, and not again when its end comes late', () => {
  const leases = new RemoteLeases(() => 0);
  vi.spyOn(leases, 'holds').mockReturnValue(false);
  endRemoteRunsOutOfContact(leases);
  tell(ended());
  expect(counted.mock.calls).toEqual(each(undefined));
});
