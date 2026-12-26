/**
 * A refusal a mark caused, from the computer-side gate that made it to the
 * space's row (spec `computer-side-starts-alone` §5.5, C23b part 3, Security
 * B2): the producer names the gate and the tool's id, the run names the agent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { ComputerRecord } from '@dorkos/shared/computer-records';
import {
  setLiveRunRead,
  setRecordSinkSlot,
} from '../../../core/record-producer/record-producer.js';
import { recordHeldFolderRefusal } from '../../../runtimes/claude-code/folder-settings/dev-link-deny.js';
import { reportMarkRefused } from '../../../runtimes/shared/policy/mark-refusal-report.js';
import { createRunBackgroundWork } from '../../run-background-work.js';
import { RunStore } from '../../run-store.js';
import { remoteRunOwner } from '../../wire-receipts/remote-owner.js';
import { mintLocalRecordFrom } from '../from.js';
import { createRecordWriters, resetRecordPorts, setRecordPorts } from '../index.js';

const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const OTHER_AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WD';
const EPOCH = '01BOOTEPOCH000000000000000';
const CHAT = 'chat-refused';

let db: Db;
let store: RunStore;
let sent: ComputerRecord[];
let actor = AGENT;
let runId: string;
let ended: { ended?: true };
const markRefused = vi.fn();

beforeEach(() => {
  db = createTestDb();
  store = new RunStore(db, { epoch: EPOCH });
  const run = store.create({ chatKey: CHAT, status: 'queued', openedBy: 'caller', origin: null });
  runId = run.id;
  ended = {};
  db.update(turnRuns)
    .set({ status: 'running', agentId: AGENT, runtime: 'claude-code', ownerEpoch: EPOCH })
    .where(eq(turnRuns.id, run.id))
    .run();
  const writers = createRecordWriters({ work: createRunBackgroundWork(db, store), store });
  sent = [];
  actor = AGENT;
  markRefused.mockClear();
  setRecordSinkSlot({
    record: (record) => {
      sent.push(record);
      writers.write(record, mintLocalRecordFrom());
    },
  });
  setLiveRunRead((chat) =>
    chat === CHAT ? { runId, actor: { kind: 'agent', agentId: actor }, ...ended } : undefined
  );
  setRecordPorts({ agentOf: () => ({ name: 'Demo', path: '/agents/demo' }), markRefused });
});

afterEach(() => {
  setRecordSinkSlot(undefined);
  setLiveRunRead(undefined);
  resetRecordPorts();
});

describe('a refusal a mark caused', () => {
  it('is written for the run’s chat and agent, by gate and tool', () => {
    reportMarkRefused(CHAT, 'mcp__dorkos__connectors_list_granted_connections', 'never-ask');
    expect(markRefused.mock.calls).toEqual([
      [
        { sessionId: CHAT, agentPath: '/agents/demo' },
        'mcp__dorkos__connectors_list_granted_connections',
        'never-ask',
      ],
    ]);
  });

  it('names the agent whose folder an owner’s chat runs in', () => {
    db.update(turnRuns).set({ agentId: null }).where(eq(turnRuns.id, runId)).run();
    setLiveRunRead(() => ({ runId, actor: { kind: 'runtime', runtime: 'claude-code' } }));
    setRecordPorts({ chatFolderAgent: () => ({ path: '/agents/folder' }), markRefused });
    reportMarkRefused(CHAT, 'Write', 'held-folders');
    expect(markRefused.mock.calls[0]![0]).toEqual({
      sessionId: CHAT,
      agentPath: '/agents/folder',
    });
  });

  it('is written for work the turn left running, after its stream ended', () => {
    db.update(turnRuns).set({ status: 'settled' }).where(eq(turnRuns.id, runId)).run();
    ended = { ended: true };
    reportMarkRefused(CHAT, 'Write', 'held-folders');
    expect(markRefused).toHaveBeenCalledOnce();
    actor = OTHER_AGENT;
    reportMarkRefused(CHAT, 'Write', 'held-folders');
    expect(markRefused).toHaveBeenCalledOnce();
  });

  it('is kept on an ended run of this Mac’s earlier boot, never on another computer’s', () => {
    ended = { ended: true };
    const endedUnder = (ownerEpoch: string) => {
      db.update(turnRuns)
        .set({ status: 'settled', ownerEpoch })
        .where(eq(turnRuns.id, runId))
        .run();
      reportMarkRefused(CHAT, 'Write', 'held-folders');
    };
    endedUnder(
      remoteRunOwner('dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WH', '01HZY8X3K7Q4M2N6P9R5T1V0WJ')
    );
    expect(markRefused).not.toHaveBeenCalled();
    endedUnder('01BOOTEPOCH000000000000000X');
    expect(markRefused).toHaveBeenCalledOnce();
  });

  it('carries a digest for a tool name that is not an id, never its words', () => {
    reportMarkRefused(CHAT, 'write /agents/demo/some plan', 'held-folders');
    expect(markRefused).toHaveBeenCalledOnce();
    expect(JSON.stringify(sent)).not.toContain('some plan');
    expect(sent[0]).toMatchObject({ toolRef: expect.stringMatching(/^sha256:[0-9a-f]{32}$/) });
  });

  it('is refused when it names an agent that is not the run’s', () => {
    actor = OTHER_AGENT;
    reportMarkRefused(CHAT, 'Write', 'held-folders');
    expect(sent).toHaveLength(1);
    expect(markRefused).not.toHaveBeenCalled();
  });

  it('is reported by a held folder only for a hold a mark placed', () => {
    for (const heldBy of ['limit', 'background', undefined] as const) {
      recordHeldFolderRefusal(CHAT, 'Write', heldBy);
    }
    expect(sent).toEqual([]);
    for (const heldBy of ['mark', 'note', 'stranger'] as const) {
      recordHeldFolderRefusal(CHAT, 'Write', heldBy);
    }
    expect(markRefused).toHaveBeenCalledTimes(3);
  });
});
