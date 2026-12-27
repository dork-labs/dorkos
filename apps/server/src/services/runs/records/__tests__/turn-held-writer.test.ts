/**
 * Another computer's held trigger (`turn_held`, spec `space-computer-contract`
 * §5.8; W19, the lead's condition that `turn_held` travels over the wire, and
 * Security's condition 9): the record names no agent, so the agent is stamped
 * from the home's own run of that chat on the reporting computer, by the run
 * it names or else the chat's newest; a run of another computer or another
 * chat gives the agent unknown, and the row names the reporting computer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { ComputerRecordOf } from '@dorkos/shared/computer-records';
import { createRunBackgroundWork } from '../../run-background-work.js';
import { RunStore } from '../../run-store.js';
import { remoteRunOwner } from '../../wire-receipts/remote-owner.js';
import { mintComputerRecordFrom, mintLocalRecordFrom } from '../from.js';
import {
  createRecordWriters,
  resetRecordPorts,
  setRecordPorts,
  type RecordWriters,
} from '../index.js';
import { RecordWriterNotReadyError, type RecordPorts } from '../ports.js';

const EPOCH = '01BOOTEPOCH000000000000000';
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const HOST = 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WH';
const OTHER_HOST = 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WJ';
const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB01';

let db: Db;
let store: RunStore;
let writers: RecordWriters;
let turnHeld: ReturnType<typeof vi.fn<NonNullable<RecordPorts['turnHeld']>>>;

/** A live run of `chat` for the agent, owned by a computer's boot. */
function runOn(chat: string, hostId: string) {
  const run = store.create({ chatKey: chat, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({
      status: 'running',
      agentId: AGENT,
      runtime: 'codex',
      ownerEpoch: remoteRunOwner(hostId, BOOT),
    })
    .where(eq(turnRuns.id, run.id))
    .run();
  return store.get(run.id)!;
}

const held = (chatId: string, runId?: string): ComputerRecordOf<'turn_held'> => ({
  kind: 'turn_held',
  actor: { kind: 'runtime', runtime: 'codex' },
  at: 1,
  via: 'message',
  chatId,
  ...(runId ? { runId } : {}),
});

beforeEach(() => {
  db = createTestDb();
  store = new RunStore(db, { epoch: EPOCH });
  writers = createRecordWriters({ work: createRunBackgroundWork(db, store), store });
  turnHeld = vi.fn();
  setRecordPorts({ turnHeld });
});

afterEach(() => resetRecordPorts());

describe('another computer’s held trigger', () => {
  it('is stamped with the agent of that chat’s run on the reporting computer', () => {
    const run = runOn('chat-1', HOST);
    expect(writers.write(held('chat-1'), mintComputerRecordFrom(HOST, BOOT))).toBe(true);
    expect(turnHeld).toHaveBeenCalledWith(
      { via: 'message', sessionId: 'chat-1', runtime: 'codex', runId: run.id },
      AGENT,
      HOST
    );
  });

  it('names the agent unknown for a chat whose run is on another computer', () => {
    const run = runOn('chat-2', OTHER_HOST);
    writers.write(held('chat-2', run.id), mintComputerRecordFrom(HOST, BOOT));
    writers.write(held('chat-2'), mintComputerRecordFrom(HOST, BOOT));
    expect(turnHeld.mock.calls.map(([, agentId, hostId]) => [agentId, hostId])).toEqual([
      [undefined, HOST],
      [undefined, HOST],
    ]);
  });

  it('names the agent unknown for a run of another chat', () => {
    const run = runOn('chat-3', HOST);
    runOn('chat-4', HOST);
    writers.write(held('chat-4', run.id), mintComputerRecordFrom(HOST, BOOT));
    expect(turnHeld).toHaveBeenCalledWith(
      { via: 'message', sessionId: 'chat-4', runtime: 'codex' },
      undefined,
      HOST
    );
  });

  it('is never taken from this Mac’s own sink, which writes its own row', () => {
    runOn('chat-5', HOST);
    expect(writers.write(held('chat-5'), mintLocalRecordFrom())).toBe(false);
    expect(turnHeld).not.toHaveBeenCalled();
  });

  it('refuses a held trigger that names an agent as its actor', () => {
    const named = { ...held('chat-6'), actor: { kind: 'agent', agentId: AGENT } };
    expect(writers.write(named as never, mintComputerRecordFrom(HOST, BOOT))).toBe(false);
    expect(turnHeld).not.toHaveBeenCalled();
  });

  it('fails loudly when no writer is registered, never silently', () => {
    resetRecordPorts();
    expect(() => writers.write(held('chat-7'), mintComputerRecordFrom(HOST, BOOT))).toThrow(
      RecordWriterNotReadyError
    );
  });
});
