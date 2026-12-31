/**
 * Every row the computer side's mark records end in (spec `computer-side-starts-alone` §5.5, C23b
 * part 3), through the ports boot wires: the `turn.mark_refused` row, and the `turn.marked` rows of
 * a read, a cleared chat's read, a read whose file changed and a chat's rename. Each is still
 * written with no live run, with no agent named and in a turn the agent started itself, and a write
 * that fails never fails the work that caused it. In a chat with no known run at all, a refusal and
 * a rename write theirs as DorkOS, and a read is refused, which is a row too. The lines that need no run are proven beside this
 * file (`own-folder-rows.test.ts`, `full-load-rows.test.ts`).
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  asc,
  activityEvents,
  auditEvents,
  eq,
  sessionMetadata,
  turnRuns,
  type Db,
} from '@dorkos/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import type { StreamEvent } from '@dorkos/shared/types';
import { logger } from '../../../lib/logger.js';
import { setAgentHomeRegistry } from '../../../services/core/agent-identity/agent-home.js';
import { setSessionAgentSources } from '../../../services/core/agent-identity/session-agent.js';
import { registerTestHomes } from '../../../services/core/agent-identity/__tests__/agent-home-fixture.js';
import {
  chatRenameReporter,
  setLiveRunRead,
  setRunlessRenameWriter,
} from '../../../services/core/record-producer/record-producer.js';
import { setContinuationHoldDb } from '../../../services/core/turn-power/continuation-hold.js';
import { noteChainOriginAtStart } from '../../../services/core/turn-power/turn-start-marks.js';
import { setMarkedFullActivity } from '../../../services/core/turn-power/full-autonomy.js';
import { turnLetOutsideTextThrough } from '../../../services/core/turn-power/chat-outside-words.js';
import { setOutsideTextPort } from '../../../services/core/turn-power/mark-record/outside-text-switch.js';
import { resetSwitchReads } from '../../../services/core/turn-power/mark-record/switch-reads.js';
import { setRoomAttachmentReadSources } from '../../../services/core/turn-power/mark-record/own-room-words.js';
import { noteLaunchHome } from '../../../services/core/turn-power/turn-rules/launch-home.js';
import { markRunningTurnOutsider, marksOf } from '../../../services/core/turn-power/turn-levels.js';
import { ActivityService } from '../../../services/record/activity/activity-service.js';
import { runWithAuditActor } from '../../../services/record/audit/audit-context.js';
import { AccountIds } from '../../../services/record/audit/account-ids.js';
import { AuditLog } from '../../../services/record/audit/audit-log.js';
import { initAuditTrail, resetAuditTrail } from '../../../services/record/audit/audit-trail.js';
import {
  createRecordWriters,
  resetRecordPorts,
  type RecordWriters,
} from '../../../services/runs/records/index.js';
import { mintLocalRecordFrom } from '../../../services/runs/records/from.js';
import { recordPorts } from '../../../services/runs/records/ports.js';
import { createRunBackgroundWork } from '../../../services/runs/run-background-work.js';
import { createRunFactsSink } from '../../../services/runs/run-facts-sink.js';
import { RunStore } from '../../../services/runs/run-store.js';
import { outsideTextHookMatcher } from '../../../services/runtimes/claude-code/tool-gate/outside-text-hook.js';
import {
  reportMarkRefused,
  setRunlessRefusalWriter,
} from '../../../services/runtimes/shared/policy/mark-refusal-report.js';
import {
  reportClearedRead,
  reportOutsideRead,
  reportReadEnded,
} from '../../../services/runtimes/shared/policy/mark-report.js';
import { resetMessageDispatcher } from '../../../services/session/message-dispatcher.js';
import { subscribeRuntimeTurns } from '../../../services/session/runtime-turns/runtime-turn.js';
import {
  linkSessionId,
  resetSessionKeys,
} from '../../../services/session/resolution/session-key-registry.js';
import { getOrCreateProjector } from '../../../services/session/session-state-projector.js';
import { setTurnFactsSink } from '../../../services/session/turn-port/facts.js';
import { forgetLiveRuns, holdLiveRun } from '../../../services/session/turn-port/live-runs.js';
import { liveRunReadOf } from '../live-run-read.js';
import { wireRecordPorts } from '../record-ports.js';
import { wireRunlessMarks } from '../runless-marks.js';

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
      setRoomAttachmentReadSources(() => ({ sources: [], saved: [], unchanged: () => false }));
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
  setContinuationHoldDb(db);
});

afterEach(() => {
  vi.restoreAllMocks();
  setMarkedFullActivity(undefined);
  setRoomAttachmentReadSources(undefined);
  setOutsideTextPort(undefined);
  resetSwitchReads();
  setAgentHomeRegistry(undefined);
  setSessionAgentSources(undefined);
  resetSessionKeys();
  setTurnFactsSink(undefined);
  setLiveRunRead(undefined);
  setContinuationHoldDb(undefined);
  setRunlessRefusalWriter(undefined);
  setRunlessRenameWriter(undefined);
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
  it('a refusal a mark caused: is kept on an earlier boot’s last run', async () => {
    const name = 'a refusal a mark caused';
    startRun()();
    forgetLiveRuns();
    boot(LATER_EPOCH);
    ROWS[name].report();
    await expectWrittenOnce(name);
  });

  /** Report inside a person's request, as a hook its launch started runs; the row is never theirs. */
  const inARequest = (report: () => void) =>
    runWithAuditActor(
      { actor: { accountId: 'acct-made-up', kind: 'person', name: 'Robin Vale' }, surface: 'http' },
      report
    );
  const DORKOS = { id: 'system', name: 'DorkOS' };

  it('a refusal a mark caused: is written each time, as DorkOS, when no run was ever known', () => {
    inARequest(ROWS['a refusal a mark caused'].report);
    ROWS['a refusal a mark caused'].report();
    const rows = rowsOf('turn.mark_refused');
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row).toMatchObject({
        actorId: DORKOS.id,
        actorName: DORKOS.name,
        sessionId: chat,
      });
      expect(JSON.stringify(row)).toContain('held-folders');
    }
  });

  it('a read in a chat with several readers takes the strict side of each', () => {
    const other = '/agents/other';
    const web = { kind: 'web', tool: 'WebFetch', host: 'example.com' } as const;
    noteLaunchHome(chat, HOME, { sent: HOME, named: true });
    startRun();
    const asks = new Set<string | undefined>();
    setOutsideTextPort({ stopAt: (home) => (asks.has(home) ? 'ask' : 'off') });
    noteChainOriginAtStart(chat, undefined, { asks: 'never', reach: 'everything' });
    reportOutsideRead(chat, web);
    expect(marksOf(chat, undefined).outsider).not.toBe(true);
    noteLaunchHome(chat, other, { sent: undefined, named: false });
    resetSwitchReads();
    expect(turnLetOutsideTextThrough(randomUUID(), other)).toBe(false);
    reportOutsideRead(chat, web);
    expect(marksOf(chat, undefined).outsider).toBe(true);
    for (const home of [HOME, other]) {
      expect(turnLetOutsideTextThrough(randomUUID(), home)).toBe(true);
    }
    resetSwitchReads();
    asks.add(HOME);
    reportOutsideRead(chat, web);
    expect(turnLetOutsideTextThrough(randomUUID(), HOME)).toBe(false);
    expect(turnLetOutsideTextThrough(randomUUID(), other)).toBe(true);
  });

  it('a read after a launch that named no agent counts for the agent the chat’s record holds', () => {
    const web = { kind: 'web', tool: 'WebFetch', host: 'example.com' } as const;
    db.insert(sessionMetadata)
      .values({ sessionId: chat, createdAt: '2026-01-01T00:00:00.000Z', agentPath: HOME })
      .run();
    startRun(null);
    setOutsideTextPort({ stopAt: () => 'off' });
    noteChainOriginAtStart(chat, undefined, { asks: 'never', reach: 'everything' });
    noteLaunchHome(chat, undefined, { sent: undefined, named: false });
    reportOutsideRead(chat, web);
    expect(marksOf(chat, undefined).outsider).toBe(true);
    expect(marksOf(undefined, HOME).outsider).toBe(true);
    expect(turnLetOutsideTextThrough(randomUUID(), HOME)).toBe(true);
  });

  it('a room file read before a rename is checked again under the chat’s new id', () => {
    setRoomAttachmentReadSources(() => ({ sources: [], saved: [], unchanged: () => false }));
    const [born, now] = [chat, randomUUID()];
    const read = { kind: 'file-place', tool: 'Read', place: 'room-attachments' } as const;
    recordPorts().outsider!(born, HOME, { ...read, path: ROOM_FILE }, 'call-1');
    linkSessionId(born, now);
    expect(marksOf(now, undefined).outsider).not.toBe(true);
    recordPorts().readEnded!(now, 'call-1');
    expect(marksOf(now, undefined).outsider).toBe(true);
    expect(rowsOf('turn.marked')).toHaveLength(1);
  });

  it.each(READS)('%s: is refused before it runs, with no mark row', (name) => {
    expect(ROWS[name].report).toThrow('could not be marked');
    expect(ROWS[name].written()).toBe(0);
  });

  /** What the Claude Code hook answers a read, launched by a caller that claims to be an agent. */
  const hookAnswer = (tool: string, input: Record<string, unknown>) =>
    outsideTextHookMatcher(() => chat, '/agents/claimed').hooks[0]!(
      {
        hook_event_name: 'PreToolUse',
        session_id: chat,
        transcript_path: '',
        cwd: '/work',
        tool_name: tool,
        tool_input: input,
        tool_use_id: 'call-1',
      },
      'call-1',
      { signal: new AbortController().signal }
    );
  const DENIED = { hookSpecificOutput: { permissionDecision: 'deny' } };

  it('a read the Claude Code hook refuses: writes the refusal’s row, as DorkOS', async () => {
    expect(await hookAnswer('WebFetch', { url: 'https://example.com/a' })).toMatchObject(DENIED);
    const rows = rowsOf('turn.mark_refused');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorName: DORKOS.name, sessionId: chat });
    expect(JSON.stringify(rows)).toContain('unmarked-read');
    expect(JSON.stringify(rows)).toContain('WebFetch');
    expect(rowsOf('turn.marked')).toEqual([]);
  });

  it('holds no path, tool input or odd tool name in any row', async () => {
    const odd = 'mcp__notes__read secret-plan at /work/private';
    await hookAnswer('WebFetch', { url: 'https://example.com/secret-plan' });
    await hookAnswer('Bash', { command: 'curl https://example.com/secret-plan > /work/private' });
    await hookAnswer(odd, { path: '/work/private/secret-plan.txt' });
    reportMarkRefused(chat, odd, 'held-folders');
    ROWS['a marked chat’s rename'].report();
    expect(rowsOf('turn.mark_refused')).toHaveLength(4);
    const text = JSON.stringify([auditRows(), lines()]);
    for (const word of ['secret-plan', '/work', 'curl', 'mcp__notes']) {
      expect(text).not.toContain(word);
    }
    // The odd name goes in by its digest, whose hex the audit log hides as it hides any long token.
    expect(text.match(/sha256:/g)!.length).toBeGreaterThanOrEqual(2);
  });

  it.each<[string, () => void]>([
    [
      'holds',
      () =>
        db
          .insert(sessionMetadata)
          .values({ sessionId: chat, createdAt: '2026-01-01T00:00:00.000Z', agentPath: HOME })
          .run(),
    ],
    ['places in its folder', () => setSessionAgentSources({ liveCwd: () => HOME })],
    ['last launched as', () => noteLaunchHome(chat, HOME)],
  ])('names the agent the chat’s own record %s, never the caller’s claim', async (_how, place) => {
    place();
    inARequest(ROWS['a refusal a mark caused'].report);
    await hookAnswer('WebFetch', { url: 'https://example.com/a' });
    inARequest(ROWS['a marked chat’s rename'].report);
    const carried = rowsOf('turn.marked').filter((row) => row.sessionId === renamedTo);
    const rows = [...rowsOf('turn.mark_refused'), ...carried];
    expect(rows).toHaveLength(2 + carried.length);
    expect(carried).not.toHaveLength(0);
    expect(rows.map((row) => [row.actorKind, row.actorName])).toEqual(
      rows.map(() => ['agent', 'demo'])
    );
    expect(JSON.stringify(rows)).not.toContain('claimed');
  });

  it.each([
    [
      'the row cannot be saved',
      () => db.$client.exec('DROP TABLE audit_events; DROP TABLE session_metadata;'),
    ],
    [
      'the writer throws',
      () =>
        setRunlessRefusalWriter(() => {
          throw new Error('disk full');
        }),
    ],
    ['there is no writer', () => setRunlessRefusalWriter(undefined)],
  ])('still refuses the call when %s', async (_why, lose) => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    lose();
    expect(await hookAnswer('WebFetch', { url: 'https://example.com/a' })).toMatchObject(DENIED);
    expect(ROWS['a refusal a mark caused'].report).not.toThrow();
    expect(ROWS['an outside read'].report).toThrow('could not be marked');
  });

  it('a marked chat’s rename: keeps the mark when its row cannot be saved', () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    db.$client.exec('DROP TABLE audit_events; DROP TABLE session_metadata;');
    setContinuationHoldDb(undefined);
    expect(ROWS['a marked chat’s rename'].report).not.toThrow();
    expect(marksOf(renamedTo!, undefined).outsider).toBe(true);
  });

  it('a marked chat’s rename: writes the new id’s row, as DorkOS, and carries the mark', () => {
    inARequest(ROWS['a marked chat’s rename'].report);
    expect(ROWS['a marked chat’s rename'].written()).toBe(1);
    const row = rowsOf('turn.marked').find((r) => r.sessionId === renamedTo);
    expect(row).toMatchObject({ actorId: DORKOS.id, actorName: DORKOS.name });
    expect(marksOf(renamedTo!, undefined).outsider).toBe(true);
  });

  it('an unmarked chat’s rename: writes nothing', () => {
    chatRenameReporter(warn)(chat, randomUUID());
    expect(rowsOf('turn.marked')).toEqual([]);
  });

  it.each(['a run', 'a chat record'])(
    'a marked chat’s rename onto an id with %s of its own: writes nothing there',
    (has) => {
      const mine = chat;
      const theirs = (chat = randomUUID());
      if (has === 'a run') {
        startRun()();
        wireRunlessMarks(db, () => store);
      } else
        db.insert(sessionMetadata)
          .values({ sessionId: theirs, createdAt: '2026-01-01T00:00:00.000Z' })
          .run();
      markRunningTurnOutsider(mine, HOME, { kind: 'web', tool: 'WebFetch', host: 'example.com' });
      chatRenameReporter(warn)(mine, theirs);
      expect(marksOf(theirs, undefined).outsider).not.toBe(true);
      expect(rowsOf('turn.marked').filter((r) => r.sessionId === theirs)).toEqual([]);
    }
  );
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
