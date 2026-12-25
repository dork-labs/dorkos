/**
 * A Full launch's Activity line rides its run while the run is still
 * `starting` (spec `computer-side-starts-alone` §5.5, C23b part 3): Claude
 * Code writes it as the launch loads what a launch below Full holds, before
 * the turn starts. The run must be this boot's and its agent the actor, as
 * for every launch-time record.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { ComputerRecord } from '@dorkos/shared/computer-records';
import type { RunStatus } from '@dorkos/shared/turn-port';
import { createRunBackgroundWork } from '../../run-background-work.js';
import { RunStore } from '../../run-store.js';
import { remoteRunOwner } from '../../wire-receipts/remote-owner.js';
import { mintLocalRecordFrom } from '../from.js';
import {
  createRecordWriters,
  resetRecordPorts,
  setRecordPorts,
  type RecordWriters,
} from '../index.js';

const EPOCH = '01BOOTEPOCH000000000000000';
const OTHER_EPOCH = '01OTHERBOOT000000000000000';
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const OTHER_AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WD';

let db: Db;
let store: RunStore;
let writers: RecordWriters;
const fullAction = vi.fn();

/** A Claude Code run of `chat` for `agentId`, put straight into `status`, owned by `epoch`. */
function runOf(chat: string, status: RunStatus, agentId: string | null = AGENT, epoch = EPOCH) {
  const run = store.create({ chatKey: chat, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({ status, agentId, runtime: 'claude-code', ownerEpoch: epoch })
    .where(eq(turnRuns.id, run.id))
    .run();
  return store.get(run.id)!;
}

/** The own-folder line, on a run of its own chat. */
function line(status: RunStatus, agentId = AGENT, epoch = EPOCH): ComputerRecord {
  const run = runOf(`chat-${status}-${agentId}-${epoch}`, status, AGENT, epoch);
  return {
    kind: 'full_action',
    actor: { kind: 'agent', agentId },
    at: 1_764_547_200_000,
    runId: run.id,
    chatId: run.sessionId,
    actionId: 'files.own-folder',
    did: 'changed its own folder setup: .mcp.json',
    limit: 'a changed MCP server waits for a person',
  };
}

const write = (record: ComputerRecord) => writers.write(record, mintLocalRecordFrom());

beforeEach(() => {
  db = createTestDb();
  store = new RunStore(db, { epoch: EPOCH });
  writers = createRecordWriters({ work: createRunBackgroundWork(db, store), store });
  fullAction.mockClear();
  setRecordPorts({
    agentOf: (id) => (id === AGENT ? { name: 'Demo', path: '/agents/demo' } : undefined),
    fullAction,
  });
});

afterEach(() => resetRecordPorts());

describe('a Full launch’s line on its starting run', () => {
  it('is written by the run’s agent, named from the directory', () => {
    expect(write(line('starting'))).toBe(true);
    expect(fullAction).toHaveBeenCalledWith(
      expect.objectContaining({
        actionId: 'files.own-folder',
        agentPath: '/agents/demo',
        agentName: 'Demo',
      })
    );
  });

  it('refuses another boot’s starting run and another agent', () => {
    expect(write(line('starting', AGENT, OTHER_EPOCH))).toBe(false);
    expect(write(line('starting', OTHER_AGENT))).toBe(false);
    expect(fullAction).not.toHaveBeenCalled();
  });

  it('is kept on this Mac’s ended run, an earlier boot’s included, never another computer’s', () => {
    expect(write(line('ended'))).toBe(true);
    expect(write(line('settled', AGENT, OTHER_EPOCH))).toBe(true);
    const remote = remoteRunOwner(
      'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WH',
      '01HZY8X3K7Q4M2N6P9R5T1V0WJ'
    );
    expect(write(line('ended', AGENT, remote))).toBe(false);
  });

  it('calls the agent what a person named it', () => {
    setRecordPorts({
      agentOf: () => ({ name: 'demo-agent', displayName: 'Demo Day', path: '/agents/demo' }),
    });
    expect(write(line('starting'))).toBe(true);
    expect(fullAction).toHaveBeenCalledWith(expect.objectContaining({ agentName: 'Demo Day' }));
  });
});

describe('a Full line on a run with no agent (Security B1)', () => {
  const runtime = { kind: 'runtime', runtime: 'claude-code' } as const;

  it('is written by its runtime and names nobody', () => {
    const run = runOf('chat-agentless', 'started', null);
    const record = { ...line('started'), runId: run.id, chatId: run.sessionId, actor: runtime };
    expect(write(record as ComputerRecord)).toBe(true);
    const written = fullAction.mock.calls[0]![0] as Record<string, unknown>;
    expect(written).not.toHaveProperty('agentName');
    expect(written).not.toHaveProperty('agentPath');
  });

  it('is called by the agent whose folder its run ran in, which it still does not act as', () => {
    const run = runOf('chat-in-a-folder', 'started', null);
    db.update(turnRuns).set({ folderAgentId: AGENT }).where(eq(turnRuns.id, run.id)).run();
    const record = { ...line('started'), runId: run.id, chatId: run.sessionId, actor: runtime };
    expect(write(record as ComputerRecord)).toBe(true);
    expect(fullAction).toHaveBeenCalledWith(expect.objectContaining({ agentName: 'Demo' }));
    // The folder never lets a record act as that agent.
    const asAgent = { ...record, actor: { kind: 'agent', agentId: AGENT } };
    expect(write(asAgent as ComputerRecord)).toBe(false);
  });

  it('is called by its chat’s own folder record while the launch is still starting', () => {
    setRecordPorts({ chatFolderAgent: () => ({ name: 'demo', path: '/agents/demo' }) });
    const run = runOf('chat-starting', 'starting', null);
    const record = { ...line('started'), runId: run.id, chatId: run.sessionId, actor: runtime };
    expect(write(record as ComputerRecord)).toBe(true);
    expect(fullAction).toHaveBeenCalledWith(
      expect.objectContaining({ agentName: 'demo', agentPath: '/agents/demo' })
    );
  });

  it('is refused on a run that has an agent, and from another runtime', () => {
    expect(write({ ...line('started'), actor: runtime } as ComputerRecord)).toBe(false);
    const run = runOf('chat-other-runtime', 'started', null);
    const other = { kind: 'runtime', runtime: 'codex' } as const;
    const record = { ...line('running'), runId: run.id, chatId: run.sessionId, actor: other };
    expect(write(record as ComputerRecord)).toBe(false);
    expect(fullAction).not.toHaveBeenCalled();
  });

  it('is refused with no run to check it against', () => {
    const { runId: _runId, ...record } = line('started');
    expect(write({ ...record, actor: runtime } as ComputerRecord)).toBe(false);
  });
});
