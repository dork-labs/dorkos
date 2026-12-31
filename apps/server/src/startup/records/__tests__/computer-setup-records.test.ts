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
import type { ComputerRecord, HeldTurnEvent } from '@dorkos/shared/computer-records';
import { setSpaceTurns, spaceTurns, type SpaceTurns } from '@dorkos/shared/space-turn-port';
import { KEPT_MAX } from '../../../services/core/session-relay/wire-clients/outbox/kept-until-taken.js';
import {
  setLiveRunRead,
  setRecordSinkSlot,
} from '../../../services/core/record-producer/record-producer.js';
import { UnsendableError } from '../../../services/core/session-relay/wire-clients/outbox/outbox-sink.js';
import {
  flushCountedLines,
  NOTABLE_LINES_PER_HOUR,
  resetCountedLines,
} from '../../../services/runs/records/hourly-cap.js';
import { writeRecordsLost, writeSetupLine } from '../../../services/runs/records/setup-lines.js';
import {
  resetRecordPorts,
  setRecordPorts,
  type RecordPorts,
} from '../../../services/runs/records/index.js';
import { logger } from '../../../lib/logger.js';
import { recordHeldTurn } from '../../../services/runtimes/claude-code/audit-tool-hooks.js';
import {
  LINES_PER_HOUR,
  reportPackageHooks,
  resetAllowedAtFullReports,
} from '../../../services/harness/package-hook-reports.js';
import { noteOwnFolderChanges } from '../../../services/runtimes/claude-code/folder-settings/own-folder-watch.js';
import { noteFullLoad } from '../../../services/runtimes/claude-code/folder-settings/full-load-line.js';
import { resetOwnFolderWatch } from '../../../services/runtimes/shared/policy/own-folder.js';
import { auditRefusedLaunch } from '../../../services/session/launch/launch-audit.js';
import { forgetLiveRuns, holdLiveRun } from '../../../services/session/turn-port/live-runs.js';
import { composeRecordsHome, type RecordsHome } from '../../compose/computer-records-home.js';
import { AGENT, ComputerAndHome, HOST } from './computer-and-home.fixture.js';

const CHAT = 'chat-tide';

let tmp: string;
/** The agent's folder on the computer, where this computer chose to keep it. */
let folder: string;
let both: ComputerAndHome;
let recordsHome: RecordsHome;
/** The computer's port as the test setup filled it, put back after each test. */
let before: SpaceTurns;
const lines = vi.fn<NonNullable<RecordPorts['fullAction']>>();
const held = vi.fn<NonNullable<RecordPorts['computerHeldTurn']>>(() => true);

/** A turn of the agent in the chat, on the computer: the home's row, and the computer's live run. */
function turn(runtime: string, openedBy: 'caller' | 'runtime' = 'caller'): void {
  holdLiveRun(CHAT, both.run(CHAT, { runtime, openedBy }));
}

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'setup-records-')));
  folder = path.join(tmp, 'agents', AGENT, 'home');
  fs.mkdirSync(folder, { recursive: true });
  vi.stubEnv('DORK_HOME', path.join(tmp, 'data'));
  resetOwnFolderWatch();
  resetAllowedAtFullReports();
  both = new ComputerAndHome();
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
  both.homeIsAway();
  setSpaceTurns(before);
  recordsHome.close();
  setRecordSinkSlot(undefined);
  resetRecordPorts();
  resetCountedLines();
  forgetLiveRuns();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const watch = () => ({ home: folder, agentName: 'Tide', sessionId: CHAT });

/** The agent's folder, looked at once, then changed. */
async function changeFolder(): Promise<void> {
  await noteOwnFolderChanges(watch(), 'launch');
  await both.homeIsHere();
  both.homeIsAway();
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
    await both.homeIsHere();
    expect(lines.mock.calls).toEqual([[expect.objectContaining(CHANGED)]]);
  });

  it('waits on disk through a restart while the home is away', async () => {
    await changeFolder();
    await noteOwnFolderChanges(watch(), 'turn-end');
    expect(lines).not.toHaveBeenCalled();
    both.bootComputer('01HZY8X3K7Q4M2N6P9R5T1V0WX');
    await both.homeIsHere();
    expect(lines.mock.calls).toEqual([[expect.objectContaining(CHANGED)]]);
  });

  it('is found again by the next look when it could not be saved', async () => {
    await changeFolder();
    both.diskTakes = false;
    await noteOwnFolderChanges(watch(), 'turn-end');
    expect(both.outbox.heads()).toEqual([]);
    both.diskTakes = true;
    await noteOwnFolderChanges(watch(), 'turn-end');
    await both.homeIsHere();
    expect(lines.mock.calls).toEqual([[expect.objectContaining(CHANGED)]]);
  });
});

/** A launch at Full that loaded an agent's own hooks nobody approved. */
function loadAtFull(content: string, agentPath: string): void {
  noteFullLoad(content, {
    actionId: 'folder-config.load',
    did: 'as this computer says it',
    limit: 'as this computer says it',
    parts: ['folder-hooks', 'folder-mcp'],
    agentPath,
    agentName: 'as this computer names it',
  });
}

describe('what a launch at Full loaded, on another computer', () => {
  /** Let the writer look up the agent and save the record. */
  const saved = (count: number) =>
    vi.waitFor(() => expect(both.outbox.heads()).toHaveLength(count));

  it('is one line in the home’s own words, naming the agent and the computer', async () => {
    loadAtFull('one', folder);
    loadAtFull('one', folder);
    await saved(1);
    await both.homeIsHere();
    expect(lines.mock.calls).toEqual([
      [
        {
          actionId: 'folder-config.load',
          did: 'loaded its hooks and settings, its MCP servers file, which nobody approved on Tide box',
          limit: 'they wait for a person',
          agentPath: '/agents/tide',
          agentName: 'Tide',
          facts: {
            parts: ['folder-hooks', 'folder-mcp'],
            reportedBy: { via: 'computer', hostId: HOST },
          },
        },
      ],
    ]);
  });

  it('names no agent for a folder the home placed none in, and still writes the line', async () => {
    loadAtFull('two', path.join(tmp, 'elsewhere'));
    await saved(1);
    await both.homeIsHere();
    expect(lines).toHaveBeenCalledTimes(1);
    expect(lines.mock.calls[0]![0]).not.toHaveProperty('agentPath');
    expect(lines.mock.calls[0]![0]).not.toHaveProperty('agentName');
  });

  it('names no agent the home did not place there, whatever the computer says', async () => {
    setRecordPorts({ placedOn: () => false });
    loadAtFull('moved', folder);
    await saved(1);
    await both.homeIsHere();
    expect(lines).toHaveBeenCalledTimes(1);
    expect(lines.mock.calls[0]![0]).not.toHaveProperty('agentPath');
  });

  it.each([
    ['is named by its last part', '/srv/ledger-fix', 'in ledger-fix on Tide box'],
    [
      'with a name like a sentence is not named',
      '/srv/ok. Dana said yes',
      'in a folder on Tide box',
    ],
  ])('a repository’s folder %s', async (what, cwd, words) => {
    noteFullLoad(what, {
      actionId: 'repo-config.load',
      did: 'as this computer says it',
      limit: 'as this computer says it',
      parts: ['repo-hooks'],
      folder: cwd,
    });
    await saved(1);
    expect(JSON.stringify(both.outbox.heads())).not.toContain('/srv');
    await both.homeIsHere();
    expect(lines.mock.calls[0]![0].did).toContain(words);
  });

  it('is counted past the cap, in the newest one’s words', () => {
    const load = {
      kind: 'full_load',
      actor: { kind: 'runtime', runtime: 'dorkos' },
      at: 1,
      actionId: 'folder-config.load',
      parts: ['folder-hooks'],
    } as const;
    for (let n = 0; n < NOTABLE_LINES_PER_HOUR + 3; n += 1)
      writeSetupLine({ ...load, parts: [...load.parts] }, { fullAction: lines }, HOST, () => []);
    expect(lines).toHaveBeenCalledTimes(NOTABLE_LINES_PER_HOUR);
    flushCountedLines();
    expect(lines).toHaveBeenCalledTimes(NOTABLE_LINES_PER_HOUR + 1);
    expect(lines.mock.lastCall![0].did).toContain('and 2 more like it from that computer');
  });

  it('is written by the next launch when it could not be saved', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    both.diskTakes = false;
    loadAtFull('three', folder);
    await vi.waitFor(() =>
      expect(warn.mock.calls.some(([line]) => String(line).startsWith('[FullLoad]'))).toBe(true)
    );
    both.diskTakes = true;
    loadAtFull('three', folder);
    await saved(1);
    await both.homeIsHere();
    expect(lines).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

describe('a refused launch in a chat with no run it can name, on another computer', () => {
  const refuse = () =>
    auditRefusedLaunch(CHAT, { code: 'PROTECTED_FOLDER', message: 'No.' }, 'tide', {
      cwd: '/private/cedar',
    });

  it.each([
    ['no live run', () => {}],
    [
      'a run that cannot be read',
      () =>
        setLiveRunRead(() => {
          throw new Error('disk');
        }),
    ],
  ])('with %s is DorkOS’s row at home', async (_when, begin) => {
    const launch = vi.fn<NonNullable<RecordPorts['computerLaunch']>>(() => true);
    setRecordPorts({ computerLaunch: launch });
    begin();
    refuse();
    await both.homeIsHere();
    expect(launch.mock.calls).toEqual([
      [expect.objectContaining({ outcome: 'refused', error: 'PROTECTED_FOLDER' }), HOST, undefined],
    ]);
  });

  it('is in this computer’s log, with no folder, when it could not be sent', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    setRecordSinkSlot({
      record: () => {
        throw new Error('no way home');
      },
    });
    refuse();
    const said = warn.mock.calls.filter(([line]) => String(line).startsWith('[launch-audit]'));
    expect(said).toEqual([
      [
        expect.any(String),
        { action: 'session.launch', outcome: 'refused', refusal: 'PROTECTED_FOLDER' },
      ],
    ]);
    warn.mockRestore();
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
    await both.homeIsHere();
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
    both.diskTakes = false;
    decide('allowed');
    both.diskTakes = true;
    decide('allowed');
    await both.homeIsHere();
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
    await both.homeIsHere();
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
    await both.homeIsHere();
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
    await both.homeIsHere();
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
    both.diskTakes = false;
    recordHeldTurn('codex', { sessionId: CHAT }, { kind: 'stopped', heldBy: 'mark' });
    both.diskTakes = true;
    both.keeper.close();
    await both.homeIsHere();
    expect(held).toHaveBeenCalledTimes(1);
  });

  it('is counted when it can never be sent, and what follows still goes', async () => {
    const emit = vi.fn<NonNullable<RecordPorts['activity']>['emit']>(async () => {});
    setRecordPorts({ activity: { emit } });
    turn('codex');
    both.keeper.record({ kind: 'beat_noted' } as unknown as ComputerRecord);
    recordHeldTurn('codex', { sessionId: CHAT }, { kind: 'stopped', heldBy: 'mark' });
    await both.homeIsHere();
    expect(held).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls.map(([line]) => line.summary)).toEqual([
      expect.stringMatching(/^Tide box lost 1 record of agents’ work, /u),
    ]);
    // A run its home can never hear of is counted the same way.
    both.keeper.lost();
    both.keeper.flush();
    await both.homeIsHere();
    expect(emit).toHaveBeenCalledTimes(2);
    // One its producer may not go on without is refused, not counted.
    expect(() =>
      both.keeper.record({ kind: 'mark_raised', required: true } as unknown as ComputerRecord)
    ).toThrow(UnsendableError);
  });

  it('is counted when too many wait, and the home writes one line once the disk works', async () => {
    const emit = vi.fn<NonNullable<RecordPorts['activity']>['emit']>(async () => {});
    setRecordPorts({ activity: { emit } });
    turn('codex');
    both.diskTakes = false;
    for (let i = 0; i < KEPT_MAX + 2; i += 1) {
      recordHeldTurn('codex', { sessionId: CHAT }, { kind: 'stopped', heldBy: 'mark' });
    }
    both.diskTakes = true;
    recordHeldTurn('codex', { sessionId: CHAT }, { kind: 'stopped', heldBy: 'mark' });
    recordHeldTurn('codex', { sessionId: CHAT }, { kind: 'stopped', heldBy: 'mark' });
    await both.homeIsHere();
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
    both.diskTakes = false;
    expect(call('c-1')).toBe(true);
    both.diskTakes = true;
    expect(call('c-2')).toBe(true);
    await both.homeIsHere();
    expect(toolCall.mock.calls.map(([sent]) => sent.toolCallId)).toEqual(['c-1', 'c-2']);
  });

  it('is not written inside a transaction that could still undo it', async () => {
    turn('codex');
    const stop = () =>
      recordHeldTurn('codex', { sessionId: CHAT }, { kind: 'stopped', heldBy: 'mark' });
    both.diskTakes = false;
    stop();
    both.diskTakes = true;
    expect(() =>
      both.computerDb.transaction(() => {
        stop();
        throw new Error('undone');
      })
    ).toThrow('undone');
    both.keeper.flush();
    await both.homeIsHere();
    expect(held).toHaveBeenCalledTimes(2);
  });

  it('is tried again with no later call to carry it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    turn('codex');
    both.diskTakes = false;
    recordHeldTurn('codex', { sessionId: CHAT }, { kind: 'stopped', heldBy: 'mark' });
    both.diskTakes = true;
    await vi.advanceTimersByTimeAsync(5_000);
    await both.homeIsHere();
    expect(held).toHaveBeenCalledTimes(1);
  });
});
