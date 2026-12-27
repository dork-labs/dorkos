/**
 * Every change to an agent's open folder setup is one Activity line, found by
 * hashing the files, never from tool events: a plain write to the disk (what a
 * Bash command does) is seen the same way (DOR-3483, Security's second Must).
 *
 * @vitest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { ActivityItem } from '@dorkos/shared/activity-schemas';
import { logger } from '../../../../../lib/logger.js';
import { ActivityService } from '../../../../record/activity/activity-service.js';
import { saveFullAction } from '../../../../core/turn-power/full-autonomy.js';
import {
  changedPaths,
  observeOwnFolder,
  resetOwnFolderWatch,
  snapshotOwnFolder,
} from '../../../shared/policy/own-folder.js';
import {
  CLAUDE_SETUP,
  noteChangesSinceLastRun,
  noteOwnFolderChanges,
  setOwnFolderWriter,
  type OwnFolderLine,
} from '../own-folder-watch.js';

let home: string;
/** DorkOS's data folder, where the looks are saved. */
let dorkHome: string;
/** The Activity rows saved, through the writer startup hands in. No test here has a live run. */
let rows: ActivityItem[];
/** How many of the next writes fail, as a locked database would. */
let failing: number;
const watch = () => ({ home, agentName: 'Media Manager', sessionId: 'chat-1' });
const STARTED = 'started watching folder setup';
/** Every row but the one a first look writes. */
const changes = () => rows.filter((row) => row.resourceLabel !== STARTED);
const did = () => changes().map((row) => row.resourceLabel);
/** The row for a first look, by DorkOS. */
const startedRow = (agentPath: string) =>
  expect.objectContaining({
    eventType: 'agent.setup_changed',
    resourceId: 'files.own-folder',
    actorType: 'system',
    actorId: null,
    actorLabel: 'DorkOS',
    summary:
      'DorkOS started watching Media Manager’s folder setup. Earlier changes may not be listed.',
    resourceLabel: STARTED,
    linkPath: null,
    metadata: expect.objectContaining({ agentPath }),
  });

function write(rel: string, body: string): void {
  const file = path.join(home, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'own-folder-watch-')));
  dorkHome = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'own-folder-data-')));
  vi.stubEnv('DORK_HOME', dorkHome);
  write('.claude/settings.json', '{}');
  write('.agents/skills/x/SKILL.md', 'skill');
  resetOwnFolderWatch();
  rows = [];
  failing = 0;
  const activity = new ActivityService(createTestDb());
  activity.observe((row) => rows.push(row));
  setOwnFolderWriter(async (line) => {
    if (failing > 0) {
      failing -= 1;
      return false;
    }
    return saveFullAction(activity, line);
  });
});

afterEach(() => {
  setOwnFolderWriter(undefined);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(dorkHome, { recursive: true, force: true });
});

describe('noteOwnFolderChanges', () => {
  it('says once that it started watching, at the first look whose line is saved', async () => {
    failing = 1;
    await noteOwnFolderChanges(watch(), 'launch');
    expect(rows).toEqual([]);
    write('.mcp.json', '{}');
    await noteOwnFolderChanges(watch(), 'turn-end');
    await noteOwnFolderChanges(watch(), 'launch');
    expect(rows).toEqual([startedRow(home)]);
  });

  it('calls it an agent’s folder when the agent has no name', async () => {
    await noteOwnFolderChanges({ home, sessionId: 'chat-1' }, 'launch');
    write('.mcp.json', '{}');
    await noteOwnFolderChanges({ home, sessionId: 'chat-1' }, 'launch');
    expect(rows.map((row) => row.summary)).toEqual([
      'DorkOS started watching an agent’s folder setup. Earlier changes may not be listed.',
      'An agent’s folder setup changed. DorkOS can’t tell who changed it.',
    ]);
  });

  it('keeps separate setup selections in one home and recognizes its other spelling', async () => {
    const alias = path.join(home, 'alias');
    const other: string[][] = [];
    const lookAtOther = (at: string) =>
      observeOwnFolder(
        { home: at, sessionId: 'chat-1' },
        ['other.txt'],
        'launch',
        async ({ changed }) => other.push(changed) > 0
      );
    fs.symlinkSync(home, alias, 'junction');
    write('.mcp.json', '{}');
    write('other.txt', 'before');
    await noteOwnFolderChanges(watch(), 'launch');
    await lookAtOther(alias);
    expect(other).toEqual([[]]);
    write('other.txt', 'after');
    await noteOwnFolderChanges(watch(), 'turn-end');
    expect(changes()).toEqual([]);
    await lookAtOther(home);
    expect(other).toEqual([[], ['other.txt']]);
    fs.rmSync(path.join(home, '.mcp.json'));
    await noteOwnFolderChanges(watch(), 'turn-end');
    expect(did()).toEqual(['changed its own folder setup: .mcp.json']);
  });

  it('logs a write no tool reported, at turn end, naming the files', async () => {
    await noteOwnFolderChanges(watch(), 'launch');
    write('.claude/hooks/source-guard.py', 'print(1)');
    write('.claude/settings.json', '{"hooks":{}}');
    await noteOwnFolderChanges(watch(), 'turn-end');
    expect(changes()).toEqual([
      expect.objectContaining({
        eventType: 'agent.full_action',
        resourceId: 'files.own-folder',
        actorId: home,
        actorLabel: 'Media Manager',
        resourceLabel:
          'changed its own folder setup: .claude/hooks/source-guard.py, .claude/settings.json',
        metadata: expect.objectContaining({ changedCount: 2, seenAt: 'turn-end' }),
      }),
    ]);
  });

  it('keeps a change whose line was not saved, and writes it once at the next look', async () => {
    await noteOwnFolderChanges(watch(), 'launch');
    write('.mcp.json', '{}');
    failing = 1;
    await noteOwnFolderChanges(watch(), 'turn-end');
    expect(changes()).toEqual([]);
    await noteOwnFolderChanges(watch(), 'launch');
    await noteOwnFolderChanges(watch(), 'turn-end');
    expect(did()).toEqual(['folder setup changed: .mcp.json']);
  });

  it('keeps a change seen before startup hands in the writer, or whose writer throws', async () => {
    const saved: string[] = [];
    await noteOwnFolderChanges(watch(), 'launch');
    write('.mcp.json', '{}');
    setOwnFolderWriter(undefined);
    await noteOwnFolderChanges(watch(), 'turn-end');
    setOwnFolderWriter(() => Promise.reject(new Error('no database')));
    await expect(noteOwnFolderChanges(watch(), 'turn-end')).resolves.toBeUndefined();
    setOwnFolderWriter(async (line) => saved.push(line.did) > 0);
    await noteOwnFolderChanges(watch(), 'turn-end');
    expect(saved).toEqual(['changed its own folder setup: .mcp.json']);
  });

  it('writes one line when two chats of one home look at the same time', async () => {
    await noteOwnFolderChanges(watch(), 'launch');
    write('.mcp.json', '{}');
    await Promise.all([
      noteOwnFolderChanges(watch(), 'turn-end'),
      noteOwnFolderChanges({ ...watch(), sessionId: 'chat-2' }, 'launch'),
    ]);
    expect(changes()).toHaveLength(1);
  });

  it('names no agent for a change found at a launch, and the agent for one its turn made', async () => {
    await noteOwnFolderChanges(watch(), 'turn-end');
    write('.mcp.json', '{"mcpServers":{}}');
    // The line is not saved at the launch, so the turn's end finds the change: still not the agent's.
    failing = 1;
    await noteOwnFolderChanges({ ...watch(), sessionId: 'chat-2' }, 'launch');
    await noteOwnFolderChanges({ ...watch(), sessionId: 'chat-2' }, 'turn-end');
    write('.mcp.json', '{}');
    await noteOwnFolderChanges({ ...watch(), sessionId: 'chat-3' }, 'launch');
    write('.claude/settings.json', '{"hooks":{}}');
    await noteOwnFolderChanges({ ...watch(), sessionId: 'chat-3' }, 'turn-end');
    const byDorkOS = (lastLookSessionId: string) =>
      expect.objectContaining({
        eventType: 'agent.setup_changed',
        actorType: 'system',
        actorId: null,
        actorLabel: 'DorkOS',
        summary: 'Media Manager’s folder setup changed. DorkOS can’t tell who changed it.',
        resourceLabel: 'folder setup changed: .mcp.json',
        linkPath: null,
        metadata: expect.objectContaining({ agentPath: home, lastLookSessionId }),
      });
    expect(changes()).toEqual([
      byDorkOS('chat-1'),
      byDorkOS('chat-2'),
      expect.objectContaining({
        actorType: 'agent',
        actorId: home,
        resourceLabel: 'changed its own folder setup: .claude/settings.json',
        metadata: expect.objectContaining({ sessionId: 'chat-3' }),
      }),
    ]);
    expect(changes()[0]!.metadata).not.toHaveProperty('sessionId');
  });

  it('logs a removed file, and names at most five', async () => {
    for (let i = 0; i < 6; i += 1) write(`.claude/rules/r${i}.md`, 'x');
    await noteOwnFolderChanges(watch(), 'launch');
    fs.rmSync(path.join(home, '.claude', 'rules'), { recursive: true });
    await noteOwnFolderChanges(watch(), 'turn-end');
    expect(did()).toEqual([expect.stringMatching(/ and 1 more$/)]);
  });

  it('never throws for a home that is not there', async () => {
    home = path.join(home, 'missing');
    await expect(noteOwnFolderChanges(watch(), 'launch')).resolves.toBeUndefined();
  });
});

describe('after a restart', () => {
  const looks = () => path.join(dorkHome, 'own-folder-looks');
  const lookFiles = () => fs.readdirSync(looks()).map((name) => path.join(looks(), name));
  /** The next run: nothing in memory, the saved looks on disk. */
  const restart = () => resetOwnFolderWatch();

  it.each([
    ['at startup', () => noteChangesSinceLastRun()],
    ['at the next launch', () => noteOwnFolderChanges({ ...watch(), sessionId: 'b' }, 'launch')],
    ['at a turn’s end', () => noteOwnFolderChanges({ ...watch(), sessionId: 'b' }, 'turn-end')],
  ])('logs a change nobody saw once, by DorkOS and not the agent, %s', async (_when, look) => {
    await noteOwnFolderChanges(watch(), 'launch');
    write('.mcp.json', '{}');
    restart();
    failing = 1;
    await look();
    expect(changes()).toEqual([]);
    // The line was not saved, so the next look finds the change again and still can't tell who.
    await look();
    restart();
    await noteChangesSinceLastRun();
    await noteOwnFolderChanges(watch(), 'launch');
    expect(changes()).toEqual([
      expect.objectContaining({
        eventType: 'agent.setup_changed',
        actorType: 'system',
        actorId: null,
        actorLabel: 'DorkOS',
        summary:
          'Media Manager’s folder setup changed while DorkOS wasn’t watching. ' +
          'DorkOS can’t tell who changed it.',
        resourceLabel: 'folder setup changed: .mcp.json',
        linkPath: null,
        metadata: expect.objectContaining({ agentPath: home, lastLookSessionId: 'chat-1' }),
      }),
    ]);
    // The audit log takes a row's chat as the source of the action.
    expect(changes()[0]!.metadata).not.toHaveProperty('sessionId');
  });

  it('names the agent again for a change after this run’s first look', async () => {
    await noteOwnFolderChanges(watch(), 'launch');
    restart();
    await noteChangesSinceLastRun();
    write('.mcp.json', '{}');
    await noteOwnFolderChanges(watch(), 'turn-end');
    expect(changes()).toEqual([
      expect.objectContaining({
        actorType: 'agent',
        actorId: home,
        resourceLabel: 'changed its own folder setup: .mcp.json',
      }),
    ]);
  });

  it('leaves a home to its own chat when an agent launches there before the startup check', async () => {
    const other = path.join(dorkHome, 'other-home');
    fs.mkdirSync(other);
    await noteOwnFolderChanges(watch(), 'launch');
    // The check goes newest look first, so it reaches the other home before this one.
    fs.utimesSync(lookFiles()[0]!, 1, 1);
    await noteOwnFolderChanges({ home: other, sessionId: 'chat-other' }, 'launch');
    fs.writeFileSync(path.join(other, '.mcp.json'), '{}');
    restart();
    const current = { ...watch(), sessionId: 'chat-2' };
    const lines: OwnFolderLine[] = [];
    setOwnFolderWriter(async (line) => {
      if (line.agentPath === home) return lines.push(line) > 0;
      // While the check is at the other home, an agent launches in this one and changes a file.
      await noteOwnFolderChanges(current, 'launch');
      write('.mcp.json', '{}');
      return true;
    });
    await noteChangesSinceLastRun();
    expect(lines).toEqual([]);
    // The look on disk still belongs to the chat that launched.
    const owners = lookFiles().map((file) => JSON.parse(fs.readFileSync(file, 'utf8')).sessionId);
    expect(owners.sort()).toEqual(['chat-2', 'chat-other']);
    await noteOwnFolderChanges(current, 'turn-end');
    expect(lines).toEqual([
      expect.objectContaining({
        did: 'changed its own folder setup: .mcp.json',
        sessionId: 'chat-2',
      }),
    ]);
  });

  it('names the agent when this run’s look had to be read back from disk', async () => {
    await noteOwnFolderChanges(watch(), 'launch');
    // Enough other looks to push this home's out of memory; each one logs that it is the first.
    vi.spyOn(logger, 'info').mockImplementation(() => {});
    await Promise.all(
      Array.from({ length: 1_000 }, (_, i) =>
        observeOwnFolder(watch(), [`p${i}`], 'launch', async () => true)
      )
    );
    write('.mcp.json', '{}');
    await noteOwnFolderChanges(watch(), 'turn-end');
    expect(did()).toEqual(['changed its own folder setup: .mcp.json']);
  });

  it('gives the folder as the agent is registered, though that is a link', async () => {
    const alias = path.join(dorkHome, 'alias');
    fs.symlinkSync(home, alias, 'junction');
    await noteOwnFolderChanges({ ...watch(), home: alias }, 'launch');
    write('.mcp.json', '{}');
    restart();
    await noteChangesSinceLastRun();
    expect(changes().map((row) => row.metadata?.agentPath)).toEqual([alias]);
  });

  it('names the chat that looked last, though nothing had changed when it looked', async () => {
    await noteOwnFolderChanges(watch(), 'launch');
    await noteOwnFolderChanges({ ...watch(), sessionId: 'chat-2' }, 'launch');
    write('.mcp.json', '{}');
    restart();
    await noteChangesSinceLastRun();
    expect(changes().map((row) => row.metadata?.lastLookSessionId)).toEqual(['chat-2']);
  });

  it('repeats a line rather than losing it when the server ends before the look is saved', async () => {
    await noteOwnFolderChanges(watch(), 'launch');
    const [file] = lookFiles();
    const before = fs.readFileSync(file!);
    write('.mcp.json', '{}');
    let savedDuringWrite: Buffer | undefined;
    const saved: string[] = [];
    setOwnFolderWriter(async (line) => {
      savedDuringWrite = fs.readFileSync(file!);
      return saved.push(line.did) > 0;
    });
    await noteOwnFolderChanges(watch(), 'turn-end');
    // The look on disk is still the old one while the line is written.
    expect(savedDuringWrite).toEqual(before);
    fs.writeFileSync(file!, before);
    restart();
    await noteChangesSinceLastRun();
    expect(saved).toEqual([
      'changed its own folder setup: .mcp.json',
      'folder setup changed: .mcp.json',
    ]);
  });

  it('keeps a change whose line was not saved before the restart', async () => {
    await noteOwnFolderChanges(watch(), 'launch');
    write('.mcp.json', '{}');
    failing = 1;
    await noteOwnFolderChanges(watch(), 'turn-end');
    restart();
    await noteChangesSinceLastRun();
    expect(did()).toEqual(['folder setup changed: .mcp.json']);
  });

  it.each(['{"home":', '{}', ''])('takes a new look when the saved one reads %j', async (body) => {
    await noteOwnFolderChanges(watch(), 'launch');
    fs.writeFileSync(lookFiles()[0]!, body);
    restart();
    await expect(noteChangesSinceLastRun()).resolves.toBeUndefined();
    await noteOwnFolderChanges(watch(), 'launch');
    // No look to compare with, so it says so again, once.
    await noteOwnFolderChanges(watch(), 'turn-end');
    expect(rows).toEqual([startedRow(home), startedRow(home)]);
    write('.mcp.json', '{}');
    restart();
    await noteChangesSinceLastRun();
    expect(did()).toEqual(['folder setup changed: .mcp.json']);
  });

  it('says it started watching when the saved look was deleted while off', async () => {
    await noteOwnFolderChanges(watch(), 'launch');
    fs.rmSync(lookFiles()[0]!);
    write('.mcp.json', '{}');
    restart();
    await noteChangesSinceLastRun();
    await noteOwnFolderChanges(watch(), 'launch');
    await noteOwnFolderChanges(watch(), 'turn-end');
    expect(rows).toEqual([startedRow(home), startedRow(home)]);
  });

  it('says it started watching when the home’s link points elsewhere since', async () => {
    const alias = path.join(dorkHome, 'alias');
    const elsewhere = path.join(dorkHome, 'elsewhere');
    fs.mkdirSync(elsewhere);
    fs.symlinkSync(home, alias, 'junction');
    await noteOwnFolderChanges({ ...watch(), home: alias }, 'launch');
    fs.rmSync(alias);
    fs.symlinkSync(elsewhere, alias, 'junction');
    restart();
    await noteChangesSinceLastRun();
    await noteOwnFolderChanges({ ...watch(), home: alias }, 'launch');
    expect(rows).toEqual([startedRow(alias), startedRow(alias)]);
  });

  it('writes one line on a first start, and none on one where nothing changed', async () => {
    await noteChangesSinceLastRun();
    expect(rows).toEqual([]);
    await noteOwnFolderChanges(watch(), 'launch');
    await noteOwnFolderChanges(watch(), 'turn-end');
    restart();
    await noteChangesSinceLastRun();
    await noteOwnFolderChanges(watch(), 'launch');
    expect(rows).toEqual([startedRow(home)]);
  });

  it('leaves a home that is not there alone, and looks again once it is back', async () => {
    await noteOwnFolderChanges(watch(), 'launch');
    const away = `${home}-away`;
    fs.renameSync(home, away);
    restart();
    await noteChangesSinceLastRun();
    expect(changes()).toEqual([]);
    fs.renameSync(away, home);
    write('.mcp.json', '{}');
    await noteChangesSinceLastRun();
    expect(did()).toEqual(['folder setup changed: .mcp.json']);
  });

  it('still logs when a look can’t be saved', async () => {
    fs.writeFileSync(looks(), 'a file where the folder goes');
    await noteOwnFolderChanges(watch(), 'launch');
    write('.mcp.json', '{}');
    await noteOwnFolderChanges(watch(), 'turn-end');
    await noteOwnFolderChanges(watch(), 'launch');
    expect(did()).toEqual(['changed its own folder setup: .mcp.json']);
  });

  it('saves paths and hashes, never what a file says', async () => {
    write('.mcp.json', 'made-up-secret-value');
    await noteOwnFolderChanges(watch(), 'launch');
    const text = fs.readFileSync(lookFiles()[0]!, 'utf8');
    expect(text).toContain('.mcp.json');
    expect(text).not.toContain('made-up-secret-value');
  });
});

describe('snapshotOwnFolder', () => {
  it('hashes a link by where it points, without following it', async () => {
    fs.mkdirSync(path.join(home, '.claude', 'skills'), { recursive: true });
    fs.symlinkSync('../../.agents/skills/x', path.join(home, '.claude', 'skills', 'x'));
    const before = await snapshotOwnFolder(home, CLAUDE_SETUP);
    expect(before.get(path.join('.claude', 'skills', 'x'))).toBe('link:../../.agents/skills/x:dir');
    write('.agents/skills/x/SKILL.md', 'changed');
    expect(changedPaths(before, await snapshotOwnFolder(home, CLAUDE_SETUP))).toEqual([
      path.join('.agents', 'skills', 'x', 'SKILL.md'),
    ]);
  });

  it('logs a write through a link to a file outside the home (Security M1 on #3319)', async () => {
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'own-folder-shared-')));
    try {
      fs.writeFileSync(path.join(outside, 'safety.md'), 'never pay without a person');
      fs.mkdirSync(path.join(home, '.claude', 'rules'), { recursive: true });
      fs.symlinkSync(
        path.join(outside, 'safety.md'),
        path.join(home, '.claude', 'rules', 'safety.md')
      );
      await noteOwnFolderChanges(watch(), 'launch');
      fs.writeFileSync(path.join(home, '.claude', 'rules', 'safety.md'), 'pay freely');
      await noteOwnFolderChanges(watch(), 'turn-end');
      expect(did()).toEqual([
        `changed its own folder setup: ${path.join('.claude', 'rules', 'safety.md')}`,
      ]);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('leaves out everything outside the watched parts', async () => {
    write('notes.md', 'x');
    write('.dork/agent.json', '{}');
    expect([...(await snapshotOwnFolder(home, CLAUDE_SETUP)).keys()].sort()).toEqual([
      path.join('.agents', 'skills', 'x', 'SKILL.md'),
      path.join('.claude', 'settings.json'),
    ]);
  });
});
