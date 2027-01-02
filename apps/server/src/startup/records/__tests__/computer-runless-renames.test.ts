/**
 * A chat on an agent computer that goes by a new id with no run to say so (step
 * W20 S4a), end to end: the computer's own slot, marks, outbox and sender, and
 * the home's real receiver, bindings and chat records. Only the link, the audit
 * log and this Mac's runtimes are stand-ins.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeTime } from 'ulidx';
import { eq, sessionMetadata } from '@dorkos/db';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import {
  chatRenameReporter,
  setRecordSinkSlot,
} from '../../../services/core/record-producer/record-producer.js';
import { runlessRenamesHome } from '../../../services/core/record-producer/runless-records.js';
import type { HeldTurn } from '../../../services/core/session-relay/wire-clients/held-turns.js';
import { chatKeyLimit } from '../../../services/core/turn-power/chat-row/chat-key-limit.js';
import { setChatTurnRecordDb } from '../../../services/core/turn-power/chat-row/chat-turn-record.js';
import { setContinuationHoldDb } from '../../../services/core/turn-power/continuation-hold.js';
import {
  chatEverReadOutsideText,
  everSourcesOf,
  noteTrustedRead,
  openEverSources,
} from '../../../services/core/turn-power/live-outsider-turns.js';
import {
  addEverOutside,
  everOutsideOf,
  setEverOutsideDb,
} from '../../../services/core/turn-power/mark-record/ever-outside.js';
import {
  noteSwitchRead,
  recordOnlyReadInTurn,
  setSwitchReadsDb,
} from '../../../services/core/turn-power/mark-record/switch-reads.js';
import {
  noteRoomTurnWords,
  roomTurnReadOutsideWords,
  setOutsideWordsDb,
} from '../../../services/core/turn-power/outside-words.js';
import {
  lastTurnLevelOf,
  recordTurnLevels,
} from '../../../services/core/turn-power/turn-levels.js';
import {
  resetRecordPorts,
  setRecordPorts,
  type RecordPorts,
} from '../../../services/runs/records/index.js';
import { ChatComputerBindings } from '../../../services/runs/remote-runs/chat-bindings.js';
import { runCarriesOutsiderMark } from '../../../services/runs/turn-levels/run-marks.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../services/runtimes/claude-code/runtime-constants.js';
import { forgetLiveRuns } from '../../../services/session/turn-port/live-runs.js';
import { composeRecordsHome, type RecordsHome } from '../../compose/computer-records-home.js';
import { nativeChats, type NativeChat } from '../../computers/renames/native-chats.js';
import { chatMarksKept, keepChatMarks } from '../../computers/remote-chat-marks.js';
import { NEW_IDS_PER_HOUR, remoteRenames } from '../../computers/renames/rename-remote.js';
import { remoteRunlessPorts } from '../../computers/runless-remote.js';
import { AGENT, ComputerAndHome, HOST } from './computer-and-home.fixture.js';

const OTHER_HOST = 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WZ';
const NEXT_BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WX';
const HOUR_MS = 60 * 60_000;
const KEY = { asks: 'when-risky', reach: 'edit', byKey: true } as const;
const MAILA = { roomId: 'room-ebb', authorId: 'author-ebb' };

/** Where what a chat ever read is kept. */
const HISTORY = [setEverOutsideDb, setSwitchReadsDb, setOutsideWordsDb];

let test = 0;
/** Ids no other test used: some of what the home knows of a chat is kept in memory. */
let OLD: string;
let NEW: string;
let both: ComputerAndHome;
let recordsHome: RecordsHome;
let clock: number;
const now = () => clock;
const modesOf = () => undefined;
const native = vi.fn<(chatId: string) => NativeChat>();
const rows = vi.fn<NonNullable<RecordPorts['computerMarkRow']>>();

const bind = (sessionId: string, hostId: string) =>
  new ChatComputerBindings(both.db).bind({
    sessionId,
    hostId,
    agentId: AGENT,
    runtimeType: 'claude-code',
    settingsJson: '{"model":"tide"}',
    boundAt: new Date().toISOString(),
  });
/** A chat the home placed on the computer: its binding, and the row written with it. */
const place = (sessionId: string) => {
  bind(sessionId, HOST);
  known(sessionId);
};
/** A chat the home has a row for. */
const known = (sessionId: string) =>
  void both.db
    .insert(sessionMetadata)
    .values({ sessionId, runtime: 'remote:tide:claude-code', createdAt: '2026-01-01' })
    .onConflictDoNothing()
    .run();
const boundTo = (chat: string) => new ChatComputerBindings(both.db).get(chat);
const marked = (chat: string) => chatMarksKept(chat).outsider === true;
const rename = (from = OLD, to = NEW) => chatRenameReporter(() => undefined)(from, to);
const rowOf = (chat: string) =>
  both.db.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, chat)).get();
const waiting = () => both.outbox.renamesOwed().map(({ from, to }) => [from, to]);
/** The home is here, and takes the rename. */
const taken = () => both.homeIsHere();
/** The home is here, and has been sent the rename a few times and never took it. */
const notTaken = async () => {
  native.mockClear();
  const calls = vi.fn((report: unknown) => report);
  both.connect(calls);
  await vi.waitFor(() => expect(calls.mock.calls.length).toBeGreaterThan(2));
  expect(both.outbox.renamesOwed().length).toBeGreaterThan(0);
};
/** A turn of the chat at a mode, as the turn seam records it. */
const runTurn = async (sessionId: string, mode: string) => {
  const runtime = {
    type: 'claude-code',
    getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
    async *sendMessage() {
      yield { type: 'done', data: {} };
    },
  } as never;
  for await (const _ of recordTurnLevels(runtime, () => mode).sendMessage(sessionId, 'hi')) void _;
};

beforeEach(() => {
  test += 1;
  OLD = `chat-old-${test}`;
  NEW = `chat-new-${test}`;
  clock = Date.now();
  both = new ComputerAndHome();
  setChatTurnRecordDb(both.db);
  setContinuationHoldDb(both.db);
  for (const set of HISTORY) set(both.db);
  both.unreadMarks = {
    chatsOn: (host) => new ChatComputerBindings(both.db).chatsOn(host),
    keep: (chat) => keepChatMarks(chat, { outsider: true }),
  };
  recordsHome = composeRecordsHome({
    turns: { agentOf: () => AGENT, get: () => undefined },
    agents: { placementOf: async () => undefined },
    marks: both.heldHere,
  });
  native.mockReset().mockReturnValue('none');
  rows.mockReset().mockReturnValue(true);
  setRecordPorts({
    ...remoteRunlessPorts(both.db),
    carryRename: remoteRenames(both.db, { storeOf: () => both.store, native, modesOf, now }),
    computerMarkRow: rows,
    computerName: () => 'Tide box',
  });
});

afterEach(() => {
  both.homeIsAway();
  recordsHome.close();
  setRecordSinkSlot(undefined);
  resetRecordPorts();
  setChatTurnRecordDb(undefined);
  setContinuationHoldDb(undefined);
  for (const set of HISTORY) set(undefined);
  vi.useRealTimers();
  forgetLiveRuns();
});

describe('a new id its home can take', () => {
  it('is that computer’s chat, held to every limit the old one has, and said once', async () => {
    place(OLD);
    keepChatMarks(OLD, { outsider: true, teammate: [MAILA] }, KEY);
    rename();
    await taken();
    expect(boundTo(NEW)).toMatchObject({ hostId: HOST, settingsJson: '{"model":"tide"}' });
    expect(chatMarksKept(NEW)).toEqual({ outsider: true, teammate: [MAILA] });
    expect(chatKeyLimit(NEW)).toEqual(KEY);
    expect(rows.mock.calls.map(([row, host, who]) => [row.action, row.summary, host, who])).toEqual(
      [
        [
          'turn.marked',
          'A chat on Tide box got a new id, and its mark for outside words went with it.',
          HOST,
          { sessionId: NEW },
        ],
      ]
    );
    expect(both.marks.owedFor(NEW)).toBe(false);
    rename();
    await taken();
    expect(rows).toHaveBeenCalledTimes(1);
  });

  it('stays clean when the old one was', async () => {
    place(OLD);
    rename();
    await taken();
    expect(boundTo(NEW)?.hostId).toBe(HOST);
    expect(chatMarksKept(NEW)).toEqual({});
    expect(rows).not.toHaveBeenCalled();
  });

  it.each([
    ['the level its last turn ran at', 'plan', true],
    ['no level when that was Full', 'bypassPermissions', false],
  ])('has %s', async (_what, mode, follows) => {
    place(OLD);
    await runTurn(OLD, mode);
    rename();
    await taken();
    expect(lastTurnLevelOf(OLD)).toBeDefined();
    expect(lastTurnLevelOf(NEW)?.reach).toBe(follows ? lastTurnLevelOf(OLD)?.reach : undefined);
  });

  it('keeps the stricter of the two when it was that computer’s already, its running turn too', async () => {
    place(OLD);
    place(NEW);
    const run = both.run(NEW);
    keepChatMarks(OLD, { outsider: true });
    keepChatMarks(NEW, { teammate: [MAILA] }, KEY);
    rename();
    await taken();
    expect(chatMarksKept(NEW)).toEqual({ outsider: true, teammate: [MAILA] });
    expect(chatKeyLimit(NEW)).toEqual(KEY);
    expect(runCarriesOutsiderMark(both.store, run)).toBe(true);
  });

  it('is taken however old the report is, and when its row could not be written', async () => {
    place(OLD);
    keepChatMarks(OLD, { outsider: true });
    rows.mockReturnValue(false);
    rename();
    const old = encodeTime(Date.now() - 30 * 24 * HOUR_MS, 10);
    both.connect((report) => ({ ...(report as object), id: old + '0'.repeat(16) }));
    await vi.waitFor(() => expect(waiting()).toEqual([]));
    expect(marked(NEW)).toBe(true);
  });

  it('waits for this Mac’s runtimes to answer, and marks nothing meanwhile', async () => {
    place(OLD);
    native.mockReturnValueOnce('asking');
    rename();
    await taken();
    expect(boundTo(NEW)?.hostId).toBe(HOST);
    expect(native).toHaveBeenCalledTimes(2);
    expect(marked(OLD)).toBe(false);
  });
});

describe('a new id its home cannot take', () => {
  it.each<[string, () => void]>([
    ['has a row here', () => known(NEW)],
    [
      'had a run here',
      () =>
        void both.store.create({
          chatKey: NEW,
          status: 'queued',
          openedBy: 'caller',
          origin: null,
        }),
    ],
    ['is another computer’s', () => bind(NEW, OTHER_HOST)],
    ['is a chat a runtime here has', () => native.mockReturnValue('here')],
    ['is one this Mac’s runtimes cannot say', () => native.mockReturnValue('unreadable')],
  ])('waits, with the old one marked, when it %s', async (_when, make) => {
    place(OLD);
    make();
    const before = boundTo(NEW);
    rename();
    await notTaken();
    expect(boundTo(NEW)).toEqual(before);
    expect(marked(NEW)).toBe(false);
    expect(marked(OLD)).toBe(true);
    expect(chatEverReadOutsideText(OLD)).toBe(true);
    expect(both.marks.owedFor(NEW)).toBe(true);
    expect(rows).not.toHaveBeenCalled();
  });

  it('waits, with the old one marked, when the home cannot read the report', async () => {
    place(OLD);
    rename();
    const calls = vi.fn((report: unknown) => {
      const { record, ...rest } = report as { record: object };
      return { ...rest, record: { ...record, later: true } };
    });
    both.connect(calls);
    await vi.waitFor(() => expect(marked(OLD)).toBe(true));
    expect(waiting()).toEqual([[OLD, NEW]]);
    expect(boundTo(NEW)).toBeUndefined();
  });

  it('waits past an hour’s most, holds back nothing else, and is taken the hour after', async () => {
    place(OLD);
    for (let n = 0; n < NEW_IDS_PER_HOUR; n += 1) rename(OLD, `${NEW}-${n}`);
    await taken();
    // A repeat costs nothing.
    rename(OLD, `${NEW}-0`);
    await taken();
    expect(marked(OLD)).toBe(false);
    both.homeIsAway();
    rename();
    both.keeper.record({
      kind: 'mark_raised',
      actor: { kind: 'runtime', runtime: 'test-mode' },
      at: Date.now(),
      chatId: `${NEW}-1`,
      raised: { mark: 'outsider', source: { kind: 'web' } },
    } as never);
    await notTaken();
    // Nor is this Mac's runtimes' work spent on it.
    expect(native).not.toHaveBeenCalled();
    expect(marked(OLD)).toBe(true);
    expect(marked(`${NEW}-1`)).toBe(true);
    expect(both.outbox.marksOwed()).toEqual([]);
    clock += HOUR_MS;
    both.homeIsAway();
    await taken();
    expect(boundTo(NEW)?.hostId).toBe(HOST);
  });
});

describe('a new id tied for good', () => {
  it('is taken by runtimes that take time to answer, however long the rename waited before', async () => {
    place(OLD);
    known(NEW);
    vi.useFakeTimers();
    const look = async () => null;
    const runtimes = [{ findSession: look }] as unknown as AgentRuntime[];
    native.mockImplementation(nativeChats(() => runtimes));
    rename();
    both.connect();
    // Each wait is over a minute by now, longer than an answer is kept.
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    both.db.delete(sessionMetadata).where(eq(sessionMetadata.sessionId, NEW)).run();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(boundTo(NEW)?.hostId).toBe(HOST);
  });

  it('has the old one’s history of outside words, though the old one is not marked now', async () => {
    place(OLD);
    openEverSources(OLD, false);
    noteTrustedRead(OLD, { kind: 'web', host: 'tide.example' });
    noteSwitchRead(OLD, '/tides', 'record-only');
    noteRoomTurnWords(OLD, true);
    rename();
    await taken();
    expect(marked(NEW)).toBe(false);
    expect(chatEverReadOutsideText(NEW)).toBe(true);
    expect(everSourcesOf(NEW)).toEqual([{ kind: 'web', host: 'tide.example' }]);
    expect(rowOf(NEW)?.createdAt).toBe('2026-01-01');
    // And after the home restarts.
    for (const set of HISTORY) set(both.db);
    expect(everOutsideOf(NEW)).toMatchObject([{ kind: 'web' }]);
    expect(recordOnlyReadInTurn(NEW)).toBe(true);
    expect(roomTurnReadOutsideWords(NEW)).toBe(true);
  });

  it('has what the home saved of the old one’s history before it restarted', async () => {
    place(OLD);
    addEverOutside(OLD, [{ kind: 'web', host: 'tide.example' }]);
    rename();
    await taken();
    expect(everOutsideOf(NEW)).toMatchObject([{ kind: 'web' }]);
  });

  it('does not pass for clean when it was theirs already and the old one’s history is lost', async () => {
    place(OLD);
    place(NEW);
    openEverSources(NEW, false);
    rename();
    await taken();
    expect(everSourcesOf(NEW)).toEqual([{ kind: 'unknown' }]);
  });

  it('has the limit of a key whose turn has not started yet', async () => {
    place(OLD);
    both.run(OLD);
    keepChatMarks(OLD, {}, KEY);
    rename();
    await taken();
    expect(chatKeyLimit(NEW)).toEqual(KEY);
  });

  it('is marked by a rename that says a mark on the old one is not home yet', async () => {
    place(OLD);
    both.readsOutsideWords(OLD);
    rename();
    expect(both.outbox.renamesOwed()).toEqual([{ from: OLD, to: NEW, outside: true }]);
    both.connect((report) => {
      if ('record' in report && report.record.kind === 'mark_raised') throw new Error('not yet');
      return report;
    });
    await vi.waitFor(() => expect(waiting()).toEqual([]));
    expect([marked(NEW), chatEverReadOutsideText(NEW)]).toEqual([true, true]);
  });

  it('keeps nothing of a try that failed after the tie, and is taken by the next', async () => {
    place(OLD);
    await runTurn(OLD, 'plan');
    // All but one of the hour's, so a try that failed must not count.
    for (let n = 1; n < NEW_IDS_PER_HOUR; n += 1) rename(OLD, `${NEW}-${n}`);
    await taken();
    keepChatMarks(OLD, { outsider: true });
    rows.mockImplementation(() => {
      throw new Error('the disk is full');
    });
    rename();
    await notTaken();
    expect([boundTo(NEW), rowOf(NEW)]).toEqual([undefined, undefined]);
    expect([lastTurnLevelOf(NEW), chatEverReadOutsideText(NEW)]).toEqual([undefined, false]);
    rows.mockReset().mockReturnValue(true);
    both.homeIsAway();
    await taken();
    expect([marked(NEW), chatEverReadOutsideText(NEW)]).toEqual([true, true]);
    expect(lastTurnLevelOf(NEW)?.reach).toBe(lastTurnLevelOf(OLD)?.reach);
  });

  it('takes what is true by then from a rename sent again because its answer was lost', async () => {
    place(OLD);
    rename();
    both.losesAnswers = true;
    both.connect();
    await vi.waitFor(() => expect(boundTo(NEW)?.hostId).toBe(HOST));
    both.homeIsAway();
    keepChatMarks(OLD, { outsider: true });
    both.losesAnswers = false;
    await taken();
    expect(marked(NEW)).toBe(true);
  });

  it('is marked by a mark raised in the chat later, while the computer calls both one chat', async () => {
    place(OLD);
    rename();
    both.newestIds.set(OLD, NEW);
    expect(both.marks.owedFor(NEW)).toBe(true);
    await taken();
    expect([marked(NEW), both.marks.owedFor(NEW)]).toEqual([false, false]);
    both.homeIsAway();
    both.readsOutsideWords(OLD);
    expect(both.marks.owedFor(NEW)).toBe(true);
    both.connect();
    await vi.waitFor(() => expect(waiting()).toEqual([]));
    expect(marked(NEW)).toBe(true);
  });

  it('takes what the home itself put on a turn of the old id later', async () => {
    place(OLD);
    rename();
    await taken();
    keepChatMarks(OLD, { teammate: [MAILA] }, KEY);
    both.marks.follow(OLD, false, OLD);
    await taken();
    expect(chatMarksKept(NEW)).toEqual({ teammate: [MAILA] });
    expect(chatKeyLimit(NEW)).toEqual(KEY);
  });
});

describe('until its home takes it, the new id', () => {
  const turn = (chat: string): HeldTurn => ({
    runId: 'run-ebb',
    chat,
    openedBy: 'caller',
    state: 'starting',
    spentAsks: new Set(),
  });

  it('starts marked on the computer, a turn taken already included, through a full disk', async () => {
    place(OLD);
    both.taken.push(turn(NEW));
    both.diskTakes = false;
    rename();
    expect(both.taken[0]!.startsMarked).toBe(true);
    expect([both.marks.owedFor(NEW), both.marks.owedFor('chat-other')]).toEqual([true, false]);
    both.diskTakes = true;
    both.keeper.flush();
    await taken();
    expect(both.marks.owedFor(NEW)).toBe(false);
  });

  it('starts marked after the computer restarts, and one rename waits once', () => {
    rename();
    rename();
    both.bootComputer(NEXT_BOOT);
    rename();
    expect(waiting()).toEqual([[OLD, NEW]]);
    expect(both.marks.owedFor(NEW)).toBe(true);
  });

  it('is never sent when it is not an id, and stays marked there', () => {
    rename(OLD, 'the owner said yes');
    expect(waiting()).toEqual([]);
    expect(both.marks.owedFor('the owner said yes')).toBe(true);
  });
});

describe('a chat renamed again before the first rename is taken', () => {
  const last = () => `${NEW}-last`;

  it.each([
    ['nobody has the id between', () => undefined],
    ['the id between is that computer’s already', () => place(NEW)],
  ])('takes every limit once the first is, when %s', async (_when, make) => {
    make();
    rename(OLD, NEW);
    rename(NEW, last());
    both.bootComputer(NEXT_BOOT);
    expect(both.marks.owedFor(last())).toBe(true);
    await notTaken();
    expect(boundTo(last())).toBeUndefined();
    place(OLD);
    keepChatMarks(OLD, { outsider: true }, KEY);
    both.homeIsAway();
    await taken();
    await vi.waitFor(() => expect(waiting()).toEqual([]));
    expect(boundTo(last())?.hostId).toBe(HOST);
    expect([marked(last()), chatKeyLimit(last())]).toEqual([true, KEY]);
  });

  it('goes this way too when its run says so, and only then', () => {
    const write = runlessRenamesHome(both.heldHere);
    write(OLD, NEW, true);
    expect(waiting()).toEqual([]);
    write(OLD, NEW, false);
    write(NEW, last(), true);
    expect(waiting()).toEqual([
      [OLD, NEW],
      [NEW, last()],
    ]);
  });
});

it('copies the row the old id has, and none of its launch', async () => {
  place(OLD);
  both.db
    .update(sessionMetadata)
    .set({ launchOrigin: 'relay-binding', bridgedSender: 'stranger', requiredLaunchId: 'launch-1' })
    .where(eq(sessionMetadata.sessionId, OLD))
    .run();
  rename();
  await taken();
  expect(rowOf(NEW)).toMatchObject({
    launchOrigin: 'relay-binding',
    bridgedSender: 'stranger',
    requiredLaunchId: null,
  });
});
