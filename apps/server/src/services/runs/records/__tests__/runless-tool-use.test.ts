/**
 * A runtime's tool call with no live run (Security's R1 ruling, C23b part 2b):
 * a helper calling after its turn ended. Dropping the row is worse than
 * keeping it, so it is written, never refused for having no run. Who acted
 * is the space's answer, never the computer's claim: the chat's last ended
 * run's agent, else its one agent, else DorkOS; a chat two agents ran in is
 * DorkOS's, never a guess. The row says it had no run, and when the claim
 * differed. Never a person.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { RunStatus } from '@dorkos/shared/turn-port';
import type { ComputerRecord, ComputerRecordOf } from '@dorkos/shared/computer-records';
import { createRunBackgroundWork } from '../../run-background-work.js';
import { RunStore } from '../../run-store.js';
import { remoteRunOwner } from '../../wire-receipts/remote-owner.js';
import { mintComputerRecordFrom } from '../from.js';
import {
  createRecordWriters,
  resetRecordPorts,
  setRecordPorts,
  type RecordPorts,
  type RecordWriters,
} from '../index.js';

const HOST = 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WH';
const BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WK';
const ADA = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const BEA = '01HZY8X3K7Q4M2N6P9R5T1V0WD';

let db: Db;
let store: RunStore;
let writers: RecordWriters;
const toolCall = vi.fn<NonNullable<RecordPorts['toolCall']>>();
let counter = 0;

/** A run of `chat` on Codex for `agentId`, put straight into `status`, owned by the fake computer. */
function runOf(chat: string, agentId: string | null, status: RunStatus = 'ended'): void {
  const run = store.create({ chatKey: chat, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({ status, agentId, runtime: 'codex', ownerEpoch: remoteRunOwner(HOST, BOOT) })
    .where(eq(turnRuns.id, run.id))
    .run();
}

/** A run-less tool call in `chat`, claimed by `actor`. */
const call = (chatId: string, actor: ComputerRecord['actor']): ComputerRecordOf<'tool_use'> => ({
  kind: 'tool_use',
  actor,
  at: 1,
  chatId,
  entry: {
    via: 'tool_call',
    runtime: 'codex',
    toolCallId: `c-${(counter += 1)}`,
    name: 'shell',
    input: '{}',
    outcome: 'ok',
  },
});

const write = (record: ComputerRecord) => writers.write(record, mintComputerRecordFrom(HOST, BOOT));

/** What the last row was handed: its agent's home and its no-run note. */
const lastRow = () => {
  const [row] = toolCall.mock.calls.at(-1)!;
  return { agentPath: row.agentPath, runless: row.runless };
};

beforeEach(() => {
  db = createTestDb();
  store = new RunStore(db, { epoch: '01BOOTEPOCH000000000000000' });
  writers = createRecordWriters({ work: createRunBackgroundWork(db, store), store });
  toolCall.mockClear();
  setRecordPorts({
    toolCall,
    agentOf: (id) =>
      id === ADA
        ? { name: 'Ada', path: '/agents/ada' }
        : id === BEA
          ? { name: 'Bea', path: '/agents/bea' }
          : undefined,
  });
});

afterEach(() => resetRecordPorts());

describe('a run-less tool call from another computer', () => {
  it('a two-agent chat with an agent claim is stamped system, and the row says the claim differed', () => {
    runOf('chat-room', ADA);
    runOf('chat-room', BEA);
    expect(write(call('chat-room', { kind: 'agent', agentId: ADA }))).toBe(true);
    expect(lastRow()).toEqual({ agentPath: undefined, runless: { claimDiffered: true } });
  });

  it('is the last ended run’s agent, whatever the computer claimed', () => {
    runOf('chat-oak', ADA);
    expect(write(call('chat-oak', { kind: 'runtime', runtime: 'codex' }))).toBe(true);
    expect(lastRow()).toEqual({ agentPath: '/agents/ada', runless: { claimDiffered: true } });
    write(call('chat-oak', { kind: 'agent', agentId: ADA }));
    expect(lastRow()).toEqual({ agentPath: '/agents/ada', runless: { claimDiffered: false } });
    write(call('chat-oak', { kind: 'agent', agentId: BEA }));
    expect(lastRow()).toEqual({ agentPath: '/agents/ada', runless: { claimDiffered: true } });
  });

  it('is the chat’s one agent when no run has ended yet, and DorkOS for a chat with none', () => {
    runOf('chat-elm', ADA, 'running');
    write(call('chat-elm', { kind: 'agent', agentId: ADA }));
    expect(lastRow()).toEqual({ agentPath: '/agents/ada', runless: { claimDiffered: false } });
    runOf('chat-ash', null);
    write(call('chat-ash', { kind: 'runtime', runtime: 'codex' }));
    expect(lastRow()).toEqual({ agentPath: undefined, runless: { claimDiffered: false } });
  });

  it('writes nothing for a chat the computer does not hold', () => {
    expect(write(call('chat-nobody', { kind: 'agent', agentId: ADA }))).toBe(false);
    expect(toolCall).not.toHaveBeenCalled();
  });
});
