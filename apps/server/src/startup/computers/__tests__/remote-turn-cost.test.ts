/**
 * A teammate's turn on another computer counts once at its home against the
 * space it came from (W20, S4a), through the home's own report receiver.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ulid } from 'ulidx';
import { eq, sessionMessageAcceptanceReceipts, turnRuns, type Db } from '@dorkos/db';
import { hostIdOfRef, hostRefOf } from '@dorkos/shared/space-computers';
import { createTestDb } from '@dorkos/test-utils/db';
import { homeComputers } from '../../../services/core/hub-relay/index.js';
import { setChatTurnRecordDb } from '../../../services/core/turn-power/chat-row/chat-turn-record.js';
import {
  setTeammateTurnCostSink,
  type TeammateTurnCost,
} from '../../../services/core/turn-power/teammate-turn-cost.js';
import { PrivateSessionMessageAcceptanceService } from '../../../services/conversations/private-messages/acceptance.js';
import { MessageQueueStore } from '../../../services/session/message-queue-store.js';
import { turnFacts } from '../../../services/session/turn-port/facts.js';
import { wireProtectedStarts } from '../../protected-starts.js';
import {
  getRunRecord,
  installRunRecord,
  uninstallRunRecord,
} from '../../../services/runs/index.js';
import { RemoteLeases } from '../../../services/runs/remote-runs/remote-lease.js';
import { keepRunBounds } from '../../../services/runs/remote-runs/run-bounds.js';
import { createRunWireReceiver } from '../../../services/runs/wire-receipts/index.js';
import { remoteRunOwner } from '../../../services/runs/wire-receipts/remote-owner.js';
import { runStartSources } from '../remote-hand-over.js';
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
  installRunRecord(db, {
    epoch: 'home-boot',
    ownerHolds: () => true,
    ...runStartSources(db, {} as never),
  });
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

/** Let the record's watchers hear what was just saved. */
const heard = () => new Promise((done) => setImmediate(done));

/** That computer's fact, heard; the returned call sends the same report again. */
async function tell(fact: object): Promise<() => Promise<unknown>> {
  const report = { op: 'run.fact', id: ulid(), bootId: BOOT, fact } as never;
  const receiver = createRunWireReceiver(
    db,
    getRunRecord()!,
    remoteFactPorts(db, () => null)
  );
  const send = () => {
    receiver.receive(report, { hostId: HOST });
    return heard();
  };
  await send();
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
const replaces = (costUsd: number | undefined) => ({
  counted: { costUsd, at: expect.any(String) },
});

/** End every run whose computer is out of contact: all of them. */
function loseContact(): Promise<unknown> {
  const leases = new RemoteLeases(() => 0);
  vi.spyOn(leases, 'holds').mockReturnValue(false);
  endRemoteRunsOutOfContact(leases);
  return heard();
}

it('counts once for each room, also when every report is sent again', async () => {
  const usageAgain = await tell(usage({ costUsd: 0.25 }));
  expect(counted).not.toHaveBeenCalled();
  const endedAgain = await tell(ended());
  await usageAgain();
  await endedAgain();
  // A second end under an id of its own finds the run over.
  await tell(ended('failed'));
  // Its watcher hears it once more when it settles.
  const { store } = getRunRecord()!;
  store.move(store.get(runId)!, 'settled');
  await heard();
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
])('counts %s', async (_name, ending, told, costUsd) => {
  if (told) await tell(usage(told));
  await tell(ended(ending));
  expect(counted.mock.calls).toEqual(each(costUsd));
});

it.each([
  ['completed', undefined],
  ['failed', 0],
])(
  'replaces what a %s turn was counted at when its usage comes after its end',
  async (ending, before) => {
    await tell(ended(ending));
    const usageAgain = await tell(usage({ costUsd: 0.75 }));
    await usageAgain();
    expect(counted.mock.calls).toEqual([...each(before), ...each(0.75, replaces(before))]);
  }
);

it('replaces a cost only in the rooms it was counted against', async () => {
  await tell(ended());
  const later = [{ roomId: 'room-later', authorId: 'member-3' }];
  keepRunBounds(getRunRecord()!.store.frozen, runId, {}, { teammate: later });
  await tell(usage({ costUsd: 0.75 }));
  expect(counted.mock.calls).toEqual([...each(undefined), ...each(0.75, replaces(undefined))]);
});

it('counts a turn its computer’s restart cut, and not again when its end comes late', async () => {
  const runs = { bootId: ulid(), held: [], owed: [], chats: [], asks: [] };
  const latest = vi.spyOn(homeComputers.reports, 'latest').mockReturnValue({ runs } as never);
  reconcileRemoteRuns(hostIdOfRef(HOST), 'channel');
  latest.mockRestore();
  await tell(ended());
  expect(counted.mock.calls).toEqual(each(undefined));
});

it('counts a turn whose message ended in doubt', async () => {
  const queue = new MessageQueueStore(db);
  const kind = 'room_handoff_terminal' as const;
  const acceptance = new PrivateSessionMessageAcceptanceService(db, queue, [{ kind } as never], '');
  wireProtectedStarts({ db, acceptance, port: getRunRecord()!.port, queue });
  const source = { sourceKind: kind, sourceId: 'handoff', sourceGeneration: '1' };
  const origin = { originRuntime: 'codex', originAgentPath: '/a', originAuthorityDigest: 'd' };
  db.insert(sessionMessageAcceptanceReceipts)
    .values({
      ...source,
      ...origin,
      id: 'receipt',
      queueMessageId: runId,
      sessionId: getRunRecord()!.store.get(runId)!.sessionId,
      agentId: 'agent',
      state: 'dispatching',
      acceptedAt: new Date().toISOString(),
    })
    .run();
  acceptance.markOutcomeUnknown('receipt', 'unknown_effect');
  await heard();
  expect(getRunRecord()!.store.get(runId)).toMatchObject({
    ending: 'process_died',
    endingDetail: { outcomeUnknown: true },
  });
  expect(counted.mock.calls).toEqual(each(undefined));
});

it('keeps the count of a turn whose outcome is in doubt only after it was counted', async () => {
  const { store } = getRunRecord()!;
  await tell(ended('process_died'));
  turnFacts()!.dispatcher.outcomeUnknown(runId);
  await heard();
  expect(store.get(runId)?.endingDetail).toMatchObject({
    outcomeUnknown: true,
    counted: { rooms: ['room-tides', 'room-dunes'] },
  });
  expect(counted.mock.calls).toEqual(each(undefined));
  await tell(usage({ costUsd: 0.75 }));
  expect(counted.mock.calls).toEqual([...each(undefined), ...each(0.75, replaces(undefined))]);
});

it('counts nothing for a turn that no teammate reached, or that ran here', async () => {
  const { store } = getRunRecord()!;
  store.annotate(runId, { ownerEpoch: 'home-boot' });
  store.endTurn(store.get(runId)!, 'completed');
  runId = running(undefined);
  await tell(usage({ costUsd: 0.25 }));
  await tell(ended());
  expect(counted).not.toHaveBeenCalled();
});

it('goes on to the next run when one can’t be read, and takes off only what was counted', async () => {
  const lost = runId;
  runId = running(TEAMMATE);
  const { usage: read } = getRunRecord()!;
  const get = read.get.bind(read);
  const broken = vi.spyOn(read, 'get').mockImplementation((id) => {
    if (id === lost) throw new Error('disk I/O error');
    return get(id);
  });
  await loseContact();
  expect(counted.mock.calls).toEqual(each(undefined));
  broken.mockRestore();
  counted.mockReset();
  runId = lost;
  await tell(usage({ costUsd: 0.75 }));
  expect(counted.mock.calls).toEqual(each(0.75));
});

it('counts a turn lost contact ended once, and not again when its end comes late', async () => {
  await loseContact();
  await tell(ended());
  expect(counted.mock.calls).toEqual(each(undefined));
});
