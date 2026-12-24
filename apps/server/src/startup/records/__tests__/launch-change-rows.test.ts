/**
 * A chat started for a caller other than the person (Security's S7 ruling).
 * On a Mac the row is today's, word for word. On a computer whose home is
 * another, the row goes home as a `launch_change` of closed lists and ids, and
 * the home composes the row: its words, the run's agent as a claim the run
 * vouched for, and every path only a digest.
 */
import type { AuditEvent } from '@dorkos/shared/audit-schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, turnRuns } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  setLiveRunRead,
  setRecordSinkSlot,
} from '../../../services/core/record-producer/record-producer.js';
import {
  auditLaunched,
  auditRefusedLaunch,
  computerLaunchChanges,
  setLaunchAuditWriter,
  setLaunchChangeReporter,
} from '../../../services/session/launch/launch-audit.js';
import { AccountIds } from '../../../services/record/audit/account-ids.js';
import { AuditLog } from '../../../services/record/audit/audit-log.js';
import {
  initAuditTrail,
  recordAudit,
  resetAuditTrail,
} from '../../../services/record/audit/audit-trail.js';
import {
  createRecordWriters,
  resetRecordPorts,
  setRecordPorts,
} from '../../../services/runs/records/index.js';
import { mintComputerRecordFrom } from '../../../services/runs/records/from.js';
import { createRunBackgroundWork } from '../../../services/runs/run-background-work.js';
import { RunStore } from '../../../services/runs/run-store.js';
import { remoteRunOwner } from '../../../services/runs/wire-receipts/remote-owner.js';
import { writeComputerLaunch } from '../record-ports.js';

const HOST = 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WH';
const BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WK';
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const CHAT = 'chat-made-up-launch';
const REFUSAL = { code: 'OTHER_AGENTS_FOLDER', message: 'That folder belongs to another agent.' };
let events: AuditEvent[];
let store: RunStore;
let write: (record: unknown) => boolean;
const warn = vi.fn();
/** The home's live-run read, as the computer's turn port holds it. */
const live = new Map<string, string>();

beforeEach(() => {
  const db = createTestDb();
  const log = new AuditLog(db);
  events = [];
  log.observe((event) => events.push(event));
  initAuditTrail({
    log,
    accounts: new AccountIds({
      db,
      installId: 'inst-made-up',
      readOwnerAccount: () => ({ id: 'acct-owner-made-up', name: 'Robin Example' }),
    }),
  });
  // As this Mac's boot does (`wireRecordPorts`).
  setLaunchAuditWriter((row) => {
    recordAudit(row);
  });
  setRecordPorts({
    computerLaunch: writeComputerLaunch,
    agentOf: (id) => (id === AGENT ? { name: 'Ada', path: '/agents/ada' } : undefined),
  });
  store = new RunStore(db, { epoch: '01BOOTEPOCH000000000000000', now: () => 1 });
  const writers = createRecordWriters({ work: createRunBackgroundWork(db, store), store });
  const from = mintComputerRecordFrom(HOST, BOOT);
  write = (record) => writers.write(record as never, from);
  setRecordSinkSlot({ record: (record) => void write(record) });
  setLiveRunRead((chatId) => {
    const runId = live.get(chatId);
    return runId ? { runId, actor: { kind: 'agent', agentId: AGENT } } : undefined;
  });
  warn.mockReset();
  // The chat's first turn, starting on the computer, Ada's.
  const run = store.create({ chatKey: CHAT, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({
      status: 'starting',
      agentId: AGENT,
      runtime: 'claude-code',
      ownerEpoch: remoteRunOwner(HOST, BOOT),
    })
    .where(eq(turnRuns.id, run.id))
    .run();
  live.set(CHAT, run.id);
});

afterEach(() => {
  setLaunchChangeReporter(undefined);
  setLaunchAuditWriter(undefined);
  setLiveRunRead(undefined);
  setRecordSinkSlot(undefined);
  resetRecordPorts();
  resetAuditTrail();
  live.clear();
});

describe('a launch row', () => {
  it('on a Mac is today’s row, its folder and launcher in full', () => {
    auditLaunched(CHAT, '/agents/ada/work', AGENT);
    auditRefusedLaunch(CHAT, REFUSAL as never, AGENT, { cwd: '/agents/bo' }, 'session.fork');
    expect(
      events.map(({ action, outcome, summary, target, change, error }) => ({
        action,
        outcome,
        summary,
        target,
        change,
        error,
      }))
    ).toEqual([
      {
        action: 'session.launch',
        outcome: 'ok',
        summary: 'Started a chat in /agents/ada/work',
        target: { type: 'session', id: CHAT, name: 'work' },
        change: [
          { field: 'launchedBy', after: AGENT },
          { field: 'cwd', after: '/agents/ada/work' },
        ],
        error: undefined,
      },
      {
        action: 'session.fork',
        outcome: 'refused',
        summary: 'Refused: That folder belongs to another agent.',
        target: { type: 'session', id: CHAT },
        change: [
          { field: 'launchedBy', after: AGENT },
          { field: 'cwd', after: '/agents/bo' },
        ],
        error: 'OTHER_AGENTS_FOLDER',
      },
    ]);
  });

  it('from another computer is the run’s agent’s, in the home’s words, its paths only digests', () => {
    setLaunchChangeReporter(computerLaunchChanges(warn, () => 1));
    auditRefusedLaunch(CHAT, REFUSAL as never, AGENT, {
      cwd: '/agents/bo',
      agentPath: '/agents/bo',
    });
    expect(warn).not.toHaveBeenCalled();
    expect(events).toHaveLength(1);
    const row = events[0]!;
    expect(row).toMatchObject({
      action: 'session.launch',
      outcome: 'refused',
      error: 'OTHER_AGENTS_FOLDER',
      summary: 'Refused: that folder belongs to another agent',
      actor: { kind: 'agent', name: 'ada' },
      source: { via: 'computer', hostId: HOST },
      target: { type: 'session', id: CHAT },
    });
    expect(row.change?.map((one) => one.field)).toEqual(['launchedBy', 'cwd', 'agentPath']);
    expect(row.change?.[0]?.after).toBe(AGENT);
    expect(String(row.change?.[1]?.after)).toMatch(/^sha256:[0-9a-f]{32}$/u);
    expect(JSON.stringify(row)).not.toContain('/agents/bo');
  });

  it('with no live run is DorkOS’s own, never a guessed agent', () => {
    live.clear();
    setLaunchChangeReporter(computerLaunchChanges(warn, () => 1));
    auditLaunched(CHAT, '/agents/ada/work', AGENT);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      summary: 'Started a chat on a linked computer',
      actor: { kind: 'system' },
      source: { via: 'computer', hostId: HOST },
    });
    expect(JSON.stringify(events[0])).not.toContain('/agents/ada');
  });

  it('a record naming a raw path or a field outside the list is refused', () => {
    const record = {
      kind: 'launch_change',
      actor: { kind: 'runtime', runtime: 'dorkos' },
      at: 1,
      action: 'session.launch',
      outcome: 'ok',
      sessionRef: CHAT,
      change: [{ field: 'cwd', after: '/agents/bo' }],
    };
    expect(write(record)).toBe(false);
    expect(write({ ...record, change: [{ field: 'model', after: 'opus' }] })).toBe(false);
    expect(write({ ...record, change: [] })).toBe(true);
    expect(events).toHaveLength(1);
  });
});
