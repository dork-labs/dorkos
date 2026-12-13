/**
 * A record about a chat's live run (step W14): built on the chat's live run and
 * its actor, never a replaced run, none once its turn ends or before startup
 * hands in the read, and never failing the work that raised it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComputerRecord } from '@dorkos/shared/computer-records';
import { forgetLiveRuns, holdLiveRun, liveRunOf } from '../../../session/turn-port/live-runs.js';
import { runRecordProducer, setLiveRunRead, setRecordSinkSlot } from '../record-producer.js';

const RUN = '01HZY8X3K7Q4M2N6P9R5T1V0WA';
const NEWER = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WC';
const NOW = 1_765_000_000_000;

let sent: ComputerRecord[];
const warn = vi.fn();

/** A run producer whose records name the run they were built on. */
const produce = () => {
  const report = runRecordProducer('test-run-records', ['activity'], warn, () => NOW);
  return (chatId: string) =>
    report(chatId, ({ runId, actor, at }) => ({
      kind: 'activity',
      actor,
      at,
      runId,
      by: 'dorkos',
      category: 'system',
      eventType: 'test.event',
      summary: 'A test line',
    }));
};

beforeEach(() => {
  sent = [];
  warn.mockReset();
  setRecordSinkSlot({ record: (record) => sent.push(record) });
  setLiveRunRead((chatId) => {
    const runId = liveRunOf(chatId);
    return runId ? { runId, actor: { kind: 'agent', agentId: AGENT } } : undefined;
  });
});
afterEach(() => {
  setLiveRunRead(undefined);
  setRecordSinkSlot(undefined);
  forgetLiveRuns();
});

describe('a record about a chat’s live run', () => {
  it('names the chat’s live run, its actor and the time, and nothing once its turn ends', () => {
    const report = produce();
    const release = holdLiveRun('chat-1', RUN);
    report('chat-1');
    release();
    report('chat-1');
    expect(sent).toEqual([
      expect.objectContaining({ runId: RUN, actor: { kind: 'agent', agentId: AGENT }, at: NOW }),
    ]);
  });

  it('never names a run a newer turn replaced: one live run per chat', () => {
    holdLiveRun('chat-1', RUN);
    holdLiveRun('chat-1', NEWER);
    produce()('chat-1');
    expect(sent.map((record) => record.runId)).toEqual([NEWER]);
  });

  it('sends nothing with no run or before startup hands in the read, and says so once', () => {
    const report = produce();
    report('chat-2');
    report('chat-2');
    holdLiveRun('chat-3', RUN);
    setLiveRunRead(undefined);
    report('chat-3');
    expect(sent).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('never throws into the work that raised it', () => {
    holdLiveRun('chat-1', RUN);
    setRecordSinkSlot(undefined);
    expect(() => produce()('chat-1')).not.toThrow();
    expect(warn).toHaveBeenCalledWith(
      '[record-producer] a record could not be recorded',
      expect.objectContaining({ producer: 'test-run-records' })
    );
  });
});
