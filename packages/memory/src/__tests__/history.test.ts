import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { MEMORY_INBOX_DESCRIPTION } from '@dorkos/shared/memory-tidy';

import { MEMORY_MAX_CHARS } from '../constants.js';
import { parseFrontmatter } from '../notes.js';
import {
  SNAPSHOTS_KEPT,
  listMemorySnapshots,
  recordSnapshotWrites,
  snapshotMemory,
  undoMemorySnapshot,
} from '../history.js';

let root: string;
let agentPath: string;
let historyDir: string;

const BEFORE =
  '## Notes\n- one fact (noted in #ops, 2026-10-01)\n- two fact (noted in #ops, 2026-10-02)\n';
const AFTER = '## Notes\n- one and two (noted in #ops, 2026-10-01; noted in #ops, 2026-10-02)\n';
const INBOX =
  '---\nname: inbox\ndescription: "waiting"\n---\n- three fact (noted in a direct chat, 2026-10-03)\n';

/** Write a file under the staged agent's `.dork/`. */
async function seed(rel: string, content: string): Promise<void> {
  const file = path.join(agentPath, '.dork', rel);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content, 'utf8');
}

/** Read a file under the staged agent's `.dork/`, or `null`. */
async function read(rel: string): Promise<string | null> {
  return readFile(path.join(agentPath, '.dork', rel), 'utf8').catch(() => null);
}

/** Take a snapshot, then write and record a tidy-shaped change. */
async function snapshotAndChange(): Promise<string> {
  const { id } = await snapshotMemory(agentPath, historyDir, 'tidy');
  await seed('MEMORY.md', AFTER);
  await seed('memory/release-steps.md', '---\nname: release-steps\n---\n- moved line\n');
  await rm(path.join(agentPath, '.dork', 'memory', 'inbox.md'));
  await recordSnapshotWrites(
    historyDir,
    id,
    new Map<string, string | null>([
      ['memory/release-steps.md', '---\nname: release-steps\n---\n- moved line\n'],
      ['MEMORY.md', AFTER],
      ['memory/inbox.md', null],
    ])
  );
  return id;
}

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'dorkos-memory-history-'));
  agentPath = path.join(root, 'agents', 'alpha');
  historyDir = path.join(root, 'history', 'alpha');
  await seed('MEMORY.md', BEFORE);
  await seed('memory/inbox.md', INBOX);
});

afterEach(async () => {
  vi.useRealTimers();
  await rm(root, { recursive: true, force: true });
});

describe('snapshotMemory', () => {
  it('copies MEMORY.md and every notes file byte for byte', async () => {
    const odd =
      '## Notes\r\n- café ünïcode 🚀 trailing  \n\n\n- tab\there (noted in #ops, 2026-10-01)';
    await seed('MEMORY.md', odd);

    const manifest = await snapshotMemory(agentPath, historyDir, 'tidy');

    expect(manifest.files.sort()).toEqual(['MEMORY.md', 'memory/inbox.md']);
    const before = path.join(historyDir, manifest.id, 'before');
    expect(await readFile(path.join(before, 'MEMORY.md'), 'utf8')).toBe(odd);
    expect(await readFile(path.join(before, 'memory', 'inbox.md'), 'utf8')).toBe(INBOX);
  });

  it(`keeps only the newest ${SNAPSHOTS_KEPT}`, async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const ids: string[] = [];
    for (let i = 0; i < SNAPSHOTS_KEPT + 2; i += 1) {
      vi.setSystemTime(new Date(Date.UTC(2026, 9, 1, 0, i)));
      ids.push((await snapshotMemory(agentPath, historyDir, 'tidy')).id);
    }

    const kept = (await listMemorySnapshots(historyDir)).map((snapshot) => snapshot.id);

    expect(kept).toHaveLength(SNAPSHOTS_KEPT);
    expect(kept[0]).toBe(ids.at(-1));
    expect(kept).not.toContain(ids[0]);
    expect(kept).not.toContain(ids[1]);
    expect(await readdir(historyDir)).toHaveLength(SNAPSHOTS_KEPT);
  });
});

describe('undoMemorySnapshot', () => {
  it('puts back every file the change wrote', async () => {
    const id = await snapshotAndChange();

    await undoMemorySnapshot(agentPath, historyDir, id);

    expect(await read('MEMORY.md')).toBe(BEFORE);
    expect(await read('memory/inbox.md')).toBe(INBOX);
    expect(await read('memory/release-steps.md')).toBeNull();
  });

  it('keeps a note saved after the change', async () => {
    const id = await snapshotAndChange();
    const later = '- four fact (noted in a direct chat, 2026-10-04)';
    await seed('MEMORY.md', `${AFTER}${later}\n`);

    await undoMemorySnapshot(agentPath, historyDir, id);

    expect(await read('MEMORY.md')).toBe(`${BEFORE}${later}\n`);
  });

  it('refuses a second undo of the same change', async () => {
    const id = await snapshotAndChange();
    await undoMemorySnapshot(agentPath, historyDir, id);
    await seed('MEMORY.md', AFTER);

    await expect(undoMemorySnapshot(agentPath, historyDir, id)).rejects.toThrow(/cannot be undone/);
    expect(await read('MEMORY.md')).toBe(AFTER);
  });

  it('runs one of two undos of the same change at once and refuses the other', async () => {
    const id = await snapshotAndChange();

    const results = await Promise.allSettled([
      undoMemorySnapshot(agentPath, historyDir, id),
      undoMemorySnapshot(agentPath, historyDir, id),
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const refused = results.find((result) => result.status === 'rejected');
    expect((refused as PromiseRejectedResult).reason.message).toBe('This change cannot be undone.');
    expect(await read('MEMORY.md')).toBe(BEFORE);
  });

  it('marks the change undone before it restores anything', async () => {
    const id = await snapshotAndChange();
    // A file the restore cannot place stops it partway: the claim is already made.
    const manifestFile = path.join(historyDir, id, 'snapshot.json');
    const manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
    await writeFile(manifestFile, JSON.stringify({ ...manifest, wrote: ['memory/../x.md'] }));

    await expect(undoMemorySnapshot(agentPath, historyDir, id)).rejects.toThrow('No such file.');
    await expect(undoMemorySnapshot(agentPath, historyDir, id)).rejects.toThrow(/cannot be undone/);
  });

  it('sends newer notes to the inbox when they would push MEMORY.md past its cap', async () => {
    const big = `## Notes\n- ${'x'.repeat(MEMORY_MAX_CHARS - 60)} (noted in #ops, 2026-10-01)\n`;
    await seed('MEMORY.md', big);
    const id = await snapshotAndChange();
    const later = '- four fact saved after the tidy (noted in a direct chat, 2026-10-04)';
    await seed('MEMORY.md', `${AFTER}${later}\n`);

    await undoMemorySnapshot(agentPath, historyDir, id);

    expect(await read('MEMORY.md')).toBe(big);
    expect(await read('memory/inbox.md')).toBe(`${INBOX}${later}\n`);
  });

  it('creates the inbox for those notes when there is none', async () => {
    const big = `## Notes\n- ${'x'.repeat(MEMORY_MAX_CHARS - 60)} (noted in #ops, 2026-10-01)\n`;
    await seed('MEMORY.md', big);
    const { id } = await snapshotMemory(agentPath, historyDir, 'tidy');
    await rm(path.join(agentPath, '.dork', 'memory', 'inbox.md'));
    const later = '- four fact saved after the tidy (noted in a direct chat, 2026-10-04)';
    await seed('MEMORY.md', `${AFTER}${later}\n`);
    await recordSnapshotWrites(historyDir, id, new Map([['MEMORY.md', AFTER]]));

    await undoMemorySnapshot(agentPath, historyDir, id);

    expect(await read('MEMORY.md')).toBe(big);
    const inbox = parseFrontmatter((await read('memory/inbox.md'))!);
    expect(inbox).toMatchObject({ description: MEMORY_INBOX_DESCRIPTION, body: `${later}\n` });
  });

  it('says a missing snapshot cannot be undone, not a raw file error', async () => {
    await expect(
      undoMemorySnapshot(agentPath, historyDir, '2026-10-01T00-00-00-000Z-abcdef')
    ).rejects.toThrow(new Error('This change cannot be undone.'));
  });

  it('refuses a snapshot whose change was never recorded', async () => {
    const { id } = await snapshotMemory(agentPath, historyDir, 'tidy');

    await expect(undoMemorySnapshot(agentPath, historyDir, id)).rejects.toThrow(/cannot be undone/);
  });

  it.each(['../alpha', '..', 'a/b', 'x.json'])(
    'refuses an id with path characters: %s',
    async (id) => {
      await expect(undoMemorySnapshot(agentPath, historyDir, id)).rejects.toThrow(
        'No such snapshot.'
      );
    }
  );
});
