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
const did = () => rows.map((row) => row.resourceLabel);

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
  it('only remembers the first look', async () => {
    await noteOwnFolderChanges(watch(), 'launch');
    expect(rows).toEqual([]);
  });

  it('keeps separate setup selections in one home and recognizes its other spelling', async () => {
    const alias = path.join(home, 'alias');
    const other: string[][] = [];
    const lookAtOther = (at: string) =>
      observeOwnFolder(
        { home: at, sessionId: 'chat-1' },
        ['other.txt'],
        async (changed) => other.push(changed) > 0
      );
    fs.symlinkSync(home, alias, 'junction');
    write('.mcp.json', '{}');
    write('other.txt', 'before');
    await noteOwnFolderChanges(watch(), 'launch');
    await lookAtOther(alias);
    expect(other).toEqual([]);
    write('other.txt', 'after');
    await noteOwnFolderChanges(watch(), 'turn-end');
    expect(rows).toEqual([]);
    await lookAtOther(home);
    expect(other).toEqual([['other.txt']]);
    fs.rmSync(path.join(home, '.mcp.json'));
    await noteOwnFolderChanges(watch(), 'turn-end');
    expect(did()).toEqual(['changed its own folder setup: .mcp.json']);
  });

  it('logs a write no tool reported, at turn end, naming the files', async () => {
    await noteOwnFolderChanges(watch(), 'launch');
    write('.claude/hooks/source-guard.py', 'print(1)');
    write('.claude/settings.json', '{"hooks":{}}');
    await noteOwnFolderChanges(watch(), 'turn-end');
    expect(rows).toEqual([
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
    expect(rows).toEqual([]);
    await noteOwnFolderChanges(watch(), 'launch');
    await noteOwnFolderChanges(watch(), 'turn-end');
    expect(did()).toEqual(['changed its own folder setup: .mcp.json']);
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
    expect(rows).toHaveLength(1);
  });

  it('logs a change made between turns at the next launch, then nothing while it holds still', async () => {
    await noteOwnFolderChanges(watch(), 'turn-end');
    write('.mcp.json', '{"mcpServers":{}}');
    await noteOwnFolderChanges(watch(), 'launch');
    await noteOwnFolderChanges(watch(), 'turn-end');
    expect(did()).toEqual(['changed its own folder setup: .mcp.json']);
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
    expect(rows).toEqual([]);
    // The line was not saved, so the next look finds the change again and still can't tell who.
    await look();
    restart();
    await noteChangesSinceLastRun();
    await noteOwnFolderChanges(watch(), 'launch');
    expect(rows).toEqual([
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
    expect(rows[0]!.metadata).not.toHaveProperty('sessionId');
  });

  it('names the agent again for a change after this run’s first look', async () => {
    await noteOwnFolderChanges(watch(), 'launch');
    restart();
    await noteChangesSinceLastRun();
    write('.mcp.json', '{}');
    await noteOwnFolderChanges(watch(), 'turn-end');
    expect(rows).toEqual([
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
        observeOwnFolder(watch(), [`p${i}`], async () => true)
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
    expect(rows.map((row) => row.metadata?.agentPath)).toEqual([alias]);
  });

  it('names the chat that looked last, though nothing had changed when it looked', async () => {
    await noteOwnFolderChanges(watch(), 'launch');
    await noteOwnFolderChanges({ ...watch(), sessionId: 'chat-2' }, 'launch');
    write('.mcp.json', '{}');
    restart();
    await noteChangesSinceLastRun();
    expect(rows.map((row) => row.metadata?.lastLookSessionId)).toEqual(['chat-2']);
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
    expect(rows).toEqual([]);
    write('.mcp.json', '{}');
    restart();
    await noteChangesSinceLastRun();
    expect(did()).toEqual(['folder setup changed: .mcp.json']);
  });

  it('writes nothing on a first start, or on one where nothing changed', async () => {
    await noteChangesSinceLastRun();
    await noteOwnFolderChanges(watch(), 'launch');
    await noteOwnFolderChanges(watch(), 'turn-end');
    restart();
    await noteChangesSinceLastRun();
    await noteOwnFolderChanges(watch(), 'launch');
    expect(rows).toEqual([]);
  });

  it('leaves a home that is not there alone, and looks again once it is back', async () => {
    await noteOwnFolderChanges(watch(), 'launch');
    const away = `${home}-away`;
    fs.renameSync(home, away);
    restart();
    await noteChangesSinceLastRun();
    expect(rows).toEqual([]);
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
