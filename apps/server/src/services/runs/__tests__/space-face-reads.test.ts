/**
 * What the space face gains for T17b (spec `turns-survive-restarts` §3.4.1),
 * over the real run record and its facts sink: every live run across chats,
 * `watch` telling a change of `waitingOnPerson`, and a failed run's one line.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ulid } from 'ulidx';
import { createTestDb } from '@dorkos/test-utils/db';
import { RUN_FAILURE_MAX_CHARS, RunFactSchema, type RunFact } from '@dorkos/shared/turn-port';
import { wordsReachedAgent } from '@dorkos/shared/run-schemas';
import { finishTargetedTurnsAtRunEnd } from '../../rooms/canvas/targeted-turn-end.js';
import { getRunRecord, installRunRecord, uninstallRunRecord, type RunRecord } from '../index.js';
import { createRunFactsSink } from '../run-facts-sink.js';
import type { TurnRun } from '../run-store.js';
import { holdRun, releaseRun } from '../../session/turn-port/facts.js';

let record: RunRecord;
let report: (fact: RunFact) => void;
const held: string[] = [];

/** A turn the runtime opened in `chat`, now `running`, held by this process as runtime-turn holds it. */
function running(chat: string): string {
  const runId = ulid();
  holdRun(runId);
  held.push(runId);
  report({
    kind: 'started',
    runId,
    sessionId: chat,
    openedBy: 'runtime',
    runtime: 'claude-code',
    runtimeTurnRef: 1,
  });
  return runId;
}

/** Let the watchers' after-commit microtasks run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  installRunRecord(createTestDb(), { epoch: '01BOOTEPOCHFACEREADS0000000' });
  record = getRunRecord()!;
  report = createRunFactsSink(record.store).report;
});

afterEach(() => {
  for (const runId of held.splice(0)) releaseRun(runId);
  uninstallRunRecord();
});

it('liveRuns answers every chat’s live run, and none that has ended', () => {
  const a = running('chat-a');
  const b = running('chat-b');
  report({ kind: 'ended', runId: a, ending: 'completed' });
  expect(record.port.liveRuns().map((run) => [run.sessionId, run.id])).toEqual([['chat-b', b]]);
});

it('watch tells a change of waitingOnPerson, and not a repeat of the same value', async () => {
  const runId = running('chat-a');
  await settle();
  const heard: Pick<TurnRun, 'status' | 'waitingOnPerson'>[] = [];
  record.port.watch(({ status, waitingOnPerson }) => heard.push({ status, waitingOnPerson }));
  report({ kind: 'waiting_on_person', runId });
  report({ kind: 'waiting_on_person', runId });
  await settle();
  report({ kind: 'resumed_from_person', runId });
  await settle();
  expect(heard).toEqual([
    { status: 'running', waitingOnPerson: true },
    { status: 'running', waitingOnPerson: false },
  ]);
});

it('a failed run keeps its one line, marked as outside words, and only a failed ending carries one', () => {
  const failed = running('chat-a');
  report({ kind: 'ended', runId: failed, ending: 'failed', failure: 'The model is overloaded.' });
  expect(record.store.get(failed)?.endingDetail.failure).toEqual({
    text: 'The model is overloaded.',
    fromOutside: true,
  });
  // The contract holds the line to a failed ending, and to its length.
  const ended = { kind: 'ended', runId: ulid() } as const;
  expect(RunFactSchema.safeParse({ ...ended, ending: 'completed', failure: 'no' }).success).toBe(
    false
  );
  const long = 'x'.repeat(RUN_FAILURE_MAX_CHARS + 1);
  expect(RunFactSchema.safeParse({ ...ended, ending: 'failed', failure: long }).success).toBe(
    false
  );
  expect(RunFactSchema.safeParse({ ...ended, ending: 'failed', failure: 'ok' }).success).toBe(true);
});

it('tells a runtime-opened run at its creation, and the chat watchers do nothing with that reading', async () => {
  const heard: TurnRun[] = [];
  record.port.watch((run) => heard.push(run));
  const finished: string[] = [];
  finishTargetedTurnsAtRunEnd(record.port, { finishTargetedTurns: (id) => finished.push(id) });
  const runId = running('chat-a');
  await settle();
  expect(heard.map((run) => [run.id, run.status, run.openedBy])).toEqual([
    [runId, 'running', 'runtime'],
  ]);
  // Heartbeats and Direct chat act only on wordsReachedAgent; the canvas only on `ended`.
  expect(wordsReachedAgent(heard[0]!)).toBe(false);
  expect(finished).toEqual([]);
  report({ kind: 'ended', runId, ending: 'completed' });
  await settle();
  expect(finished).toEqual(['chat-a']);
});
