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
import type { ComputerRecord } from '@dorkos/shared/computer-records';
import {
  setLiveRunRead,
  setRecordSinkSlot,
} from '../../../../core/record-producer/record-producer.js';
import {
  changedPaths,
  observeOwnFolder,
  resetOwnFolderWatch,
  snapshotOwnFolder,
} from '../../../shared/policy/own-folder.js';
import { CLAUDE_SETUP, noteOwnFolderChanges } from '../own-folder-watch.js';

const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
let home: string;
/** The records the watch reported, as the facts sink took them. */
let records: ComputerRecord[];
const watch = () => ({ home, sessionId: 'chat-1' });
/** The one line reported, by what it says it did. */
const did = () =>
  records.map((record) => (record.kind === 'full_action' ? record.did : record.kind));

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
  records = [];
  setRecordSinkSlot({ record: (record) => void records.push(record) });
  setLiveRunRead((chatId) =>
    chatId === 'chat-1' ? { runId: 'run-1', actor: { kind: 'agent', agentId: AGENT } } : undefined
  );
});

afterEach(() => {
  setRecordSinkSlot(undefined);
  setLiveRunRead(undefined);
  fs.rmSync(home, { recursive: true, force: true });
});

describe('noteOwnFolderChanges', () => {
  it('only remembers the first look', async () => {
    await noteOwnFolderChanges(watch(), 'launch');
    expect(records).toEqual([]);
  });

  it('keeps separate setup selections in one home and recognizes its other spelling', async () => {
    const alias = path.join(home, 'alias');
    fs.symlinkSync(home, alias, 'junction');
    write('.mcp.json', '{}');
    write('other.txt', 'before');
    await noteOwnFolderChanges(watch(), 'launch');
    expect(await observeOwnFolder(alias, ['other.txt'])).toEqual([]);
    write('other.txt', 'after');
    await noteOwnFolderChanges(watch(), 'turn-end');
    expect(records).toEqual([]);
    expect(await observeOwnFolder(home, ['other.txt'])).toEqual(['other.txt']);
    fs.rmSync(path.join(home, '.mcp.json'));
    await noteOwnFolderChanges(watch(), 'turn-end');
    expect(did()).toEqual(['changed its own folder setup: .mcp.json']);
  });

  it('logs a write no tool reported, at turn end, naming the files', async () => {
    await noteOwnFolderChanges(watch(), 'launch');
    write('.claude/hooks/source-guard.py', 'print(1)');
    write('.claude/settings.json', '{"hooks":{}}');
    await noteOwnFolderChanges(watch(), 'turn-end');
    expect(records).toEqual([
      expect.objectContaining({
        kind: 'full_action',
        actor: { kind: 'agent', agentId: AGENT },
        runId: 'run-1',
        chatId: 'chat-1',
        actionId: 'files.own-folder',
        did: 'changed its own folder setup: .claude/hooks/source-guard.py, .claude/settings.json',
        facts: expect.objectContaining({ changedCount: 2, seenAt: 'turn-end' }),
      }),
    ]);
  });

  it('reports nothing for a chat with no live run, and never throws', async () => {
    const away = { home, sessionId: 'chat-2' };
    await noteOwnFolderChanges(away, 'launch');
    write('.mcp.json', '{}');
    await expect(noteOwnFolderChanges(away, 'turn-end')).resolves.toBeUndefined();
    expect(records).toEqual([]);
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
