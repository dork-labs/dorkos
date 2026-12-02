/**
 * Following a chat's later turns from the run record (DOR-2717; spec
 * `turns-survive-restarts` §3.4.1, T17b part 2c): a runtime-opened run's words
 * reach the follower once it ends, the computer face says whether more may
 * come, and other work opening in the chat ends the follow. Real run record
 * and facts sink; the computer face is a stand-in that answers
 * `holdsBackgroundWork`.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ulid } from 'ulidx';
import { createTestDb } from '@dorkos/test-utils/db';
import type { RunFact } from '@dorkos/shared/turn-port';
import type { StreamEvent } from '@dorkos/shared/types';
import { getRunRecord, installRunRecord, uninstallRunRecord, type RunRecord } from '../index.js';
import { createRunFactsSink } from '../run-facts-sink.js';
import {
  LATE_RUN_WORDS_MAX_CHARS,
  resetLateRunFollowers,
  type LateFollowEnd,
  type LateRun,
} from '../late-runs.js';
import { holdRun, releaseRun } from '../../session/turn-port/facts.js';
import { runEventTeller } from '../../session/turn-port/run-events.js';
import type { ComputerTurnPort } from '../../session/turn-port/index.js';

const CHAT = 'chat-late-1';
let record: RunRecord;
let report: (fact: RunFact) => void;
let holds: boolean;
const held: string[] = [];

/** Let the watchers' after-commit microtasks and the face's answer run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A turn the agent opens by itself: it says `text`, then ends. */
async function agentTurn(
  text: string,
  ending: 'completed' | 'failed' = 'completed'
): Promise<void> {
  const runId = ulid();
  holdRun(runId);
  held.push(runId);
  report({
    kind: 'started',
    runId,
    sessionId: CHAT,
    openedBy: 'runtime',
    runtime: 'claude-code',
    runtimeTurnRef: 1,
  });
  await settle();
  runEventTeller(runId)({ type: 'text_delta', data: { text } } as StreamEvent);
  report({
    kind: 'ended',
    runId,
    ending,
    ...(ending === 'failed' ? { failure: 'The model is overloaded.' } : {}),
  });
  await settle();
}

/** Somebody else's turn opening in the chat: a person's message, say. */
async function othersTurn(): Promise<void> {
  const run = record.store.create({
    chatKey: CHAT,
    status: 'queued',
    openedBy: 'caller',
    origin: null,
  });
  holdRun(run.id);
  held.push(run.id);
  report({
    kind: 'started',
    runId: run.id,
    sessionId: CHAT,
    openedBy: 'caller',
    runtime: 'claude-code',
    runtimeTurnRef: 2,
  });
  await settle();
}

/** Follow the chat, keeping what the follower is handed. */
function follow(opts: { owner?: string; windowMs?: number; sinceMark?: number } = {}) {
  const turns: LateRun[] = [];
  const ends: LateFollowEnd[] = [];
  const stop = record.port.followLateRuns({
    owner: opts.owner ?? 'relay',
    chatId: CHAT,
    windowMs: opts.windowMs ?? 60_000,
    onTurn: (turn) => turns.push(turn),
    onEnd: (reason) => ends.push(reason),
    ...(opts.sinceMark !== undefined ? { sinceMark: opts.sinceMark } : {}),
  });
  return { turns, ends, stop };
}

beforeEach(() => {
  holds = true;
  installRunRecord(createTestDb(), {
    epoch: '01BOOTEPOCHLATERUNS0000000',
    computer: () => ({ holdsBackgroundWork: async () => holds }) as unknown as ComputerTurnPort,
  });
  record = getRunRecord()!;
  report = createRunFactsSink(record.store).report;
});

afterEach(() => {
  resetLateRunFollowers();
  for (const runId of held.splice(0)) releaseRun(runId);
  uninstallRunRecord();
  vi.useRealTimers();
});

it('hands each later turn while the agent holds work, and ends after the one that holds none', async () => {
  const { turns, ends } = follow();
  await agentTurn('Half done.');
  holds = false;
  await agentTurn('All done.');
  await agentTurn('Unrelated chatter.');
  expect(turns).toEqual([
    { text: 'Half done.', continuing: true },
    { text: 'All done.', continuing: false },
  ]);
  expect(ends).toEqual(['final']);
});

it('carries a failed later turn’s line from the run', async () => {
  holds = false;
  const { turns } = follow();
  await agentTurn('Trying again', 'failed');
  expect(turns).toEqual([
    { text: 'Trying again', error: 'The model is overloaded.', continuing: false },
  ]);
});

it('ends when somebody else’s turn opens in the chat, and hands nothing said after', async () => {
  const { turns, ends } = follow();
  await othersTurn();
  await agentTurn('My answer to that person.');
  expect(turns).toEqual([]);
  expect(ends).toEqual(['superseded']);
});

it('ends at once when other work opened between the caller’s turn and the follow', async () => {
  const mark = record.port.lateRunsMark(CHAT);
  await othersTurn();
  const { ends } = follow({ sinceMark: mark });
  expect(ends).toEqual(['superseded']);
});

it('a newer follow of the same kind replaces the older one; another kind keeps its own', async () => {
  const first = follow({ owner: 'relay' });
  const task = follow({ owner: 'task-run' });
  const second = follow({ owner: 'relay' });
  await agentTurn('Done.');
  expect(first.ends).toEqual(['superseded']);
  expect(first.turns).toEqual([]);
  expect(second.turns.map((turn) => turn.text)).toEqual(['Done.']);
  expect(task.turns.map((turn) => turn.text)).toEqual(['Done.']);
});

it('ends as expired when its window passes, and as stopped when the caller stops it', async () => {
  vi.useFakeTimers();
  const expiring = follow({ windowMs: 1_000 });
  vi.advanceTimersByTime(1_001);
  expect(expiring.ends).toEqual(['expired']);
  vi.useRealTimers();
  const stopped = follow({ owner: 'task-run' });
  stopped.stop();
  stopped.stop();
  expect(stopped.ends).toEqual(['stopped']);
});

it('hands the whole of a later turn that opened and spoke before the follow began', async () => {
  holds = false;
  const runId = ulid();
  holdRun(runId);
  held.push(runId);
  report({
    kind: 'started',
    runId,
    sessionId: CHAT,
    openedBy: 'runtime',
    runtime: 'claude-code',
    runtimeTurnRef: 1,
  });
  await settle();
  runEventTeller(runId)({ type: 'text_delta', data: { text: 'Started early, ' } } as StreamEvent);
  const { turns } = follow();
  runEventTeller(runId)({ type: 'text_delta', data: { text: 'finished late.' } } as StreamEvent);
  report({ kind: 'ended', runId, ending: 'completed' });
  await settle();
  expect(turns).toEqual([{ text: 'Started early, finished late.', continuing: false }]);
});

it('keeps a run’s words only while it runs, followed or not, and no more than the cap', async () => {
  holds = false;
  await agentTurn('Nobody follows this one.');
  await settle();
  expect(record.port.lateRunWords.size).toBe(0);
  const { turns } = follow();
  await agentTurn('x'.repeat(LATE_RUN_WORDS_MAX_CHARS + 10));
  await settle();
  expect(turns[0]?.text.length).toBe(LATE_RUN_WORDS_MAX_CHARS);
  expect(record.port.lateRunWords.size).toBe(0);
});
