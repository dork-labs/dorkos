/**
 * Every row the computer side's turn-power and mark records end in (spec
 * `computer-side-starts-alone` §5.5, C23b part 3), through the ports boot wires: the Activity line
 * for what a Full launch loaded, the `turn.mark_refused` row, and the `turn.marked` rows of a read, a
 * cleared chat's read, a read whose file changed and a chat's rename. Each is still written with no
 * live run, with no agent named and in a turn the agent started itself, and a write that fails
 * never fails the work that caused it.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { asc, activityEvents, auditEvents, eq, turnRuns, type Db } from '@dorkos/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import type { StreamEvent } from '@dorkos/shared/types';
import { logger } from '../../../lib/logger.js';
import { setAgentHomeRegistry } from '../../../services/core/agent-identity/agent-home.js';
import { registerTestHomes } from '../../../services/core/agent-identity/__tests__/agent-home-fixture.js';
import {
  chatRenameReporter,
  setLiveRunRead,
} from '../../../services/core/record-producer/record-producer.js';
import { setMarkedFullActivity } from '../../../services/core/turn-power/full-autonomy.js';
import { setRoomAttachmentReadSources } from '../../../services/core/turn-power/mark-record/own-room-words.js';
import { markRunningTurnOutsider, marksOf } from '../../../services/core/turn-power/turn-levels.js';
import { ActivityService } from '../../../services/record/activity/activity-service.js';
import { AccountIds } from '../../../services/record/audit/account-ids.js';
import { AuditLog } from '../../../services/record/audit/audit-log.js';
import { initAuditTrail, resetAuditTrail } from '../../../services/record/audit/audit-trail.js';
import {
  createRecordWriters,
  resetRecordPorts,
  type RecordWriters,
} from '../../../services/runs/records/index.js';
import { mintLocalRecordFrom } from '../../../services/runs/records/from.js';
import { createRunBackgroundWork } from '../../../services/runs/run-background-work.js';
import { createRunFactsSink } from '../../../services/runs/run-facts-sink.js';
import { RunStore } from '../../../services/runs/run-store.js';
import { reportFullAction } from '../../../services/runtimes/claude-code/folder-settings/full-action-report.js';
import { reportMarkRefused } from '../../../services/runtimes/shared/policy/mark-refusal-report.js';
import {
  reportClearedRead,
  reportOutsideRead,
  reportReadEnded,
} from '../../../services/runtimes/shared/policy/mark-report.js';
import { resetMessageDispatcher } from '../../../services/session/message-dispatcher.js';
import { subscribeRuntimeTurns } from '../../../services/session/runtime-turns/runtime-turn.js';
import { getOrCreateProjector } from '../../../services/session/session-state-projector.js';
import { setTurnFactsSink } from '../../../services/session/turn-port/facts.js';
import { forgetLiveRuns, holdLiveRun } from '../../../services/session/turn-port/live-runs.js';
import { liveRunReadOf } from '../live-run-read.js';
import { wireRecordPorts } from '../record-ports.js';

const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const HOME = '/agents/demo';
const EPOCH = '01BOOTEPOCH000000000000000';
const LATER_EPOCH = '01BOOTEPOCH000000000000001';
const ROOM_FILE = '/work/room/.dork/attachments/secret-plan.txt';

let db: Db;
let store: RunStore;
let chat: string;

/** Compose the run record, as a boot of `epoch` does. */
function boot(epoch: string): void {
  store = new RunStore(db, { epoch });
  const writers: RecordWriters = createRecordWriters({
    work: createRunBackgroundWork(db, store),
    store,
  });
  const from = mintLocalRecordFrom();
  setTurnFactsSink({
    ...createRunFactsSink(store),
    record: (record) => void writers.write(record, from),
    takes: (kind) => writers.takes(kind),
  });
  setLiveRunRead(liveRunReadOf(() => store));
}

/** Start the chat's run, by the agent or by nobody; returns its end. */
function startRun(agentId: string | null = AGENT): () => void {
  const { id } = store.create({
    chatKey: chat,
    status: 'queued',
    openedBy: 'caller',
    origin: null,
  });
  const set = (change: Partial<typeof turnRuns.$inferInsert>) =>
    db.update(turnRuns).set(change).where(eq(turnRuns.id, id)).run();
  set({ status: 'running', agentId, runtime: 'claude-code', ownerEpoch: store.epoch });
  const letGo = holdLiveRun(chat, id);
  return () => {
    set({ status: 'settled' });
    letGo();
  };
}

const auditRows = () => db.select().from(auditEvents).orderBy(asc(auditEvents.seq)).all();
const lines = () => db.select().from(activityEvents).all();
const rowsOf = (action: string) => auditRows().filter((row) => row.action === action);

/** Each report a computer-side crossing makes, and how many rows it has written. */
const ROWS = {
  'a Full launch’s line': {
    report: () =>
      void reportFullAction(chat, {
        actionId: 'folder-config.load',
        did: 'loaded its hooks, which nobody approved',
        limit: 'they wait for a person',
      }),
    written: () => lines().length,
  },
  'a refusal a mark caused': {
    report: () => reportMarkRefused(chat, 'Write', 'held-folders'),
    written: () => rowsOf('turn.mark_refused').length,
  },
  'an outside read': {
    report: () => reportOutsideRead(chat, { kind: 'web', tool: 'WebFetch', host: 'example.com' }),
    written: () => rowsOf('turn.marked').length,
  },
  'a cleared chat’s read': {
    report: () => reportClearedRead(chat),
    written: () => rowsOf('turn.marked').length,
  },
  'a room file that changed while it was read': {
    report: () => {
      setRoomAttachmentReadSources(() => ({ sources: [], unchanged: () => false }));
      reportOutsideRead(
        chat,
        { kind: 'file-place', tool: 'Read', place: 'room-attachments', path: ROOM_FILE },
        'call-1'
      );
      expect(rowsOf('turn.marked')).toEqual([]);
      reportReadEnded(chat, 'call-1');
    },
    written: () => rowsOf('turn.marked').length,
  },
  'a marked chat’s rename': {
    report: () => {
      markRunningTurnOutsider(chat, HOME, { kind: 'web', tool: 'WebFetch', host: 'example.com' });
      const to = randomUUID();
      chatRenameReporter(warn)(chat, to);
      renamedTo = to;
    },
    // The new id's row for the mark it was carried, beside the old id's own.
    written: () =>
      rowsOf('turn.marked').filter(
        (row) => row.sessionId === renamedTo && JSON.stringify(row).includes('carried')
      ).length,
  },
} as const;
type RowName = keyof typeof ROWS;
const NAMES = Object.keys(ROWS) as RowName[];
/** The rows only a chat with some run on record writes; the others' reports are refused, loudly. */
const SAID_ONLY: RowName[] = ['a Full launch’s line', 'a refusal a mark caused'];
const READS: RowName[] = [
  'an outside read',
  'a cleared chat’s read',
  'a room file that changed while it was read',
];

const warn = vi.fn();
let renamedTo: string | undefined;

beforeEach(() => {
  db = createTestDb();
  chat = randomUUID();
  renamedTo = undefined;
  warn.mockClear();
  const accounts = new AccountIds({ db, installId: 'inst-made-up', readOwnerAccount: () => null });
  initAuditTrail({ log: new AuditLog(db), accounts });
  registerTestHomes([HOME]);
  setMarkedFullActivity(new ActivityService(db));
  boot(EPOCH);
  const agent = { name: 'demo', displayName: 'Demo Day' };
  wireRecordPorts(db, () => {
    const mesh = { get: () => agent, getProjectPath: () => HOME, getByPath: () => agent };
    return mesh as unknown as ReturnType<Parameters<typeof wireRecordPorts>[1]>;
  });
  // The run record this file composed, not one boot installs.
  setLiveRunRead(liveRunReadOf(() => store));
});

afterEach(() => {
  vi.restoreAllMocks();
  setMarkedFullActivity(undefined);
  setRoomAttachmentReadSources(undefined);
  setAgentHomeRegistry(undefined);
  setTurnFactsSink(undefined);
  setLiveRunRead(undefined);
  resetRecordPorts();
  resetAuditTrail();
  resetMessageDispatcher();
  forgetLiveRuns();
});

/** The row lands once: the Activity log writes a line a moment after it is told. */
async function expectWrittenOnce(name: RowName): Promise<void> {
  await vi.waitFor(() => expect(ROWS[name].written()).toBeGreaterThan(0));
  expect(ROWS[name].written()).toBe(1);
}

describe('a row a computer-side crossing ends in', () => {
  it.each(NAMES)('%s: is written once in a live run', async (name) => {
    startRun();
    ROWS[name].report();
    await expectWrittenOnce(name);
  });

  it.each(NAMES)('%s: is written with no live run, on the run that ended last', async (name) => {
    startRun()();
    ROWS[name].report();
    await expectWrittenOnce(name);
  });

  it.each(NAMES)('%s: is written with no agent named', async (name) => {
    startRun(null);
    ROWS[name].report();
    await expectWrittenOnce(name);
    expect(JSON.stringify([auditRows(), lines()])).not.toContain('Demo Day');
  });

  it.each(NAMES)('%s: is written in a turn the agent started itself', async (name) => {
    const runtime = new FakeAgentRuntime('claude-code');
    getOrCreateProjector(chat);
    const unsubscribe = subscribeRuntimeTurns(runtime);
    let live = 0;
    const events = async function* (): AsyncGenerator<StreamEvent> {
      yield { type: 'text_delta', data: { text: 'a helper finished' } } as StreamEvent;
      live = store.listForChat(chat).filter((run) => run.openedBy === 'runtime').length;
      ROWS[name].report();
      yield { type: 'done', data: {} } as StreamEvent;
    };
    runtime.emitRuntimeTurn(chat, events());
    await expectWrittenOnce(name);
    expect(live).toBe(1);
    unsubscribe?.();
  });

  it.each(NAMES)('%s: a write that fails never fails the work', (name) => {
    startRun();
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    db.$client.exec('DROP TABLE activity_events; DROP TABLE audit_events;');
    // The room file's own check reads rows, so its two reports are made bare here.
    const report =
      name === 'a room file that changed while it was read'
        ? () => reportOutsideRead(chat, { kind: 'unknown' }, 'call-1')
        : ROWS[name].report;
    expect(report).not.toThrow();
    // A row that is lost never loses the mark it was about.
    if (READS.includes(name)) expect(marksOf(chat, undefined).outsider).toBe(true);
    if (renamedTo !== undefined) expect(marksOf(renamedTo, undefined).outsider).toBe(true);
  });
});

describe('a chat this process has run no turn of', () => {
  it.each(SAID_ONLY)('%s: is kept on an earlier boot’s last run', async (name) => {
    startRun()();
    forgetLiveRuns();
    boot(LATER_EPOCH);
    ROWS[name].report();
    await expectWrittenOnce(name);
  });

  it.each(SAID_ONLY)('%s: is only logged, once, when no run was ever known', (name) => {
    const said = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    ROWS[name].report();
    ROWS[name].report();
    expect(ROWS[name].written()).toBe(0);
    expect(said.mock.calls.filter(([line]) => line.includes('no live run'))).toHaveLength(1);
  });

  it.each(READS)('%s: is refused, so the text never reaches the turn', (name) => {
    expect(ROWS[name].report).toThrow('could not be marked');
    expect(ROWS[name].written()).toBe(0);
  });

  it('logs a rename once for each pair of ids', () => {
    const rename = chatRenameReporter(warn);
    const [first, second] = [randomUUID(), randomUUID()];
    for (const to of [first, first, second, second]) rename(chat, to);
    expect(warn.mock.calls.map(([, data]) => data.about)).toEqual([first, second]);
  });
});

describe('the file a read names', () => {
  it('is in no row and no log line', () => {
    startRun();
    const said = (['debug', 'info', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(logger, level).mockImplementation(() => undefined)
    );
    ROWS['a room file that changed while it was read'].report();
    // Refused too, by a chat that has no run: the refusal names nothing either.
    chat = randomUUID();
    expect(ROWS['a room file that changed while it was read'].report).toThrow();
    expect(rowsOf('turn.marked')).toHaveLength(1);
    expect(said.flatMap((spy) => spy.mock.calls)).not.toHaveLength(0);
    const text = JSON.stringify([auditRows(), lines(), said.map((spy) => spy.mock.calls)]);
    expect(text).not.toContain('secret-plan');
  });
});
