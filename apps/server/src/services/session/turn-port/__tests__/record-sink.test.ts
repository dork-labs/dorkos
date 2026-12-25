/**
 * Every record kind a producer reports has a sink that takes it, or the boot
 * fails naming the producer and the kind (spec `computer-side-starts-alone`
 * §5.5, R4 per kind, step C13-1). The no-sink case keeps its own error, tested
 * in `runs/__tests__/run-background-work.test.ts`. A record is never dropped.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { COMPUTER_RECORD_KINDS } from '@dorkos/shared/computer-records';
import type { StreamEvent } from '@dorkos/shared/types';
import { logger } from '../../../../lib/logger.js';
import { linkingFactsSink, setLocalRecords } from '../../../runs/run-bindings.js';
import { createRecordWriters } from '../../../runs/records/index.js';
import { openLocalRecords } from '../../../runs/records/local-records.js';
import { createRunBackgroundWork } from '../../../runs/run-background-work.js';
import { RunStore } from '../../../runs/run-store.js';
import { reportBackgroundWork } from '../background-work.js';
import {
  recordProducer,
  RecordSinkMissingError,
} from '../../../core/record-producer/record-producer.js';
import {
  RecordKindUntakenError,
  requireRecordSink,
  setTurnFactsSink,
  type TurnFactsSink,
} from '../facts.js';

const EPOCH = '01BOOTEPOCH000000000000000';

let store: RunStore;
let db: ReturnType<typeof createTestDb>;

/** A sink that writes records and takes only `kinds`. */
function sinkTaking(kinds: readonly string[]): TurnFactsSink {
  return {
    report: () => undefined,
    dispatcher: {} as TurnFactsSink['dispatcher'],
    record: () => undefined,
    takes: (kind) => kinds.includes(kind),
  };
}

// As this Mac's boot does (`wireRecordPorts`).
setLocalRecords(openLocalRecords);

beforeEach(() => {
  db = createTestDb();
  store = new RunStore(db, { epoch: EPOCH });
});

afterEach(() => setTurnFactsSink(undefined));

describe('a boot with record producers and no sink that takes records', () => {
  it('fails with the same plain error as before C13, naming every producer', () => {
    recordProducer('tool-use', ['tool_use']);
    setTurnFactsSink(undefined);
    let thrown: unknown;
    try {
      requireRecordSink();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).constructor).toBe(Error);
    expect((thrown as Error).message).toMatch(
      /^No facts sink takes records, but these record producers are loaded: (?:[a-z-]+, )*tool-use(?:, [a-z-]+)*\.$/
    );
  });
});

describe('a boot whose producers report a kind no sink takes fails, naming both (R4)', () => {
  it('names the producer and the kind', () => {
    recordProducer('tool-use', ['tool_use']);
    setTurnFactsSink(sinkTaking(['background_work_registered']));
    expect(() => requireRecordSink()).toThrow(RecordKindUntakenError);
    expect(() => requireRecordSink()).toThrow('tool-use reports tool_use; no sink takes it');
  });

  it('counts a sink that does not say what it takes as taking only background work', () => {
    recordProducer('tool-use', ['tool_use']);
    const { takes: _takes, ...sink } = sinkTaking([]);
    setTurnFactsSink(sink);
    expect(() => requireRecordSink()).toThrow('tool-use reports tool_use; no sink takes it');
  });

  it('passes once the run record is the sink', () => {
    recordProducer('tool-use', ['tool_use']);
    setTurnFactsSink(linkingFactsSink(db, store));
    expect(() => requireRecordSink()).not.toThrow();
  });
});

describe('a record reported with no sink', () => {
  it('throws, naming the producer and the kind, rather than being dropped', () => {
    const report = recordProducer('beat-notes', ['beat_noted']);
    setTurnFactsSink(undefined);
    const actor = { kind: 'runtime', runtime: 'codex' } as const;
    expect(() => report({ kind: 'beat_noted', actor, at: 1, chatId: 'chat-1' })).toThrow(
      new RecordSinkMissingError('beat-notes', 'beat_noted')
    );
  });

  it('never fails the turn: the producer logs one line naming itself and the kind', () => {
    setTurnFactsSink(undefined);
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const event = {
      type: 'background_task_started',
      data: { taskId: 'task-1', taskType: 'agent' },
    } as StreamEvent;
    expect(() => reportBackgroundWork('01HZY8X3K7Q4M2N6P9R5T1V0WC', 'codex', event)).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[1]).toMatchObject({
      producer: 'background-work',
      kind: 'background_work_registered',
    });
    warn.mockRestore();
  });
});

describe('the run record’s writers', () => {
  it('take every record kind, so a new kind without a writer fails here', () => {
    const writers = createRecordWriters({ work: createRunBackgroundWork(db, store), store });
    const missing = COMPUTER_RECORD_KINDS.filter((kind) => !writers.takes(kind));
    expect(missing).toEqual([]);
  });
});
