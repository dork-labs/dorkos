/**
 * Claude Code writes `.claude/scheduled_tasks.lock` itself, so the own-folder watch leaves that one
 * path out while it is a regular file. Everything else about the watch is in
 * `own-folder-watch.test.ts`.
 *
 * @vitest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { linksOutsideHome, resetOwnFolderWatch } from '../../../shared/policy/own-folder.js';
import {
  CLAUDE_SETUP,
  noteChangesSinceLastRun,
  noteOwnFolderChanges,
  setOwnFolderWriter,
} from '../own-folder-watch.js';

const LOCK = path.join('.claude', 'scheduled_tasks.lock');
const TASKS = path.join('.claude', 'scheduled_tasks.json');
const LOCK_LISTED = `folder setup changed: ${LOCK}`;

let home: string;
/** DorkOS's data folder, where the looks are saved. */
let dorkHome: string;
/** What each line after the first look's says. */
let did: string[];

const look = (when: 'launch' | 'turn-end') =>
  noteOwnFolderChanges({ home, sessionId: 'chat-1' }, when);
const write = (rel: string, body: string) => fs.writeFileSync(path.join(home, rel), body);
const lockPath = () => path.join(home, LOCK);

/** Restart DorkOS and let it compare with the saved looks. */
async function restart(): Promise<void> {
  resetOwnFolderWatch();
  await noteChangesSinceLastRun();
}

/** Put the lock in the saved look, as a look from before it was left out has it. */
function saveLockAs(digest: string): void {
  const folder = path.join(dorkHome, 'own-folder-looks');
  const file = path.join(folder, fs.readdirSync(folder)[0]!);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  saved.files.push([LOCK, digest]);
  fs.writeFileSync(file, JSON.stringify(saved));
}

beforeEach(async () => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'own-folder-lock-')));
  dorkHome = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'own-folder-data-')));
  vi.stubEnv('DORK_HOME', dorkHome);
  fs.mkdirSync(path.join(home, '.claude'));
  write('.claude/settings.json', '{}');
  resetOwnFolderWatch();
  setOwnFolderWriter(async (line) => did.push(line.did) > 0);
  did = [];
  await look('launch');
  did = [];
});

afterEach(() => {
  setOwnFolderWriter(undefined);
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(dorkHome, { recursive: true, force: true });
});

it('is not listed as it comes, changes and goes, but a real change beside it is', async () => {
  write(LOCK, 'one');
  await look('turn-end');
  write(LOCK, 'two');
  await restart();
  expect(did).toEqual([]);
  fs.rmSync(lockPath());
  write(TASKS, '{}');
  await look('turn-end');
  expect(did).toEqual([`changed its own folder setup: ${TASKS}`]);
});

it.each(['a'.repeat(64), 'big:5000000:1.5'])(
  'gives no line for an older saved look that holds it as a file (%s)',
  async (digest) => {
    saveLockAs(digest);
    write(LOCK, 'now');
    await restart();
    expect(did).toEqual([]);
  }
);

it.each([
  ['a link', () => fs.symlinkSync('settings.json', lockPath())],
  ['an empty folder', () => fs.mkdirSync(lockPath())],
])('is listed when %s takes its place, and when the file is back', async (_what, put) => {
  saveLockAs('a'.repeat(64));
  put();
  await restart();
  expect(did).toEqual([LOCK_LISTED]);
  fs.rmSync(lockPath(), { recursive: true });
  write(LOCK, 'file');
  await restart();
  expect(did).toEqual([LOCK_LISTED, LOCK_LISTED]);
});

it('is still found by the check for links that lead outside the home', async () => {
  const target = path.join(dorkHome, 'outside.txt');
  fs.writeFileSync(target, 'x');
  fs.symlinkSync(target, lockPath());
  expect(await linksOutsideHome(home, CLAUDE_SETUP)).toEqual([
    { link: lockPath(), target, folder: false },
  ]);
});
