/**
 * A DorkOS read of a chat's words passes on where they came from (spec `fewer-asks` §8.2.1,
 * option 2): `chat_read`, a received message, and the titles a chat list shows. It is not
 * untrusted in its own right. Each source is judged alone against the trusted list and writes its
 * own `turn.marked` row; a chat of the team's words passes on nothing; an unrecorded set is
 * unknown, which marks. Through the real mark path and audit rows.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { auditEvents, sessionMetadata, type Db } from '@dorkos/db';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { TrustedSource } from '@dorkos/shared/permissions';
import type { RunningChatsResponse } from '@dorkos/shared/running-chats';
import type { StreamEvent } from '@dorkos/shared/types';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import { markRunningTurnOutsider, marksOf, recordTurnLevels } from '../turn-levels.js';
import { noteBridgedSender, setContinuationHoldDb } from '../continuation-hold.js';
import { everSourcesOf, resetLiveOutsiderTurns } from '../live-outsider-turns.js';
import { chatReadSources } from '../chat-outside-words.js';
import { resetCarriedSources } from '../carried-sources.js';
import { resetMarkRecord, setTurnMarkedSink } from '../mark-record/mark-record.js';
import { setTrustedSourcesPort } from '../mark-record/trusted-sources.js';
import { markCallerTurnReadingChats } from '../../capabilities/mark-caller-turn.js';
import { writeTurnMarkedRow } from '../../../record/audit/turn-marked-rows.js';
import { resetChosenTurns } from '../full-autonomy.js';
import { AuditLog } from '../../../record/audit/audit-log.js';
import { AccountIds } from '../../../record/audit/account-ids.js';
import { initAuditTrail, resetAuditTrail } from '../../../record/audit/audit-trail.js';
import { runningChatsTitled } from '../../../conversations/chat-messages/screen/running-chats.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../agent-identity/__tests__/agent-home-fixture.js';

const WREN = '/agents/wren';
const LINEAR: TrustedSource = {
  kind: 'connection',
  connectionId: 'conn-team',
  id: 'ts_aaaaaaaa01',
  addedAt: '2026-12-21T12:00:00.000Z',
};
const linearRead = { kind: 'connector', connectionId: 'conn-team', toolkit: 'linear' } as const;
const webRead = { kind: 'web', tool: 'WebFetch', host: 'example.com' } as const;

let list: unknown[];
let auditDb: Db;
let counter = 0;
const fresh = () => `chat-src-${(counter += 1)}`;

/** Run one real, clean turn of a chat, so it has a recorded level as a live chat does. */
async function turn(sessionId: string, opts: MessageOpts = {}) {
  const runtime = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => 'bypassPermissions'
  );
  for await (const _event of runtime.sendMessage(sessionId, 'hi', { cwd: WREN, ...opts })) {
    // drain
  }
}

/** `chat_read` of `read` from `reader`'s turn, as the capability does it. */
function chatRead(reader: string, read: string) {
  const caller = { sessionId: reader, identity: { agentPath: WREN } };
  markCallerTurnReadingChats(caller, [read], 'chat.read');
}

/** The `turn.marked` rows one chat's turns wrote. */
function rowsOf(sessionId: string) {
  return auditDb
    .select()
    .from(auditEvents)
    .all()
    .filter((row) => row.action === 'turn.marked' && row.sessionId === sessionId)
    .map(
      (row) =>
        (JSON.parse(row.change!) as { field: string; after: Record<string, unknown> }[])[0]!.after
    );
}

beforeEach(() => {
  list = [];
  setTrustedSourcesPort({
    appOf: () => undefined,
    unaskedWritesIn: () => false,
    list: () => list,
    ownerMadeAt: (agentPath) => agentPath === WREN,
  });
  auditDb = createTestDb();
  initAuditTrail({
    log: new AuditLog(auditDb),
    accounts: new AccountIds({ db: auditDb, installId: 'inst-1', readOwnerAccount: () => null }),
  });
  setTurnMarkedSink(writeTurnMarkedRow);
  resetLiveOutsiderTurns();
  resetCarriedSources();
  resetMarkRecord();
  resetChosenTurns();
  registerTestHomes([WREN]);
});
afterEach(() => {
  setContinuationHoldDb(undefined);
  setTrustedSourcesPort(undefined);
  setTurnMarkedSink(undefined);
  resetAuditTrail();
  resetLiveOutsiderTurns();
  resetCarriedSources();
  resetMarkRecord();
  clearTestHomes();
});

describe('chat_read passes on the read chat’s sources (bullet 1)', () => {
  it('passes on nothing from a chat of the team’s words: no mark, no row', async () => {
    const [read, reader] = [fresh(), fresh()];
    await turn(read);
    await turn(reader);
    chatRead(reader, read);
    expect(marksOf(reader, WREN).outsider).not.toBe(true);
    expect(rowsOf(reader)).toEqual([]);
  });

  it('marks the reader with an untrusted source the read chat read, in a row naming the read', async () => {
    const [read, reader] = [fresh(), fresh()];
    await turn(read);
    markRunningTurnOutsider(read, WREN, webRead);
    await turn(reader);
    chatRead(reader, read);
    expect(marksOf(reader, WREN).outsider).toBe(true);
    expect(rowsOf(reader)).toEqual([
      expect.objectContaining({ kind: 'web', tool: 'chat.read', effect: 'gates' }),
    ]);
  });

  it('leaves the reader unmarked when the read chat read only a trusted source, and keeps it', async () => {
    list = [LINEAR];
    const [read, reader] = [fresh(), fresh()];
    await turn(read);
    markRunningTurnOutsider(read, WREN, linearRead);
    await turn(reader);
    chatRead(reader, read);
    expect(marksOf(reader, WREN).outsider).not.toBe(true);
    expect(rowsOf(reader)).toEqual([
      expect.objectContaining({ kind: 'connector', connectionId: 'conn-team', effect: 'trusted' }),
    ]);
    // The reader's history keeps the source, for the check made when it sends (option 1).
    expect(everSourcesOf(reader)).toContainEqual(
      expect.objectContaining({ kind: 'connector', connectionId: 'conn-team' })
    );
  });

  it('marks the reader when the read chat holds a stranger’s words no read names', async () => {
    list = [LINEAR];
    const [read, reader] = [fresh(), fresh()];
    await turn(read);
    // A stranger spoke on its bridge with stranger marking off: the chat holds their words, but
    // its turn was not marked, so nothing names them in its set.
    setContinuationHoldDb(createTestDb());
    noteBridgedSender(read, { bridged: true, marked: false }, false);
    markRunningTurnOutsider(read, WREN, linearRead);
    await turn(reader);
    chatRead(reader, read);
    expect(marksOf(reader, WREN).outsider).toBe(true);
    expect(rowsOf(reader)).toEqual([
      expect.objectContaining({ kind: 'connector', effect: 'trusted' }),
      expect.objectContaining({ kind: 'unknown', effect: 'gates' }),
    ]);
  });

  it('marks the reader as unknown when the read chat’s set was lost, as after a restart', async () => {
    list = [LINEAR];
    const [read, reader] = [fresh(), fresh()];
    await turn(read);
    markRunningTurnOutsider(read, WREN, linearRead);
    markRunningTurnOutsider(read, WREN, webRead);
    // The stored hold outlives the process; the in-memory set does not.
    resetLiveOutsiderTurns();
    await turn(reader);
    chatRead(reader, read);
    expect(marksOf(reader, WREN).outsider).toBe(true);
    expect(rowsOf(reader)).toEqual([
      expect.objectContaining({ kind: 'unknown', tool: 'chat.read', effect: 'gates' }),
    ]);
  });
});

describe('a chat keeps passing on what an earlier turn took, after a clean turn', () => {
  it('a read in turn 1, later turns after it: a reader still carries the read source', async () => {
    const [read, reader] = [fresh(), fresh()];
    await turn(read);
    markRunningTurnOutsider(read, WREN, webRead);
    await turn(read);
    await turn(read);
    await turn(reader);
    chatRead(reader, read);
    expect(marksOf(reader, WREN).outsider).toBe(true);
    expect(rowsOf(reader)).toContainEqual(
      expect.objectContaining({ kind: 'web', host: 'example.com', effect: 'gates' })
    );
  });

  it('a marked start no read names, then a clean turn: a reader after it is marked', async () => {
    const [read, reader] = [fresh(), fresh()];
    await turn(read);
    // A turn that started marked by words nothing names (a carried mark with no recorded hold).
    await turn(read, { turnStarter: 'agent-message', carriedMarks: { outsider: true } });
    await turn(read);
    expect(marksOf(read, WREN).outsider).not.toBe(true);
    await turn(reader);
    chatRead(reader, read);
    expect(marksOf(reader, WREN).outsider).toBe(true);
    expect(rowsOf(reader)).toEqual([expect.objectContaining({ kind: 'unknown', effect: 'gates' })]);
  });
});

describe('history this process never saw passes on unknown', () => {
  it('a restart, then a clean latest turn and no set: a reader is marked unknown', async () => {
    const [read, reader] = [fresh(), fresh()];
    await turn(read);
    // A restart: every in-memory set is gone, and the store holds no record this process wrote.
    resetLiveOutsiderTurns();
    setContinuationHoldDb(createTestDb());
    await turn(reader);
    chatRead(reader, read);
    expect(marksOf(reader, WREN).outsider).toBe(true);
    expect(rowsOf(reader)).toEqual([expect.objectContaining({ kind: 'unknown', effect: 'gates' })]);
  });

  it('a chat that ran before, with a set opened since: a reader is marked unknown', async () => {
    const [read, reader] = [fresh(), fresh()];
    await turn(read);
    resetLiveOutsiderTurns();
    setContinuationHoldDb(createTestDb());
    // Its next clean turns open a set that holds unknown for the turns before.
    await turn(read);
    await turn(read);
    expect(marksOf(read, WREN).outsider).not.toBe(true);
    await turn(reader);
    chatRead(reader, read);
    expect(marksOf(reader, WREN).outsider).toBe(true);
    expect(rowsOf(reader)).toEqual([expect.objectContaining({ kind: 'unknown', effect: 'gates' })]);
  });

  it('a chat whose stored row was born this process and never held passes on nothing', async () => {
    const db = createTestDb();
    setContinuationHoldDb(db);
    const read = fresh();
    db.insert(sessionMetadata)
      .values({ sessionId: read, runtime: null, createdAt: new Date().toISOString() })
      .run();
    await turn(read);
    expect(chatReadSources(read)).toEqual([]);
  });

  it('a chat born this process that read nothing passes on nothing', async () => {
    const [read, never] = [fresh(), fresh()];
    await turn(read);
    expect(chatReadSources(read)).toEqual([]);
    // A chat with no record at all, never run: nothing to pass on.
    expect(chatReadSources(never)).toEqual([]);
  });
});

describe('a chain of chat reads keeps the first source (bullet 13)', () => {
  it('C reads B reads A reads a web page: C still carries the web page', async () => {
    const [a, b, c] = [fresh(), fresh(), fresh()];
    await turn(a);
    markRunningTurnOutsider(a, WREN, webRead);
    await turn(b);
    chatRead(b, a);
    await turn(c);
    chatRead(c, b);
    expect(marksOf(c, WREN).outsider).toBe(true);
    expect(everSourcesOf(c)).toContainEqual(
      expect.objectContaining({ kind: 'web', host: 'example.com' })
    );
    expect(rowsOf(c)).toEqual([expect.objectContaining({ kind: 'web', effect: 'gates' })]);
  });

  it('a trusted source rides the chain unmarked, and marks again once it is no longer trusted', async () => {
    list = [LINEAR];
    const [a, b, c, d] = [fresh(), fresh(), fresh(), fresh()];
    await turn(a);
    markRunningTurnOutsider(a, WREN, linearRead);
    await turn(b);
    chatRead(b, a);
    await turn(c);
    chatRead(c, b);
    expect(marksOf(c, WREN).outsider).not.toBe(true);
    // The owner removes it: the history never narrowed, so the next read is judged afresh.
    list = [];
    await turn(d);
    chatRead(d, c);
    expect(marksOf(d, WREN).outsider).toBe(true);
    expect(rowsOf(d)).toEqual([
      expect.objectContaining({ kind: 'connector', connectionId: 'conn-team', effect: 'gates' }),
    ]);
  });
});

describe('running_chats passes on sources only for the titles it shows (bullet 5)', () => {
  /** What the shown titles pass on, as the capability marks its reader with. */
  const titleSources = (running: RunningChatsResponse, withoutTitles: boolean) =>
    runningChatsTitled(running, withoutTitles).flatMap(chatReadSources);

  /** A list of one chat under one agent, with a title or none, and the chat that started it. */
  const listing = (
    id: string,
    title: string | null,
    startedBy: { id: string; title: string | null } | null = null
  ): RunningChatsResponse => ({
    total: 1,
    agents: [
      {
        agentId: 'a-wren',
        name: 'wren',
        projectPath: WREN,
        count: 1,
        privateCount: 0,
        chats: [{ id, title, link: '', ref: null, state: 'running', spinOff: false, startedBy }],
      },
    ],
    unassigned: { count: 0, privateCount: 0, chats: [] },
  });

  it('a shown title passes on its chat’s sources; ids, states and names pass on nothing', async () => {
    const outside = fresh();
    await turn(outside);
    markRunningTurnOutsider(outside, WREN, webRead);
    expect(titleSources(listing(outside, 'Garden plan'), false)).toEqual([
      expect.objectContaining({ kind: 'web', host: 'example.com' }),
    ]);
    expect(titleSources(listing(outside, null), false)).toEqual([]);
    expect(titleSources(listing(outside, 'Garden plan'), true)).toEqual([]);
  });

  it('a clean chat’s title passes on nothing, and a starter’s shown title passes on its own', async () => {
    const [clean, starter] = [fresh(), fresh()];
    await turn(clean);
    await turn(starter);
    expect(titleSources(listing(clean, 'Garden plan'), false)).toEqual([]);
    markRunningTurnOutsider(starter, WREN, webRead);
    const started = listing(clean, 'Garden plan', { id: starter, title: 'Seed order' });
    expect(titleSources(started, false)).toEqual([expect.objectContaining({ kind: 'web' })]);
  });

  it('a listed chat with no recorded set passes on unknown', async () => {
    const lost = fresh();
    await turn(lost);
    markRunningTurnOutsider(lost, WREN, webRead);
    resetLiveOutsiderTurns();
    expect(titleSources(listing(lost, 'Garden plan'), false)).toEqual([
      expect.objectContaining({ kind: 'unknown' }),
    ]);
  });
});
