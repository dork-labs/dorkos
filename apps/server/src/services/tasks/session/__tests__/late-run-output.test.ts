/**
 * A run's later words are credited to the run (DOR-2717): an agent that hands
 * work to a background helper answers in a turn it starts itself later. Real
 * run-terminal hook, real run record and facts sink (spec
 * `turns-survive-restarts` §3.4.1, T17b part 2c); the computer face is a
 * stand-in that answers `holdsBackgroundWork`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ulid } from 'ulidx';
import type { StreamEvent } from '@dorkos/shared/types';
import type { RunFact } from '@dorkos/shared/turn-port';
import { createTestDb } from '@dorkos/test-utils/db';
import { TaskStore } from '../../task-store.js';
import { createRunTerminalListener } from '../../run-terminal-broadcaster.js';
import {
  getRunRecord,
  installRunRecord,
  turnPort,
  uninstallRunRecord,
  type RunRecord,
} from '../../../runs/index.js';
import { createRunFactsSink } from '../../../runs/run-facts-sink.js';
import { resetLateRunFollowers } from '../../../runs/late-runs.js';
import { holdRun, releaseRun } from '../../../session/turn-port/facts.js';
import { runEventTeller } from '../../../session/turn-port/run-events.js';
import type { ComputerTurnPort } from '../../../session/turn-port/index.js';

vi.mock('../../../notifications/emitters/run-completed.js', () => ({
  notifyRunCompleted: vi.fn().mockResolvedValue(undefined),
}));

/** Let the watchers' microtasks and the face's answers settle. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

let counter = 0;

describe('a run whose agent reports back after its turn ended', () => {
  let store: TaskStore;
  let record: RunRecord;
  let report: (fact: RunFact) => void;
  let sessionId: string;
  let holds: boolean;
  const held: string[] = [];

  beforeEach(() => {
    counter += 1;
    sessionId = `late-run-session-${counter}`;
    holds = true;
    installRunRecord(createTestDb(), {
      epoch: '01BOOTEPOCHLATEOUTPUT00000',
      computer: () => ({ holdsBackgroundWork: async () => holds }) as unknown as ComputerTurnPort,
    });
    record = getRunRecord()!;
    report = createRunFactsSink(record.store).report;
    store = new TaskStore(createTestDb());
    store.setOnRunTerminal(createRunTerminalListener(null, { store, turns: turnPort }));
  });

  afterEach(() => {
    resetLateRunFollowers();
    for (const runId of held.splice(0)) releaseRun(runId);
    uninstallRunRecord();
  });

  /** Create a run and finish it the way both dispatch paths do. */
  function finishRun(status: 'completed' | 'cancelled' = 'completed'): string {
    const task = store.createTask({
      name: `late-${counter}`,
      description: 'test',
      prompt: 'check the build',
      filePath: `/tmp/tasks/late-${counter}/SKILL.md`,
    });
    const run = store.createRun(task.id, 'scheduled');
    store.recordRunExecution(run.id, { runtime: 'claude-code' });
    store.updateRun(run.id, {
      status,
      finishedAt: new Date().toISOString(),
      outputSummary: 'Started a helper on it; I will report back.',
      sessionId,
    });
    return run.id;
  }

  /** A turn the agent opens by itself in the run's chat: it says `text`, then ends. */
  async function agentTurn(text: string): Promise<void> {
    const runId = ulid();
    holdRun(runId);
    held.push(runId);
    report({
      kind: 'started',
      runId,
      sessionId,
      openedBy: 'runtime',
      runtime: 'claude-code',
      runtimeTurnRef: 1,
    });
    await flush();
    runEventTeller(runId)({ type: 'text_delta', data: { text } } as StreamEvent);
    report({ kind: 'ended', runId, ending: 'completed' });
    await flush();
  }

  it('adds what the agent said later to the run it belongs to', async () => {
    const runId = finishRun();
    await flush();
    holds = false;
    await agentTurn('The build is green.');

    const output = store.getRun(runId)?.outputSummary ?? '';
    expect(output).toContain('Started a helper on it');
    expect(output).toContain('The build is green.');
    // The outcome the run settled to is not rewritten by a later turn.
    expect(store.getRun(runId)?.status).toBe('completed');
  });

  it('keeps following while the agent still holds work, and stops when it holds none', async () => {
    const runId = finishRun();
    await flush();
    await agentTurn('Half done.');
    holds = false;
    await agentTurn('All done.');
    await agentTurn('Unrelated chatter.');

    const output = store.getRun(runId)?.outputSummary ?? '';
    expect(output).toContain('Half done.');
    expect(output).toContain('All done.');
    expect(output).not.toContain('Unrelated chatter.');
  });

  it('follows nothing for a run whose agent holds no work, or a cancelled run', async () => {
    holds = false;
    const quiet = finishRun();
    await flush();
    holds = true;
    const cancelled = finishRun('cancelled');
    await flush();
    await agentTurn('Something later.');
    expect(store.getRun(quiet)?.outputSummary).not.toContain('Something later.');
    expect(store.getRun(cancelled)?.outputSummary).not.toContain('Something later.');
  });

  it('credits nothing said after somebody else gave the session new work', async () => {
    const runId = finishRun();
    await flush();
    // A person opens the run's conversation and asks something of their own.
    const theirs = record.store.create({
      chatKey: sessionId,
      status: 'queued',
      openedBy: 'caller',
      origin: null,
    });
    holdRun(theirs.id);
    held.push(theirs.id);
    report({
      kind: 'started',
      runId: theirs.id,
      sessionId,
      openedBy: 'caller',
      runtime: 'claude-code',
      runtimeTurnRef: 2,
    });
    await flush();
    await agentTurn('My answer to that person.');

    expect(store.getRun(runId)?.outputSummary).not.toContain('My answer to that person.');
  });

  it('credits a later turn that opened while the run was still asking whether more may come', async () => {
    // Every ask waits on the same answer, given once the turn has opened.
    let answer: (holds: boolean) => void = () => undefined;
    const answered = new Promise<boolean>((resolve) => (answer = resolve));
    installRunRecord(createTestDb(), {
      epoch: '01BOOTEPOCHLATEOUTPUT00001',
      computer: () => ({ holdsBackgroundWork: () => answered }) as unknown as ComputerTurnPort,
    });
    record = getRunRecord()!;
    report = createRunFactsSink(record.store).report;
    const runId = finishRun();
    // The agent opens its report before the computer has answered.
    const turnId = ulid();
    holdRun(turnId);
    held.push(turnId);
    report({
      kind: 'started',
      runId: turnId,
      sessionId,
      openedBy: 'runtime',
      runtime: 'claude-code',
      runtimeTurnRef: 1,
    });
    await flush();
    runEventTeller(turnId)({
      type: 'text_delta',
      data: { text: 'Opened in the gap.' },
    } as StreamEvent);
    answer(true);
    await flush();
    report({ kind: 'ended', runId: turnId, ending: 'completed' });
    await flush();

    expect(store.getRun(runId)?.outputSummary).toContain('Opened in the gap.');
  });

  it('keeps no more than a bounded amount of later output, however much the agent says', async () => {
    const runId = finishRun();
    await flush();
    const settled = store.getRun(runId)!.outputSummary!.length;
    for (let i = 0; i < 5; i += 1) await agentTurn('x'.repeat(800));

    const output = store.getRun(runId)!.outputSummary!;
    // Separators included: the bound is on everything added after the summary.
    expect(output.length - settled).toBe(1000);
    expect(output).toContain('Reported later: x');
  });
});
