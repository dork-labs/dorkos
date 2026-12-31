/**
 * @vitest-environment node
 *
 * A mark the home puts on a turn that runs on another computer (spec
 * `space-computer-contract` §5.3, §5.6): it is in the copy that computer holds
 * before the words that brought it are handed over, and no later copy of the
 * run is without it, since that computer stops a turn whose copy takes a mark
 * back. The home as startup composes it (`two-computers-rig.ts`).
 */
import { ulid } from 'ulidx';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { RelayCall } from '@dorkos/shared/session-relay-agent-computer';
import { runtimeRegistry } from '../../../services/core/runtime-registry.js';
import { remoteRunRules } from '../../../services/core/hub-relay/rules-copy/remote-run-rules.js';
import {
  resetRunningTurnMarks,
  runAsMarkedCall,
} from '../../../services/core/turn-power/running-turn-marks.js';
import { sendingChatHolds } from '../../../services/core/turn-power/chat-outside-words.js';
import { resetLiveOutsiderTurns } from '../../../services/core/turn-power/live-outsider-turns.js';
import { noteSwitchRead } from '../../../services/core/turn-power/mark-record/switch-reads.js';
import { noteRoomTurnWords } from '../../../services/core/turn-power/outside-words.js';
import { markRunningTurnOutsider, marksOf } from '../../../services/core/turn-power/turn-levels.js';
import { getRunRecord } from '../../../services/runs/index.js';
import { runCarriesOutsiderMark } from '../../../services/runs/turn-levels/run-marks.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../services/runtimes/claude-code/runtime-constants.js';
import { chatMarksKept } from '../remote-chat-marks.js';
import { TestHome, type LinkedBox } from './two-computers-rig.js';

vi.setConfig({ testTimeout: 60_000 });

let home: TestHome;
beforeAll(async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
  });
  home = await TestHome.start();
  runtimeRegistry.setDb(home.db);
  runtimeRegistry.register({
    type: 'claude-code',
    getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
    getInternalSessionId: () => undefined,
    renameSession: async () => undefined,
  } as unknown as AgentRuntime);
}, 60_000);
afterEach(() => {
  home.onTool = undefined;
  home.retire();
});
afterAll(() => {
  home?.stop();
  vi.useRealTimers();
});

type Said = { runId: string; chat: string; agentId: string };

/** The turn calls the home's one tool; the answer, still on its way. */
const calls = (box: LinkedBox, said: Said) =>
  box.call({
    op: 'tools.call',
    agentId: said.agentId,
    sessionId: said.chat,
    runId: said.runId,
    tool: 'probe_read',
    input: { name: 'ledger' },
    marks: {},
  } as unknown as RelayCall);

/** The rules the computer holds for a run now. */
const heldBy = (box: LinkedBox, runId: string) => box.rules.validCopy(runId)?.copy.rules;

/** A person's own message, typed in the chat. */
const TYPED = {
  launcher: { kind: 'person' },
  chatBox: { window: 'window-made-up' },
} as never;

describe('a mark a tool on the home raises in a turn elsewhere', () => {
  it.each([
    {
      what: 'an outside read',
      raise: (chat: string, path?: string) => markRunningTurnOutsider(chat, path),
      held: { marks: { outsider: true, teammate: [] }, outsideText: { chatRead: true } },
    },
    {
      what: 'a read the person’s setting lets through',
      raise: (chat: string, path?: string) => noteSwitchRead(chat, path, 'off'),
      held: { outsideText: { letThrough: true } },
    },
  ])('is held by the computer before the answer to $what arrives', async ({ raise, held }) => {
    const { a, agentId } = await home.twoComputers();
    const said = home.say(agentId, 'Tidy the workshop.');
    await home.begin(a, said);
    home.onTool = raise;
    const asAnswered = calls(a, said).then((answer) => ({
      text: JSON.stringify(answer),
      held: heldBy(a, said.runId),
    }));
    const answered = await home.answer(asAnswered);
    expect(answered.text).toContain('ledger');
    expect(answered.held).toMatchObject(held);
  });

  it('stays in every later copy, and on the run’s own row', async () => {
    const { a, agentId } = await home.twoComputers();
    const said = home.say(agentId, 'Tidy the workshop.');
    await home.begin(a, said);
    home.onTool = (chat, path) => {
      markRunningTurnOutsider(chat, path);
      noteSwitchRead(chat, path, 'off');
      noteRoomTurnWords(chat, true);
    };
    await home.answer(calls(a, said));
    // The home's own notes go, as another turn of the chat or a restart takes them.
    resetLiveOutsiderTurns();
    noteRoomTurnWords(said.chat, false);
    await home.pass(65_000);
    expect(heldBy(a, said.runId)).toMatchObject({
      marks: { outsider: true },
      outsideText: { letThrough: true, note: true },
    });
    expect(runCarriesOutsiderMark(getRunRecord()!.store, said.runId)).toBe(true);
  });

  it('keeps the words back when the computer does not take it', async () => {
    const { a, agentId } = await home.twoComputers();
    const said = home.say(agentId, 'Tidy the workshop.');
    await home.begin(a, said);
    home.onTool = (chat, path) => markRunningTurnOutsider(chat, path);
    a.refusesRules = true;
    const answer = JSON.stringify(await home.answer(calls(a, said)));
    expect(answer).toContain('call_answer_withheld');
    expect(answer).not.toContain('ledger');
  });
});

describe('a mark that is one call’s alone', () => {
  it('is in no copy that call has signed', async () => {
    const { a, agentId } = await home.twoComputers();
    const said = home.say(agentId, 'Tidy the workshop.');
    await home.begin(a, said);
    const before = heldBy(a, said.runId);
    await home.answer(
      runAsMarkedCall(
        { sessionId: said.chat, agentPath: home.homeOf(agentId), primaryOf: (id) => id },
        async () => {
          expect(marksOf(said.chat, home.homeOf(agentId)).outsider).toBe(true);
          expect(await remoteRunRules()!.pauseChanged(agentId, false)).toEqual([said.runId]);
        }
      )
    );
    await home.pass(65_000);
    expect(heldBy(a, said.runId)).toEqual(before);
  });
});

describe('a person’s own message after a turn that read outside words', () => {
  it('starts with no mark and keeps its rules as they were', async () => {
    const { a, agentId } = await home.twoComputers();
    const first = home.say(agentId, 'Read the news.');
    await home.begin(a, first);
    home.onTool = (chat, path) => {
      markRunningTurnOutsider(chat, path);
      noteSwitchRead(chat, path, 'off');
    };
    await home.answer(calls(a, first));
    home.onTool = undefined;
    await home.answer(a.fact({ kind: 'ended', runId: first.runId, ending: 'completed' } as never));

    const next = home.say(agentId, 'Now sweep.', first.chat, TYPED);
    await home.until(() => a.ran(next.runId), 60_000);
    const atStart = heldBy(a, next.runId);
    await home.begin(a, next);
    await home.pass(65_000);

    expect(atStart?.marks).toEqual({ outsider: false, teammate: [] });
    expect(atStart?.outsideText).toEqual({ note: false, letThrough: false, chatRead: false });
    expect(heldBy(a, next.runId)).toEqual(atStart);
  });

  it('still carries one that landed before it started, when it is sent again', async () => {
    const { a, agentId } = await home.twoComputers();
    const said = home.say(agentId, 'Now sweep.', undefined, TYPED);
    await home.until(() => a.ran(said.runId), 60_000);
    markRunningTurnOutsider(said.chat, home.homeOf(agentId));
    noteSwitchRead(said.chat, undefined, 'off');
    await home.pass(1_000);
    a.restart();
    // The new boot gets the agent once the lease its last one held is over.
    expect(a.ran(said.runId)).toBe(false);
    await home.until(() => a.ran(said.runId), 900_000);
    const again = { marks: { outsider: true }, outsideText: { letThrough: true } };
    expect(heldBy(a, said.runId)).toMatchObject(again);
    await home.begin(a, said);
    await home.pass(65_000);
    expect(heldBy(a, said.runId)).toMatchObject(again);
  });

  it('is sent again with the mark on its row, when the home remembers no other', async () => {
    const { a, agentId } = await home.twoComputers();
    const said = home.say(agentId, 'Now sweep.', undefined, TYPED);
    await home.until(() => a.ran(said.runId), 60_000);
    markRunningTurnOutsider(said.chat, home.homeOf(agentId));
    await home.pass(1_000);
    a.restart();
    // What a restarted home has: the run's row, and nothing it kept in memory.
    remoteRunRules()!.prune((runId) => runId !== said.runId);
    resetRunningTurnMarks();
    await home.until(() => a.ran(said.runId), 900_000);
    expect(heldBy(a, said.runId)?.marks.outsider).toBe(true);
  });

  it('starts with one that landed on a message cancelled before it started', async () => {
    const { a, agentId } = await home.twoComputers();
    const first = home.say(agentId, 'Now sweep.', undefined, TYPED);
    await home.until(() => a.ran(first.runId), 60_000);
    noteSwitchRead(first.chat, undefined, 'off');
    await home.pass(1_000);
    const { store } = getRunRecord()!;
    store.move(home.run(first.runId), 'cancelled', { leaseUntil: null, endedAt: store.stamp() });
    const next = home.say(agentId, 'Mop instead.', first.chat, TYPED);
    // Its very first copy has it, not one sent after the home forgot the cancelled run.
    await home.until(() => a.ran(next.runId), 60_000);
    expect(heldBy(a, next.runId)?.outsideText.letThrough).toBe(true);
  });

  it('takes one that lands before it started, and keeps it', async () => {
    const { a, agentId } = await home.twoComputers();
    const said = home.say(agentId, 'Now sweep.', undefined, TYPED);
    await home.until(() => a.ran(said.runId), 60_000);
    // What an earlier turn left running, reading late.
    noteSwitchRead(said.chat, undefined, 'off');
    await home.pass(1_000);
    expect(heldBy(a, said.runId)?.outsideText.letThrough).toBe(true);
    await home.begin(a, said);
    await home.pass(65_000);
    expect(heldBy(a, said.runId)?.outsideText.letThrough).toBe(true);
  });
});

describe('an outside mark the home cannot read', () => {
  /** A computer reports a mark in words only a newer home knows. */
  const reports = (box: LinkedBox, said: object, id = ulid()) =>
    home.answer(
      box.call({
        op: 'records.put',
        id,
        bootId: box.bootId,
        record: { kind: 'mark_raised', ...said, raised: { mark: 'made_up' } },
      } as unknown as RelayCall)
    );
  const ends = (box: LinkedBox, runId: string) =>
    home.answer(box.fact({ kind: 'ended', runId, ending: 'completed' } as never));

  it('marks its run’s chat and is taken, so the person’s second message after a restart is clean', async () => {
    const { a, agentId } = await home.twoComputers();
    const first = home.say(agentId, 'Read the news.');
    const other = home.say(agentId, 'Tidy the workshop.');
    await home.begin(a, first);
    await home.begin(a, other);
    expect(await reports(a, { runId: first.runId })).toMatchObject({ ok: true });
    expect(chatMarksKept(first.chat).outsider).toBe(true);
    expect(chatMarksKept(other.chat).outsider).toBeUndefined();
    await home.pass(1_000);
    expect(heldBy(a, first.runId)?.marks.outsider).toBe(true);
    await ends(a, first.runId);
    a.restart();
    for (const words of ['Now sweep.', 'Now mop.']) {
      const next = home.say(agentId, words, first.chat, TYPED);
      await home.until(() => a.ran(next.runId), 900_000);
      await home.begin(a, next);
      expect(heldBy(a, next.runId)?.marks.outsider).toBe(false);
      await ends(a, next.runId);
    }
    expect(chatMarksKept(first.chat).outsider).toBeUndefined();
    // What it sends another chat is still held: the words may be in it yet.
    expect(sendingChatHolds(first.chat, true)).toBe(true);
    expect(sendingChatHolds(other.chat, true)).toBe(false);
  });

  it('marks its run too, once that is over', async () => {
    const { a, agentId } = await home.twoComputers();
    const said = await home.turn(a, agentId);
    expect(await reports(a, { runId: said.runId })).toMatchObject({ ok: true });
    expect(runCarriesOutsiderMark(getRunRecord()!.store, said.runId)).toBe(true);
    expect(chatMarksKept(said.chat).outsider).toBe(true);
  });

  it('is taken though one chat’s row can never be saved: the others are marked, and its last run', async () => {
    const { a, agentId } = await home.twoComputers();
    const [stuck, other] = [home.say(agentId, 'Sweep.'), home.say(agentId, 'Mop.')];
    await home.begin(a, stuck);
    await home.begin(a, other);
    await ends(a, stuck.runId);
    home.db.$client.exec(`CREATE TRIGGER stuck_row BEFORE UPDATE ON session_metadata
      WHEN OLD.session_id = '${stuck.chat}' BEGIN SELECT RAISE(ABORT, 'made up'); END`);
    try {
      expect(await reports(a, {})).toMatchObject({ ok: true });
    } finally {
      home.db.$client.exec('DROP TRIGGER stuck_row');
    }
    const { store } = getRunRecord()!;
    expect(chatMarksKept(other.chat).outsider).toBe(true);
    expect(runCarriesOutsiderMark(store, other.runId)).toBe(true);
    expect(runCarriesOutsiderMark(store, stuck.runId)).toBe(true);
  });

  it('is taken though a chat whose row can never be saved has no run that started', async () => {
    const { a, agentId } = await home.twoComputers();
    const [unseen, unsent, good] = ['Sweep.', 'Dust.', 'Mop.'].map((w) => home.say(agentId, w));
    await home.begin(a, good!);
    await home.until(() => a.ran(unseen!.runId), 60_000);
    const { store } = getRunRecord()!;
    // As if it had never left the line.
    home.db.$client
      .prepare(
        `UPDATE turn_runs SET status = 'queued', owner_epoch = NULL, permission_ceiling = NULL,
         rules_version = 0 WHERE id = ?`
      )
      .run(unsent!.runId);
    const writes = [
      ['UPDATE', 'OLD'],
      ['INSERT', 'NEW'],
    ];
    for (const [write, row] of writes)
      home.db.$client.exec(`CREATE TRIGGER stuck_${write} BEFORE ${write} ON session_metadata
        WHEN ${row}.session_id IN ('${unseen!.chat}', '${unsent!.chat}')
        BEGIN SELECT RAISE(ABORT, 'made up'); END`);
    try {
      expect(await reports(a, {})).toMatchObject({ ok: true });
    } finally {
      for (const [write] of writes) home.db.$client.exec(`DROP TRIGGER stuck_${write}`);
    }
    expect(store.get(unseen!.runId)?.startedAt).toBeNull();
    expect(chatMarksKept(good!.chat).outsider).toBe(true);
    expect(runCarriesOutsiderMark(store, unseen!.runId)).toBe(true);
    expect(runCarriesOutsiderMark(store, unsent!.runId)).toBe(false);
  });

  it('marks every chat on that computer once, and no other’s, when it names none of its runs', async () => {
    const { a, agentId } = await home.twoComputers();
    const elsewhere = await home.twoComputers();
    const [one, two] = [home.say(agentId, 'Sweep.'), home.say(agentId, 'Mop.')];
    const theirs = home.say(elsewhere.agentId, 'Dust.');
    await home.begin(a, one);
    await home.begin(a, two);
    await home.begin(elsewhere.a, theirs);
    await ends(a, two.runId);
    const id = ulid();
    expect(await reports(a, { runId: theirs.runId }, id)).toMatchObject({ ok: true });
    const marked = () =>
      [one, two, theirs].map(({ chat }) => chatMarksKept(chat).outsider === true);
    expect(marked()).toEqual([true, true, false]);
    // Its live turn too, not only the chat.
    expect(runCarriesOutsiderMark(getRunRecord()!.store, one.runId)).toBe(true);
    const clean = home.say(agentId, 'Mop again.', two.chat, TYPED);
    await home.begin(a, clean);
    await home.settle();
    expect(marked()).toEqual([true, false, false]);
    expect(await reports(a, { runId: theirs.runId }, id)).toMatchObject({ ok: true });
    expect(marked()).toEqual([true, false, false]);
  });
});
