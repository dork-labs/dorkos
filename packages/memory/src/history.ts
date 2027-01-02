/**
 * Snapshots of an agent's memory files, and Undo (DOR-4312).
 *
 * Before a tidy or any other bulk change, `MEMORY.md` and every notes file are
 * copied byte for byte, stamps and all, into a history folder the caller
 * chooses. The server keeps it in its own data folder, outside the agent's, so
 * an agent cannot edit its own history. The newest {@link SNAPSHOTS_KEPT} are
 * kept.
 *
 * Undo puts back what a change wrote, and keeps any note saved since: a line in
 * the file now that the change did not write is added back after the restore.
 * When those lines would push `MEMORY.md` past its cap, they go to the inbox
 * notes file instead, so nothing is lost or cut.
 *
 * @module memory/history
 */
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { withFileLock } from '@dorkos/shared/atomic-write';
import { readFileThroughSwap } from '@dorkos/shared/file-swap';
import { MEMORY_INBOX_DESCRIPTION, MEMORY_INBOX_NOTE } from '@dorkos/shared/memory-tidy';

import { MEMORY_FILE_NAME, MEMORY_MAX_CHARS, MEMORY_NOTES_DIR_NAME } from './constants.js';
import { ensureNotesDir, noteTemplate } from './notes.js';
import { normalizeTail } from './ops.js';
import { resolveMemoryFile, resolveNoteFile, resolveNotesDir } from './paths.js';

/** How many snapshots one agent keeps. */
export const SNAPSHOTS_KEPT = 14;

/** What a snapshot records about itself. */
export interface MemorySnapshotManifest {
  id: string;
  at: string;
  /** Why it was taken, e.g. `'tidy'`. */
  reason: string;
  /** Every file it holds, relative to `.dork/`: `MEMORY.md` or `memory/<name>.md`. */
  files: string[];
  /** The files the change then wrote (`null` = it removed the file), once recorded. */
  wrote?: string[];
  /** Set once Undo has put it back. */
  undoneAt?: string;
}

/** The manifest's file name inside a snapshot. */
const MANIFEST = 'snapshot.json';

/**
 * Copy `MEMORY.md` and every notes file into a new snapshot.
 *
 * @param agentPath - The agent's own directory.
 * @param historyDir - This agent's history folder.
 * @param reason - Why, for the list.
 * @returns The snapshot's manifest.
 */
export async function snapshotMemory(
  agentPath: string,
  historyDir: string,
  reason: string
): Promise<MemorySnapshotManifest> {
  const id = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(3).toString('hex')}`;
  const dir = path.join(historyDir, id);
  const files: string[] = [];
  for (const [rel, abs] of await memoryFiles(agentPath)) {
    const content = await readOrNull(abs);
    if (content === null) continue;
    await writeCopy(path.join(dir, 'before', rel), content);
    files.push(rel);
  }
  const manifest: MemorySnapshotManifest = { id, at: new Date().toISOString(), reason, files };
  await writeCopy(path.join(dir, MANIFEST), JSON.stringify(manifest, null, 2));
  await prune(historyDir);
  return manifest;
}

/**
 * Record what a change wrote, so Undo can tell it from notes saved later.
 *
 * @param historyDir - This agent's history folder.
 * @param id - The snapshot taken before the change.
 * @param wrote - Each file the change wrote, by its `.dork/`-relative name, and
 *   its new content (`null` when the change removed it).
 */
export async function recordSnapshotWrites(
  historyDir: string,
  id: string,
  wrote: ReadonlyMap<string, string | null>
): Promise<void> {
  const manifest = await readManifest(historyDir, id);
  for (const [rel, content] of wrote) {
    if (content !== null) await writeCopy(path.join(historyDir, id, 'after', rel), content);
  }
  manifest.wrote = [...wrote.keys()];
  await writeCopy(path.join(historyDir, id, MANIFEST), JSON.stringify(manifest, null, 2));
}

/**
 * Every snapshot, newest first.
 *
 * @param historyDir - This agent's history folder.
 */
export async function listMemorySnapshots(historyDir: string): Promise<MemorySnapshotManifest[]> {
  const ids = (await readdir(historyDir).catch(() => [] as string[]))
    .filter((id) => SNAPSHOT_ID.test(id))
    .sort()
    .reverse();
  const manifests: MemorySnapshotManifest[] = [];
  for (const id of ids) {
    const manifest = await readManifest(historyDir, id).catch(() => null);
    if (manifest) manifests.push(manifest);
  }
  return manifests;
}

/**
 * Put back what the change after a snapshot wrote, keeping notes saved since.
 *
 * Each file the change wrote goes back to its snapshot copy (or away, when the
 * snapshot had none), and every line in it now that the change did not write is
 * added after. Each file is restored under the same lock `memory_write` takes.
 * For `MEMORY.md`, when its copy plus those lines would pass the cap, the lines
 * go to the end of the inbox notes file instead.
 *
 * The undo is claimed before any file is touched: one undo of a snapshot runs at
 * a time in this process, and `undoneAt` is on disk before the first restore, so
 * a second undo of the same change is refused rather than run twice.
 *
 * @param agentPath - The agent's own directory.
 * @param historyDir - This agent's history folder.
 * @param id - The snapshot to restore.
 * @throws When the snapshot does not exist, recorded no writes, or was undone.
 */
export async function undoMemorySnapshot(
  agentPath: string,
  historyDir: string,
  id: string
): Promise<MemorySnapshotManifest> {
  if (!/^[\w-]+$/.test(id)) throw new Error('No such snapshot.');
  const key = path.join(historyDir, id);
  if (undoing.has(key)) throw new Error(CANNOT_UNDO);
  undoing.add(key);
  try {
    const manifest = await readManifest(historyDir, id).catch(() => {
      throw new Error(CANNOT_UNDO);
    });
    if (!manifest.wrote || manifest.undoneAt) throw new Error(CANNOT_UNDO);
    manifest.undoneAt = new Date().toISOString();
    await writeCopy(path.join(historyDir, id, MANIFEST), JSON.stringify(manifest, null, 2));
    const files = new Map(await memoryFiles(agentPath));
    for (const rel of manifest.wrote) {
      const abs = files.get(rel) ?? resolveRel(agentPath, rel);
      const before = await readOrNull(path.join(historyDir, id, 'before', rel));
      const after = await readOrNull(path.join(historyDir, id, 'after', rel));
      await withFileLock(abs, async (write) => {
        const now = await readOrNull(abs);
        const written = new Set((after ?? '').split('\n'));
        const newer = (now ?? '')
          .split('\n')
          .filter((line) => line.startsWith('- ') && !written.has(line));
        const restored =
          before === null ? newer.join('\n') : `${before.trimEnd()}\n${newer.join('\n')}`;
        if (
          rel === MEMORY_FILE_NAME &&
          before !== null &&
          newer.length > 0 &&
          normalizeTail(restored).length > MEMORY_MAX_CHARS
        ) {
          await write(before);
          await appendToInbox(agentPath, newer);
        } else if (restored.trim() === '') await rm(abs, { force: true });
        else await write(normalizeTail(restored));
      });
    }
    return manifest;
  } finally {
    undoing.delete(key);
  }
}

/** The refusal for an undo that cannot run. */
const CANNOT_UNDO = 'This change cannot be undone.';

/** Snapshots being undone right now, by folder: one undo of each at a time. */
const undoing = new Set<string>();

/**
 * Add lines to the end of the inbox notes file, creating it when missing, under
 * its own lock. Taken inside the `MEMORY.md` lock: the same order a tidy's
 * commit takes them in, so the two cannot wait on each other.
 */
async function appendToInbox(agentPath: string, lines: readonly string[]): Promise<void> {
  const inbox = resolveNoteFile(agentPath, MEMORY_INBOX_NOTE);
  await ensureNotesDir(agentPath);
  await withFileLock(inbox, async (write) => {
    const current =
      (await readOrNull(inbox)) ?? noteTemplate(MEMORY_INBOX_NOTE, MEMORY_INBOX_DESCRIPTION);
    await write(`${current.trimEnd()}\n${lines.join('\n')}\n`);
  });
}

/** `MEMORY.md` and each notes file, as `[relative name, absolute path]`. */
async function memoryFiles(agentPath: string): Promise<Array<[string, string]>> {
  const out: Array<[string, string]> = [[MEMORY_FILE_NAME, resolveMemoryFile(agentPath)]];
  const notesDir = resolveNotesDir(agentPath);
  for (const name of await readdir(notesDir).catch(() => [] as string[])) {
    if (name.endsWith('.md'))
      out.push([`${MEMORY_NOTES_DIR_NAME}/${name}`, path.join(notesDir, name)]);
  }
  return out;
}

/** A `.dork/`-relative name, back to its absolute path, only for the two shapes a snapshot holds. */
function resolveRel(agentPath: string, rel: string): string {
  if (rel === MEMORY_FILE_NAME) return resolveMemoryFile(agentPath);
  const prefix = `${MEMORY_NOTES_DIR_NAME}/`;
  const name = rel.startsWith(prefix) ? rel.slice(prefix.length, -'.md'.length) : '';
  if (!rel.endsWith('.md') || !/^[a-z0-9][a-z0-9_-]{0,79}$/.test(name)) {
    throw new Error('No such file.');
  }
  return path.join(resolveNotesDir(agentPath), `${name}.md`);
}

/**
 * Remove a snapshot whose change was refused, so it never pushes a real one out.
 *
 * @param historyDir - This agent's history folder.
 * @param id - The snapshot.
 */
export async function dropMemorySnapshot(historyDir: string, id: string): Promise<void> {
  if (SNAPSHOT_ID.test(id)) await rm(path.join(historyDir, id), { recursive: true, force: true });
}

/** A snapshot's folder name: its time, then a random tail. Anything else there is not one. */
const SNAPSHOT_ID = /^\d{4}-\d{2}-\d{2}T[\d-]+Z-[0-9a-f]{6}$/;

/** Keep the newest {@link SNAPSHOTS_KEPT}. */
async function prune(historyDir: string): Promise<void> {
  const ids = (await readdir(historyDir).catch(() => [] as string[]))
    .filter((id) => SNAPSHOT_ID.test(id))
    .sort();
  for (const id of ids.slice(0, Math.max(0, ids.length - SNAPSHOTS_KEPT))) {
    await rm(path.join(historyDir, id), { recursive: true, force: true });
  }
}

/** One snapshot's manifest. */
async function readManifest(historyDir: string, id: string): Promise<MemorySnapshotManifest> {
  return JSON.parse(
    await readFile(path.join(historyDir, id, MANIFEST), 'utf8')
  ) as MemorySnapshotManifest;
}

/** A file's text, or `null` when there is none. */
async function readOrNull(file: string): Promise<string | null> {
  try {
    return await readFileThroughSwap(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/** Write a history file, creating its folder. Private to the server's data folder. */
async function writeCopy(file: string, content: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, content, { encoding: 'utf8', mode: 0o600 });
}
