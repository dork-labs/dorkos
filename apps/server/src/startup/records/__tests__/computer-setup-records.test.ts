/**
 * What an agent computer sends home about its agents' folders, its packages
 * and its held turns (step W20 S4a), end to end: the entry's own slots report
 * into the real outbox, the outbox sends to the home's real receiver, and the
 * home writes the line. Only the link, the home's Activity and audit log, and
 * the clock are stand-ins.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { ComputerRecord, HeldTurnEvent } from '@dorkos/shared/computer-records';
import { setSpaceTurns, spaceTurns, type SpaceTurns } from '@dorkos/shared/space-turn-port';
import {
  KEPT_MAX,
  keepRecords,
  type RecordKeeper,
} from '../../../services/core/session-relay/wire-clients/outbox/kept-until-taken.js';
import { setRecordSinkSlot } from '../../../services/core/record-producer/record-producer.js';
import {
  outboxReports,
  UnsendableError,
} from '../../../services/core/session-relay/wire-clients/outbox/outbox-sink.js';
import {
  OutboxSender,
  type OutboxCall,
} from '../../../services/core/session-relay/wire-clients/outbox/outbox-sender.js';
import { ComputerOutbox } from '../../../services/core/session-relay/wire-clients/outbox/outbox-store.js';
import { writeRecordsLost } from '../../../services/runs/records/setup-lines.js';
import { createRunBackgroundWork } from '../../../services/runs/run-background-work.js';
import { remoteFactsOver } from '../../../services/runs/remote-runs/__tests__/remote-fact-fakes.js';
import {
  createRecordWriters,
  resetRecordPorts,
  setRecordPorts,
  type RecordPorts,
} from '../../../services/runs/records/index.js';
import { RunStore } from '../../../services/runs/run-store.js';
import { createTurnUsageStore } from '../../../services/runs/turn-usage/turn-usage-store.js';
import { remoteRunOwner } from '../../../services/runs/wire-receipts/remote-owner.js';
import { createWireReceiver } from '../../../services/runs/wire-receipts/wire-receiver.js';
import { logger } from '../../../lib/logger.js';
import { recordHeldTurn } from '../../../services/runtimes/claude-code/audit-tool-hooks.js';
import {
  LINES_PER_HOUR,
  reportPackageHooks,
  resetAllowedAtFullReports,
} from '../../../services/harness/package-hook-reports.js';
import { noteOwnFolderChanges } from '../../../services/runtimes/claude-code/folder-settings/own-folder-watch.js';
import { resetOwnFolderWatch } from '../../../services/runtimes/shared/policy/own-folder.js';
import { forgetLiveRuns, holdLiveRun } from '../../../services/session/turn-port/live-runs.js';
import { composeRecordsHome, type RecordsHome } from '../../compose/computer-records-home.js';

const HOST = 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WH';
const BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WK';
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const CHAT = 'chat-tide';

let tmp: string;
/** The agent's folder on the computer, where this computer chose to keep it. */
let folder: string;
/** The home's database and run record. */
let db: Db;
let store: RunStore;
let computerDb: Db;
let outbox: ComputerOutbox;
let sender: OutboxSender;
let recordsHome: RecordsHome;
let keeper: RecordKeeper;
/** The computer's port as the test setup filled it, put back after each test. */
let before: SpaceTurns;
/** Whether the computer's disk takes a record now. */
let diskTakes: boolean;
const lines = vi.fn<NonNullable<RecordPorts['fullAction']>>();
const held = vi.fn<NonNullable<RecordPorts['computerHeldTurn']>>(() => true);

/** The computer's outbox and its sender, as a boot opens them over what is on disk. */
function openOutbox(boot: string): void {
  outbox = new ComputerOutbox(computerDb, () => boot);
  sender = new OutboxSender(outbox, 10);
  const sink = outboxReports(outbox);
  keeper = keepRecords({
    write: (record) => {
      if (!diskTakes) throw new Error('disk is full');
      sink.record(record);
    },
    inTransaction: () => computerDb.$client.inTransaction,
    warn: () => undefined,
  });
  setRecordSinkSlot({ record: (record) => keeper.record(record) });
}

/** The home comes back, and takes everything the outbox holds. */
async function homeIsHere(): Promise<void> {
  const receiver = createWireReceiver({
    db,
    store,
    writers: createRecordWriters({ work: createRunBackgroundWork(db, store), store }),
    facts: remoteFactsOver(store),
    usage: createTurnUsageStore(db, store),
  });
  const call: OutboxCall = async (report) => {
    receiver.receive(report, { hostId: HOST });
    return { ok: true, body: { ok: true } };
  };
  sender.attach(call);
  sender.kick();
  await vi.waitFor(() => expect(outbox.heads()).toEqual([]));
}

/** A turn of the agent in the chat, on the computer: the home's row, and the computer's live run. */
function turn(runtime: string, openedBy: 'caller' | 'runtime' = 'caller'): void {
  const run = store.create({ chatKey: CHAT, status: 'queued', openedBy, origin: null });
  db.update(turnRuns)
    .set({ status: 'running', agentId: AGENT, runtime, ownerEpoch: remoteRunOwner(HOST, BOOT) })
    .where(eq(turnRuns.id, run.id))
    .run();
  holdLiveRun(CHAT, run.id);
}

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'setup-records-')));
  folder = path.join(tmp, 'agents', AGENT, 'home');
  fs.mkdirSync(folder, { recursive: true });
  vi.stubEnv('DORK_HOME', path.join(tmp, 'data'));
  resetOwnFolderWatch();
  resetAllowedAtFullReports();
  diskTakes = true;
  db = createTestDb();
  store = new RunStore(db, { epoch: '01BOOTEPOCH000000000000000' });
  computerDb = createTestDb();
  openOutbox(BOOT);
  recordsHome = composeRecordsHome({
    turns: { agentOf: () => AGENT, get: () => undefined },
    agents: { placementOf: async (id) => (id === AGENT ? { homePath: folder } : undefined) },
  });
  before = spaceTurns();
  const { toolCalls, recordPackageHooks } = recordsHome.spaceTurns;
  setSpaceTurns({
    ...before,
    toolCalls: { ...before.toolCalls, ...toolCalls },
    recordPackageHooks,
  });
  lines.mockReset();
  held.mockClear();
  setRecordPorts({
    fullAction: lines,
    computerHeldTurn: held,
    agentOf: (id) => (id === AGENT ? { name: 'Tide', path: '/agents/tide' } : undefined),
    placedOn: (id, host) => id === AGENT && host === HOST,
    computerName: (host) => (host === HOST ? 'Tide box' : undefined),
  });
});

afterEach(() => {
  sender.detach();
  setSpaceTurns(before);
  recordsHome.close();
  setRecordSinkSlot(undefined);
  resetRecordPorts();
  forgetLiveRuns();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const watch = () => ({ home: folder, agentName: 'Tide', sessionId: CHAT });

/** The agent's folder, looked at once, then changed. */
async function changeFolder(): Promise<void> {
  await noteOwnFolderChanges(watch(), 'launch');
  await homeIsHere();
  sender.detach();
  lines.mockClear();
  fs.writeFileSync(path.join(folder, '.mcp.json'), '{}');
}

const CHANGED = {
  actionId: 'files.own-folder',
  did: 'changed its own folder setup on Tide box: .mcp.json',
  agentPath: '/agents/tide',
};

describe('an agent’s change to its own folder, on another computer', () => {
  it.each([
    ['in a turn the home started', () => turn('claude-code')],
    ['in a turn the agent started itself', () => turn('claude-code', 'runtime')],
    ['with no live run', () => {}],
  ])('%s is one line naming the agent and the computer', async (_when, begin) => {
    begin();
    await changeFolder();
    await noteOwnFolderChanges(watch(), 'turn-end');
    await noteOwnFolderChanges(watch(), 'launch');
    await homeIsHere();
    expect(lines.mock.calls).toEqual([[expect.objectContaining(CHANGED)]]);
  });

  it('waits on disk through a restart while the home is away', async () => {
    await changeFolder();
    await noteOwnFolderChanges(watch(), 'turn-end');
    expect(lines).not.toHaveBeenCalled();
    openOutbox('01HZY8X3K7Q4M2N6P9R5T1V0WX');
    await homeIsHere();
    expect(lines.mock.calls).toEqual([[expect.objectContaining(CHANGED)]]);
  });

  it('is found again by the next look when it could not be saved', async () => {
    await changeFolder();
    diskTakes = false;
    await noteOwnFolderChanges(watch(), 'turn-end');
    expect(outbox.heads()).toEqual([]);
    diskTakes = true;
    await noteOwnFolderChanges(watch(), 'turn-end');
    await homeIsHere();
    expect(lines.mock.calls).toEqual([[expect.objectContaining(CHANGED)]]);
  });
});

/** One package's two commands, as the Full preset decided them. */
function decide(
  outcome: 'allowed' | 'held back',
  version = 'a',
  count = 2,
  packageName = 'tide-kit'
): void {
  const request = {
    packageName,
    projectPath: '/work/cedar',
    hooks: [
      { event: 'Stop', command: version },
      ...Array.from({ length: count - 1 }, () => ({ event: 'Stop', command: 'b' })),
    ],
  } as unknown as Parameters<typeof reportPackageHooks>[0]['withheld'][number]['request'];
  reportPackageHooks(
    outcome === 'allowed'
      ? { withheld: [], allowedAtFull: [request] }
      : { withheld: [{ request, notInstalledByDorkos: true }] }
  );
}

describe('a package’s commands at Full, on another computer', () => {
  it.each([
    ['allowed', 'let the package "tide-kit" run 2 commands automatically'],
    ['held back', 'held back 2 commands from the package "tide-kit"'],
  ] as const)('%s is one line with no run, however often it is decided', async (outcome, did) => {
    decide(outcome);
    decide(outcome);
    expect(lines).not.toHaveBeenCalled();
    await homeIsHere();
    expect(lines.mock.calls).toEqual([
      [
        expect.objectContaining({
          agentName: 'DorkOS',
          did,
          summary: expect.stringContaining('in cedar on Tide box'),
        }),
      ],
    ]);
  });

  it('is written by the next time it is decided when it could not be saved', async () => {
    diskTakes = false;
    decide('allowed');
    diskTakes = true;
    decide('allowed');
    await homeIsHere();
    expect(lines).toHaveBeenCalledTimes(1);
  });
});

describe('a package that keeps changing, on another computer', () => {
  it('is counted in one line at the end of the hour', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    for (let i = 0; i < LINES_PER_HOUR + 5; i += 1)
      decide('allowed', `v${i}`, i === LINES_PER_HOUR + 1 ? 40 : 2);
    decide('held back', 'v0');
    vi.advanceTimersByTime(60 * 60_000);
    vi.useRealTimers();
    await homeIsHere();
    const said = lines.mock.calls.map(([line]) => line.summary);
    expect(said).toHaveLength(LINES_PER_HOUR + 2);
    expect(said.filter((line) => line?.startsWith('Held back'))).toHaveLength(1);
    expect(said.at(-1)).toMatch(
      /^The package "tide-kit" changed 5 more times in the last hour in cedar on Tide box\. DorkOS let it run up to 40 commands/u
    );
  });

  it('is counted when the computer stops, uses up no other package’s lines, and is in the log', async () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    for (let i = 0; i < LINES_PER_HOUR + 2; i += 1) decide('held back', `secret-${i}`);
    decide('held back', 'secret-0', 2, 'dune-kit');
    recordsHome.close();
    await homeIsHere();
    const said = lines.mock.calls.map(([line]) => line.summary);
    expect(said.filter((line) => line?.includes('dune-kit'))).toHaveLength(1);
    expect(said.at(-1)).toMatch(
      /^The package "tide-kit" changed 2 more times .* on Tide box\. DorkOS held back/u
    );
    const logged = info.mock.calls.filter(([line]) => String(line).startsWith('[PackageHooks]'));
    expect(new Set(logged.map(([, data]) => (data as { version: string }).version)).size).toBe(2);
    expect(JSON.stringify(logged)).not.toContain('secret');
    info.mockRestore();
  });
});

describe('a held turn, on another computer', () => {
  const launched: HeldTurnEvent = { kind: 'launched', heldBy: 'mark', folders: 3 };
  const stopped: HeldTurnEvent = { kind: 'stopped', heldBy: 'note' };

  it.each([
    ['claude-code', launched, 'Made 3 folders read-only for this turn'],
    ['claude-code', stopped, 'Stopped this turn'],
    ['codex', launched, 'Made 3 folders read-only for this turn'],
    ['codex', stopped, 'Stopped this turn'],
  ] as const)('%s: %s is one row on the run, by its agent', async (runtime, event, summary) => {
    turn(runtime);
    recordHeldTurn(runtime, { sessionId: CHAT }, event);
    expect(held).not.toHaveBeenCalled();
    await homeIsHere();
    expect(held.mock.calls).toEqual([
      [
        expect.objectContaining({ summary }),
        { runtime, sessionId: CHAT, agentPath: '/agents/tide' },
        HOST,
      ],
    ]);
  });
});

describe('the line about records a computer lost', () => {
  it.each([
    [
      1,
      '2026-12-28T14:02:10Z',
      '2026-12-28T14:02:40Z',
      '1 record of agents’ work, Dec 28, 14:02 UTC',
    ],
    [
      2,
      '2026-12-28T14:02:00Z',
      '2026-12-28T14:10:00Z',
      '2 records of agents’ work, Dec 28, 14:02 to 14:10 UTC',
    ],
    [
      3,
      '2026-12-28T23:58:00Z',
      '2026-12-29T00:05:00Z',
      '3 records of agents’ work, Dec 28, 23:58 to Dec 29, 00:05 UTC',
    ],
  ])('says how many and when: %i', (count, first, last, words) => {
    const emit = vi.fn<NonNullable<RecordPorts['activity']>['emit']>(async () => {});
    const [firstAt, lastAt] = [Date.parse(first), Date.parse(last)];
    writeRecordsLost(
      {
        kind: 'records_lost',
        actor: { kind: 'runtime', runtime: 'dorkos' },
        at: lastAt,
        count,
        firstAt,
        lastAt,
      },
      { activity: { emit } },
      HOST
    );
    expect(emit.mock.calls[0]![0].summary).toBe(
      `A linked computer lost ${words}. Its disk may be full, or a record could not be sent.`
    );
  });
});

describe('a tool call the computer could not save', () => {
  it('is tried once more as the computer stops', async () => {
    turn('codex');
    diskTakes = false;
    recordHeldTurn('codex', { sessionId: CHAT }, { kind: 'stopped', heldBy: 'mark' });
    diskTakes = true;
    keeper.close();
    await homeIsHere();
    expect(held).toHaveBeenCalledTimes(1);
  });

  it('is counted when it can never be sent, and what follows still goes', async () => {
    const emit = vi.fn<NonNullable<RecordPorts['activity']>['emit']>(async () => {});
    setRecordPorts({ activity: { emit } });
    turn('codex');
    keeper.record({ kind: 'beat_noted' } as unknown as ComputerRecord);
    recordHeldTurn('codex', { sessionId: CHAT }, { kind: 'stopped', heldBy: 'mark' });
    await homeIsHere();
    expect(held).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls.map(([line]) => line.summary)).toEqual([
      expect.stringMatching(/^Tide box lost 1 record of agents’ work, /u),
    ]);
    // A run its home can never hear of is counted the same way.
    keeper.lost();
    keeper.flush();
    await homeIsHere();
    expect(emit).toHaveBeenCalledTimes(2);
    // One its producer may not go on without is refused, not counted.
    expect(() =>
      keeper.record({ kind: 'mark_raised', required: true } as unknown as ComputerRecord)
    ).toThrow(UnsendableError);
  });

  it('is counted when too many wait, and the home writes one line once the disk works', async () => {
    const emit = vi.fn<NonNullable<RecordPorts['activity']>['emit']>(async () => {});
    setRecordPorts({ activity: { emit } });
    turn('codex');
    diskTakes = false;
    for (let i = 0; i < KEPT_MAX + 2; i += 1) {
      recordHeldTurn('codex', { sessionId: CHAT }, { kind: 'stopped', heldBy: 'mark' });
    }
    diskTakes = true;
    recordHeldTurn('codex', { sessionId: CHAT }, { kind: 'stopped', heldBy: 'mark' });
    recordHeldTurn('codex', { sessionId: CHAT }, { kind: 'stopped', heldBy: 'mark' });
    await homeIsHere();
    expect(held).toHaveBeenCalledTimes(KEPT_MAX + 2);
    expect(emit.mock.calls).toEqual([
      [
        expect.objectContaining({
          summary: expect.stringMatching(/^Tide box lost 2 records of agents’ work, /u),
          metadata: expect.objectContaining({ count: 2 }),
        }),
      ],
    ]);
  });

  it('is kept, and goes home once, before the ones after it', async () => {
    const toolCall = vi.fn<NonNullable<RecordPorts['toolCall']>>();
    setRecordPorts({ toolCall });
    turn('codex');
    const call = (toolCallId: string) =>
      spaceTurns().toolCalls.record({
        runtime: 'codex',
        sessionId: CHAT,
        toolCallId,
        name: 'shell',
        input: '{}',
        actor: { accountId: 'acct-tide', kind: 'agent', name: 'Tide' },
        outcome: 'ok',
      });
    diskTakes = false;
    expect(call('c-1')).toBe(true);
    diskTakes = true;
    expect(call('c-2')).toBe(true);
    await homeIsHere();
    expect(toolCall.mock.calls.map(([sent]) => sent.toolCallId)).toEqual(['c-1', 'c-2']);
  });

  it('is not written inside a transaction that could still undo it', async () => {
    turn('codex');
    const stop = () =>
      recordHeldTurn('codex', { sessionId: CHAT }, { kind: 'stopped', heldBy: 'mark' });
    diskTakes = false;
    stop();
    diskTakes = true;
    expect(() =>
      computerDb.transaction(() => {
        stop();
        throw new Error('undone');
      })
    ).toThrow('undone');
    keeper.flush();
    await homeIsHere();
    expect(held).toHaveBeenCalledTimes(2);
  });

  it('is tried again with no later call to carry it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    turn('codex');
    diskTakes = false;
    recordHeldTurn('codex', { sessionId: CHAT }, { kind: 'stopped', heldBy: 'mark' });
    diskTakes = true;
    await vi.advanceTimersByTimeAsync(5_000);
    await homeIsHere();
    expect(held).toHaveBeenCalledTimes(1);
  });
});
