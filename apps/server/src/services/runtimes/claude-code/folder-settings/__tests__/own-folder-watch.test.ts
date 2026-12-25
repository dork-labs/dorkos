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
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { ActivityItem } from '@dorkos/shared/activity-schemas';
import { ActivityService } from '../../../../record/activity/activity-service.js';
import { saveFullAction } from '../../../../core/turn-power/full-autonomy.js';
import {
  changedPaths,
  observeOwnFolder,
  resetOwnFolderWatch,
  snapshotOwnFolder,
} from '../../../shared/policy/own-folder.js';
import { CLAUDE_SETUP, noteOwnFolderChanges, setOwnFolderWriter } from '../own-folder-watch.js';

let home: string;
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
  fs.rmSync(home, { recursive: true, force: true });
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
      observeOwnFolder(at, ['other.txt'], async (changed) => other.push(changed) > 0);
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
