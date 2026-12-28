/**
 * Another computer's project config line on a run still `starting` (step
 * W14-6, Security's OK): taken only when the run is the reporting boot's own,
 * and refused when it is missing, another host's, another boot's, or ended.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ulid } from 'ulidx';
import { eq, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { RunStatus } from '@dorkos/shared/turn-port';
import {
  createRecordWriters,
  resetRecordPorts,
  setRecordPorts,
  type RecordPorts,
} from '../../records/index.js';
import { createRunBackgroundWork } from '../../run-background-work.js';
import { RunStore, type TurnRun } from '../../run-store.js';
import { createTurnUsageStore } from '../../turn-usage/turn-usage-store.js';
import { remoteFactsOver } from '../../remote-runs/__tests__/remote-fact-fakes.js';
import { createWireReceiver, type WireReceiver, type WireReport } from '../wire-receiver.js';
import { remoteRunOwner } from '../remote-owner.js';

const HOST = 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WH';
const OTHER_HOST = 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WJ';
const BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WK';
const OTHER_BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WM';
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const NOW = Date.parse('2026-12-13T12:00:00.000Z');

let db: Db;
let store: RunStore;
let receiver: WireReceiver;
let emit: ReturnType<typeof vi.fn<NonNullable<RecordPorts['activity']>['emit']>>;
let n = 0;

/** A Codex run of a fresh chat, in `status`, owned by `owner`. */
function runOf(status: RunStatus, owner = remoteRunOwner(HOST, BOOT)): TurnRun {
  const chatKey = `chat-launch-${(n += 1)}`;
  const run = store.create({ chatKey, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({ status, agentId: AGENT, runtime: 'codex', ownerEpoch: owner })
    .where(eq(turnRuns.id, run.id))
    .run();
  return store.get(run.id)!;
}

/** The project config line on `runId`, a file list of its own each time. */
const line = (runId: string): WireReport =>
  ({
    op: 'records.put',
    id: ulid(NOW),
    bootId: BOOT,
    record: {
      kind: 'project_config_seen',
      actor: { kind: 'agent', agentId: AGENT },
      at: NOW,
      runId,
      activityKind: 'codex_project_config.loaded',
      folder: '/work/cedar',
      fileCount: 1,
      filesDigest: (n += 1).toString(16).padStart(64, 'd'),
    },
  }) as WireReport;

beforeEach(() => {
  db = createTestDb();
  store = new RunStore(db, { epoch: '01BOOTEPOCH000000000000000', now: () => NOW });
  emit = vi.fn<NonNullable<RecordPorts['activity']>['emit']>(async () => undefined);
  setRecordPorts({ activity: { emit } });
  receiver = createWireReceiver({
    db,
    store,
    writers: createRecordWriters({ work: createRunBackgroundWork(db, store), store }),
    facts: remoteFactsOver(store),
    usage: createTurnUsageStore(db, store),
    now: () => NOW,
  });
});

afterEach(() => resetRecordPorts());

describe('a project config line on a run still starting', () => {
  it('is written when the run is the reporting boot’s own', () => {
    receiver.receive(line(runOf('starting').id), { hostId: HOST });
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it.each<[string, () => string]>([
    ['a missing run', () => '01HZY8X3K7Q4M2N6P9R5T1V0WZ'],
    ['a run another host owns', () => runOf('starting', remoteRunOwner(OTHER_HOST, BOOT)).id],
    ['a run another boot owns', () => runOf('starting', remoteRunOwner(HOST, OTHER_BOOT)).id],
    ['a run that ended', () => runOf('ended').id],
  ])('is refused on %s', (_name, runId) => {
    receiver.receive(line(runId()), { hostId: HOST });
    expect(emit).not.toHaveBeenCalled();
    expect(receiver.dropsOf(HOST)).toBe(1);
  });
});
