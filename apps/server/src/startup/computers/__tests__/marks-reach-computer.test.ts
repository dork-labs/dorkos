/**
 * @vitest-environment node
 *
 * A mark the home puts on a turn that runs on another computer (spec
 * `space-computer-contract` §5.3, §5.6): it is in the copy that computer holds
 * before the words that brought it are handed over, and no later copy of the
 * run is without it, since that computer stops a turn whose copy takes a mark
 * back. The home as startup composes it (`two-computers-rig.ts`).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { RelayCall } from '@dorkos/shared/session-relay-agent-computer';
import { runtimeRegistry } from '../../../services/core/runtime-registry.js';
import { remoteRunRules } from '../../../services/core/hub-relay/rules-copy/remote-run-rules.js';
import {
  resetRunningTurnMarks,
  runAsMarkedCall,
} from '../../../services/core/turn-power/running-turn-marks.js';
import { resetLiveOutsiderTurns } from '../../../services/core/turn-power/live-outsider-turns.js';
import { noteSwitchRead } from '../../../services/core/turn-power/mark-record/switch-reads.js';
import { noteRoomTurnWords } from '../../../services/core/turn-power/outside-words.js';
import { markRunningTurnOutsider, marksOf } from '../../../services/core/turn-power/turn-levels.js';
import { getRunRecord } from '../../../services/runs/index.js';
import { runCarriesOutsiderMark } from '../../../services/runs/turn-levels/run-marks.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../services/runtimes/claude-code/runtime-constants.js';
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
