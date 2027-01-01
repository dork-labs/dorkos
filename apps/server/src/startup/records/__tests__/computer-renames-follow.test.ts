/**
 * What a chat on an agent computer is held to after it got a new id (step W20 S4a), end to end: a
 * mark raised there or a limit put on at home while the rename waits, is on its way or was taken,
 * reaches the new id too. Parts as in `computer-runless-renames.test.ts`.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { sessionMetadata } from '@dorkos/db';
import {
  chatRenameReporter,
  setRecordSinkSlot,
} from '../../../services/core/record-producer/record-producer.js';
import { chatKeyLimit } from '../../../services/core/turn-power/chat-row/chat-key-limit.js';
import { setChatTurnRecordDb } from '../../../services/core/turn-power/chat-row/chat-turn-record.js';
import { setContinuationHoldDb } from '../../../services/core/turn-power/continuation-hold.js';
import { resetRecordPorts, setRecordPorts } from '../../../services/runs/records/index.js';
import { ChatComputerBindings } from '../../../services/runs/remote-runs/chat-bindings.js';
import { forgetLiveRuns } from '../../../services/session/turn-port/live-runs.js';
import { composeRecordsHome, type RecordsHome } from '../../compose/computer-records-home.js';
import { chatMarksKept, keepChatMarks } from '../../computers/remote-chat-marks.js';
import { remoteRenames } from '../../computers/renames/rename-remote.js';
import { remoteRunlessPorts } from '../../computers/runless-remote.js';
import { AGENT, ComputerAndHome, HOST } from './computer-and-home.fixture.js';

const NEXT_BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WX';
const KEY = { asks: 'when-risky', reach: 'edit', byKey: true } as const;

let test = 0;
/** Ids no other test used: some of what the home knows of a chat is kept in memory. */
let OLD: string;
let NEW: string;
let LAST: string;
let both: ComputerAndHome;
let recordsHome: RecordsHome;

const rename = (from: string, to: string) => chatRenameReporter(() => undefined)(from, to);
const marked = (chat: string) => chatMarksKept(chat).outsider === true;
const taken = () => both.homeIsHere();
/** The computer restarts: it no longer knows which chat an earlier run ran in. */
const restart = () => {
  both.ranIn.clear();
  both.bootComputer(NEXT_BOOT);
};

beforeEach(() => {
  test += 1;
  [OLD, NEW, LAST] = [`tide-old-${test}`, `tide-new-${test}`, `tide-last-${test}`];
  both = new ComputerAndHome();
  setChatTurnRecordDb(both.db);
  setContinuationHoldDb(both.db);
  both.unreadMarks = {
    chatsOn: (host) => new ChatComputerBindings(both.db).chatsOn(host),
    keep: (chat) => keepChatMarks(chat, { outsider: true }),
  };
  recordsHome = composeRecordsHome({
    turns: { agentOf: () => AGENT, get: () => undefined },
    agents: { placementOf: async () => undefined },
    marks: both.heldHere,
  });
  setRecordPorts({
    ...remoteRunlessPorts(both.db),
    carryRename: remoteRenames(both.db, { storeOf: () => both.store, native: () => 'none' }),
    computerMarkRow: () => true,
    computerName: () => 'Tide box',
  });
  new ChatComputerBindings(both.db).bind({
    sessionId: OLD,
    hostId: HOST,
    agentId: AGENT,
    runtimeType: 'claude-code',
    settingsJson: '{}',
    boundAt: new Date().toISOString(),
  });
  both.db
    .insert(sessionMetadata)
    .values({ sessionId: OLD, runtime: 'remote:tide:claude-code', createdAt: '2026-01-01' })
    .run();
});

afterEach(() => {
  both.homeIsAway();
  recordsHome.close();
  setRecordSinkSlot(undefined);
  resetRecordPorts();
  setChatTurnRecordDb(undefined);
  setContinuationHoldDb(undefined);
  forgetLiveRuns();
});

it.each([
  ['the same boot', () => undefined],
  ['a restart of the computer', () => restart()],
])('a mark raised while the rename waits reaches each new id, after %s', async (_when, then) => {
  rename(OLD, NEW);
  rename(NEW, LAST);
  both.readsOutsideWords(OLD);
  then();
  await taken();
  expect([marked(OLD), marked(NEW), marked(LAST)]).toEqual([true, true, true]);
  expect(both.marks.owedFor(LAST)).toBe(false);
});

it('a key’s limit put on while the answer is on its way reaches the new id', async () => {
  rename(OLD, NEW);
  both.onAnswer = () => {
    both.onAnswer = undefined;
    keepChatMarks(OLD, {}, KEY);
    both.marks.follow(OLD, false, OLD);
  };
  await taken();
  expect(chatKeyLimit(NEW)).toEqual(KEY);
});

it('a mark raised when only the first rename was taken reaches the last id', async () => {
  rename(OLD, NEW);
  await taken();
  both.homeIsAway();
  rename(NEW, LAST);
  both.readsOutsideWords(OLD);
  await taken();
  expect([marked(NEW), marked(LAST)]).toEqual([true, true]);
});

it('a key’s limit put on once the chat was back at its first id reaches the other one', async () => {
  rename(OLD, NEW);
  rename(NEW, OLD);
  await taken();
  keepChatMarks(OLD, {}, KEY);
  both.marks.follow(OLD, false, OLD);
  rename(OLD, NEW);
  await taken();
  expect(chatKeyLimit(NEW)).toEqual(KEY);
});

it('another chat’s mark left by an earlier boot marks no clean chat', async () => {
  rename(OLD, NEW);
  both.readsOutsideWords(LAST);
  restart();
  await taken();
  expect([marked(OLD), marked(NEW)]).toEqual([false, false]);
});

it('leaves a clean chat clean, with nothing owed', async () => {
  rename(OLD, NEW);
  both.marks.follow(OLD, false, OLD);
  await taken();
  both.marks.follow(NEW, false, NEW);
  expect([marked(NEW), both.marks.owedFor(NEW), both.outbox.heads()]).toEqual([false, false, []]);
});
