/**
 * What a chat on an agent computer is held to after it got a new id (step W20 S4a), end to end: a
 * mark raised there or a limit put on at home while the rename waits, is on its way or was taken,
 * reaches the new id too. Parts as in `computer-runless-renames.test.ts`.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  chatComputerBindings,
  eq,
  sessionBirthAllocations,
  sessionConnectionOverrides,
  sessionMetadata,
  sessionNativeBindings,
} from '@dorkos/db';
import type { DeclaredModes } from '@dorkos/shared/permission-semantics';
import {
  chatRenameReporter,
  setRecordSinkSlot,
} from '../../../services/core/record-producer/record-producer.js';
import { chatKeyLimit } from '../../../services/core/turn-power/chat-row/chat-key-limit.js';
import { setChatTurnRecordDb } from '../../../services/core/turn-power/chat-row/chat-turn-record.js';
import { setContinuationHoldDb } from '../../../services/core/turn-power/continuation-hold.js';
import { agentGrantScope } from '../../../services/connectors/execution/agent-grant-scope.js';
import { resetRecordPorts, setRecordPorts } from '../../../services/runs/records/index.js';
import { ChatComputerBindings } from '../../../services/runs/remote-runs/chat-bindings.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../services/runtimes/claude-code/runtime-constants.js';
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
/** The modes of the chat's runtime, as the home has it. */
let modes: DeclaredModes | undefined;

const rename = (from: string, to: string) => chatRenameReporter(() => undefined)(from, to);
/** A turn of the old id is built, which sends its rename once more. */
const renameAgain = () => both.marks.follow(OLD, false, OLD);
const marked = (chat: string) => chatMarksKept(chat).outsider === true;
const taken = () => both.homeIsHere();
type Switch = Partial<typeof sessionConnectionOverrides.$inferInsert>;
/** An account's own switch in one chat, as a person set it there. */
const setSwitch = (chat: string, connectionId: string, own: Switch) =>
  void both.db
    .insert(sessionConnectionOverrides)
    .values({
      sessionId: chat,
      connectionId,
      agentId: AGENT,
      state: 'attached',
      updatedAt: '2026-01-01',
      ...own,
    })
    .run();
/** What the chat's agent may use an account by: all it holds, this chat's own, or why nothing. */
const reaches = (chat: string, connectionId: string) => {
  const scope = agentGrantScope(both.db, {
    agentId: AGENT,
    sessionId: chat,
    connectionId: connectionId as never,
  });
  if (scope.kind === 'denied') return scope.reason;
  const own = both.db
    .select()
    .from(sessionConnectionOverrides)
    .where(eq(sessionConnectionOverrides.sessionId, chat))
    .all();
  return own.some((row) => row.connectionId === connectionId) ? 'this chat’s own' : 'all it holds';
};
type Setting = Pick<
  typeof sessionMetadata.$inferInsert,
  'permissionMode' | 'permissionModeByPerson'
>;
const setSetting = (chat: string, setting: Setting) =>
  void both.db
    .update(sessionMetadata)
    .set(setting)
    .where(eq(sessionMetadata.sessionId, chat))
    .run();
const settingOf = (chat: string) => {
  const key = eq(sessionMetadata.sessionId, chat);
  const row = both.db.select().from(sessionMetadata).where(key).get();
  return [row?.permissionMode, row?.permissionModeByPerson === true];
};
/** The computer restarts: it no longer knows which chat an earlier run ran in. */
const restart = () => {
  both.ranIn.clear();
  both.bootComputer(NEXT_BOOT);
};

beforeEach(() => {
  test += 1;
  [OLD, NEW, LAST] = [`tide-old-${test}`, `tide-new-${test}`, `tide-last-${test}`];
  both = new ComputerAndHome();
  modes = CLAUDE_CODE_CAPABILITIES.permissionModes;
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
    carryRename: remoteRenames(both.db, {
      storeOf: () => both.store,
      native: () => 'none',
      modesOf: () => modes,
    }),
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

it('an account turned off or limited in the chat is so under the new id, and no other is', async () => {
  both.db.$client.pragma('foreign_keys = OFF');
  setSwitch(OLD, 'off', { state: 'detached' });
  setSwitch(OLD, 'limited', {});
  rename(OLD, NEW);
  await taken();
  expect(['off', 'limited', 'untouched'].map((id) => reaches(NEW, id))).toEqual([
    'detached',
    'this chat’s own',
    'all it holds',
  ]);
  expect(reaches(OLD, 'off')).toBe('detached');
});

it.each<[string, Switch, Switch, string]>([
  ['off in the old one', { state: 'detached' }, {}, 'detached'],
  ['off in the new one', {}, { state: 'detached' }, 'detached'],
  [
    'waiting to be settled in the old one',
    { needsReconciliation: true },
    {},
    'needs_reconciliation',
  ],
  [
    'waiting to be settled in the new one',
    {},
    { needsReconciliation: true },
    'needs_reconciliation',
  ],
  ['another agent’s in the old one', { agentId: 'agent-ebb' }, {}, 'other_agent'],
  ['another agent’s in the new one', {}, { agentId: 'agent-ebb' }, 'other_agent'],
])('two ids that both have a switch keep the stricter: %s', async (_what, old, next, reason) => {
  both.db.$client.pragma('foreign_keys = OFF');
  setSwitch(OLD, 'tide', old);
  setSwitch(NEW, 'tide', next);
  rename(OLD, NEW);
  await taken();
  expect(reaches(NEW, 'tide')).toBe(reason);
});

it('a setting a person lowered under the new id holds when the chat is back at its first', async () => {
  setSetting(OLD, { permissionMode: 'bypassPermissions' });
  rename(OLD, NEW);
  await taken();
  expect(settingOf(NEW)).toEqual(['bypassPermissions', false]);
  setSetting(NEW, { permissionMode: 'default', permissionModeByPerson: true });
  rename(NEW, OLD);
  await taken();
  expect(settingOf(OLD)).toEqual(['default', true]);
  expect(settingOf(NEW)).toEqual(['default', true]);
});

it.each<[string, string | null, string | null, string | null]>([
  ['the old one’s, when stricter', 'acceptEdits', 'bypassPermissions', 'acceptEdits'],
  ['its own, when stricter', 'bypassPermissions', 'acceptEdits', 'acceptEdits'],
  ['its own, when as strict', 'default', 'dontAsk', 'dontAsk'],
  ['the old one’s Never ask', 'dontAsk', 'acceptEdits', 'dontAsk'],
  ['the old one’s Plan', 'plan', 'acceptEdits', 'plan'],
  ['none, when neither has one', null, null, null],
  ['the default, when the old one has none', null, 'acceptEdits', 'default'],
  ['the default, when it has none', 'acceptEdits', null, 'default'],
  ['the strictest, when the old one’s is unknown', 'gone', 'acceptEdits', 'default'],
  ['the strictest, when its own is unknown', 'acceptEdits', 'gone', 'default'],
])('an id tied before keeps %s', async (_what, old, own, kept) => {
  rename(OLD, NEW);
  await taken();
  setSetting(OLD, { permissionMode: old });
  setSetting(NEW, { permissionMode: own });
  renameAgain();
  await taken();
  expect(settingOf(NEW)).toEqual([kept, false]);
});

it.each([
  ['old', () => OLD],
  ['new', () => NEW],
])('the strictest setting holds when the %s id has no record', async (_which, gone) => {
  setSetting(OLD, { permissionMode: 'bypassPermissions' });
  rename(OLD, NEW);
  await taken();
  both.db.delete(sessionMetadata).where(eq(sessionMetadata.sessionId, gone())).run();
  renameAgain();
  await taken();
  expect(settingOf(NEW)[0]).toBe('default');
});

it('a setting of another runtime is not compared, and the strictest holds', async () => {
  rename(OLD, NEW);
  await taken();
  const key = eq(chatComputerBindings.sessionId, NEW);
  both.db.update(chatComputerBindings).set({ runtimeType: 'codex' }).where(key).run();
  for (const chat of [OLD, NEW]) setSetting(chat, { permissionMode: 'acceptEdits' });
  renameAgain();
  await taken();
  expect(settingOf(NEW)).toEqual(['default', false]);
});

it('waits, with the old id marked, when two settings differ on a runtime not here', async () => {
  rename(OLD, NEW);
  await taken();
  modes = undefined;
  setSetting(OLD, { permissionMode: 'plan' });
  renameAgain();
  both.connect();
  await vi.waitFor(() => expect(marked(OLD)).toBe(true));
  expect(both.outbox.renamesOwed()).toHaveLength(1);
});

it.each<[string, () => void]>([
  [
    'kept for a chat about to start',
    () =>
      void both.db
        .insert(sessionBirthAllocations)
        .values({
          sessionId: NEW,
          version: 1,
          sourceKind: 'internal',
          createdAt: '2026-01-01',
          internalSource: { kind: 'server-mint', owner: 'chat-start', mintedSessionId: NEW },
        })
        .run(),
  ],
  [
    'placed on this Mac',
    () =>
      void both.db
        .insert(sessionNativeBindings)
        .values({ sessionId: NEW, runtime: 'claude-code', cwd: '/tide', createdAt: '2026-01-01' })
        .run(),
  ],
])('an id %s is not taken, and the old one is marked', async (_what, make) => {
  make();
  rename(OLD, NEW);
  both.connect();
  await vi.waitFor(() => expect(marked(OLD)).toBe(true));
  expect(new ChatComputerBindings(both.db).get(NEW)).toBeUndefined();
});
