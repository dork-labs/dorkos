/**
 * Own-folder decisions and bounded setup snapshots. The runtime supplies
 * its watched names, mode and turn facts. It renders its own write rules
 * and records changes in Activity.
 *
 * The last look at each home is also a file in DorkOS's data folder, on the
 * computer that runs the turns, so the next run compares with it. It holds
 * paths and hashes, never what a file says, and agents' file tools can't write
 * it (`PERSON_ONLY_DATA_PATHS`).
 *
 * @module services/runtimes/shared/policy/own-folder
 */
import { createHash } from 'node:crypto';
import {
  lstat,
  opendir,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  stat as statFile,
} from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomic } from '@dorkos/shared/atomic-write';
import { z } from 'zod';
import { resolveDorkHome } from '../../../../lib/dork-home.js';
import { logger } from '../../../../lib/logger.js';

/** Observe a registered Home through one turn. An expired owner has no mode. */
export type SetupObserver = (
  sessionId: string,
  home: string,
  mode: () => string | undefined
) => Promise<(() => Promise<void>) | undefined>;

/** Runtime facts for one launch, read from the same sources as the tool gate. */
interface OwnFolderDecision<Stop extends string = string> {
  home: string | undefined;
  turnMode: string;
  fullMode: string;
  /** True if a ceiling or a mark prevents opening the setup. */
  held: (home: string) => boolean;
  readDefaults: (home: string) => Promise<{ filesAndCommands?: Stop | undefined }>;
  /**
   * The mode this runtime gives the agent's level: its own stop, or with none
   * the one it inherits (the runtime's, then the global default a preset sets).
   */
  agentMode: (stop: Stop | undefined) => string | undefined;
  /**
   * True only when the agent really has no level of its own: screened, and its
   * file read cleanly. An unscreened arrival or a failed read answers false.
   */
  inherits: (home: string) => Promise<boolean>;
}

/**
 * Open when the agent's level is Full, its own or inherited from a preset or
 * the global default (DOR-5746), and the turn can act at that level. An
 * inherited level counts only when {@link OwnFolderDecision.inherits} confirms
 * it, so an unscreened arrival or an unreadable file never opens on one.
 */
export async function resolveOwnFolderOpen<Stop extends string>(
  turn: OwnFolderDecision<Stop>
): Promise<boolean> {
  const { home } = turn;
  if (!home || turn.turnMode !== turn.fullMode || turn.held(home)) return false;
  try {
    const { filesAndCommands } = await turn.readDefaults(home);
    if (filesAndCommands === undefined && !(await turn.inherits(home))) return false;
    return turn.agentMode(filesAndCommands) === turn.fullMode;
  } catch (err) {
    logger.warn("[OwnFolder] Could not read the agent's level; its folder stays closed", {
      home,
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/** Files past this size are hashed by size and change time. */
const MAX_HASHED_BYTES = 4 * 1024 * 1024;
/** The most entries one look hashes. */
const MAX_FILES = 5_000;
/** How many home and selection pairs are remembered, in memory and on disk, oldest dropped first. */
const MEMORY = 1_000;
/** Where the saved looks live, relative to DorkOS's data folder. */
const LOOKS_FOLDER = 'own-folder-looks';

/** What one look saw: each watched path, relative to the home, and its digest. */
type OwnFolderSnapshot = Map<string, string>;

/** Whose look it was, so a change found after a restart says whose folder it is. */
export interface LookOwner {
  /** The agent home as the agent is registered, which a link may spell differently. */
  home: string;
  /** What to call the agent. */
  agentName?: string | undefined;
  /** The chat the look was taken for. */
  sessionId: string;
}

/** One remembered look. */
interface LastLook {
  look: number;
  snapshot: OwnFolderSnapshot;
  owner: LookOwner;
  /** Whether the file on disk holds this look; if not, the next look writes it. */
  onDisk: boolean;
  /** Set when an earlier run of DorkOS took it, so nobody was watching since. */
  fromEarlierRun?: true;
  /** Set when a launch already found a change since, so the turn's end can't call it the turn's. */
  changedBeforeTurn?: true;
}

/** When a look is taken: at a launch, at a turn's end, or at DorkOS's own start. */
export type LookTime = 'launch' | 'turn-end' | 'startup';

/** What a look has to say, handed to the caller to save. */
export interface LookFinding {
  /**
   * - `first-look`: there was no usable look to compare with.
   * - `while-off`: changed since an earlier run's look.
   * - `before-turn`: changed by the time of a launch, since a look from this run. A person may have
   *   done it between turns, or another chat's turn still under way.
   * - `in-turn`: changed by a turn's end, since a look from this run.
   */
  kind: 'first-look' | 'while-off' | 'before-turn' | 'in-turn';
  /** The changed paths, sorted; none for a first look. */
  changed: string[];
  /** The chat the compared look was taken for; none for a first look. */
  lastLookSessionId?: string;
}

/** The last look at each home and selection, by real path and watched names. */
const lastSeen = new Map<string, LastLook>();
/** The keys whose file on disk holds a look from this run, which {@link lastSeen} may have dropped. */
const savedThisRun = new Set<string>();

/** Hash a file's content, or its size and change time past {@link MAX_HASHED_BYTES}. */
async function contentDigest(
  file: string,
  stat: { size: number; mtimeMs: number }
): Promise<string> {
  if (stat.size > MAX_HASHED_BYTES) return `big:${stat.size}:${stat.mtimeMs}`;
  return createHash('sha256')
    .update(await readFile(file))
    .digest('hex');
}

/**
 * Hash one entry: a file by content; a link by where it points AND the file
 * behind it, so a write through the link is seen (Security M1); anything else
 * by kind.
 */
async function digestOf(file: string): Promise<string | undefined> {
  const stat = await lstat(file);
  if (stat.isSymbolicLink()) {
    const target = await readlink(file);
    try {
      const behind = await statFile(file);
      if (behind.isDirectory()) return `link:${target}:dir`;
      if (!behind.isFile()) return `link:${target}`;
      return `link:${target}:${await contentDigest(file, behind)}`;
    } catch {
      return `link:${target}:missing`;
    }
  }
  if (!stat.isFile()) return undefined;
  return contentDigest(file, stat);
}

/** Whether a digest is one {@link contentDigest} gives, so the entry was a regular file. */
const isFileDigest = (digest: string): boolean => /^(?:[0-9a-f]{64}$|big:)/.test(digest);

/**
 * Walk one watched part, adding each file under it to `into`. `runtimeFile` is left out while it is
 * a regular file. A link there is hashed like any other, and anything else is noted by itself, since
 * an empty folder has no file under it to show it is there.
 */
async function walk(
  home: string,
  rel: string,
  into: OwnFolderSnapshot,
  runtimeFile?: string
): Promise<void> {
  if (into.size >= MAX_FILES) return;
  const full = path.join(home, rel);
  let stat;
  try {
    stat = await lstat(full);
  } catch {
    return; // Not there: nothing to hash.
  }
  if (rel === runtimeFile) {
    if (stat.isFile()) return;
    if (!stat.isSymbolicLink()) into.set(rel, 'not-a-file');
  }
  if (!stat.isDirectory()) {
    try {
      const digest = await digestOf(full);
      if (digest !== undefined) into.set(rel, digest);
    } catch {
      into.set(rel, 'unreadable');
    }
    return;
  }
  let names: string[];
  try {
    names = (await readdir(full)).sort();
  } catch {
    into.set(rel, 'unreadable');
    return;
  }
  for (const name of names) await walk(home, path.join(rel, name), into, runtimeFile);
}

/**
 * Hash a home's open folder setup.
 *
 * @internal Exported for snapshot tests.
 * @param home - The agent home.
 * @param parts - Fixed setup names relative to this home, supplied by the runtime.
 * @param runtimeFile - The one path the runtime writes itself, left out while it is a regular file.
 */
export async function snapshotOwnFolder(
  home: string,
  parts: readonly string[],
  runtimeFile?: string
): Promise<OwnFolderSnapshot> {
  const snapshot: OwnFolderSnapshot = new Map();
  for (const part of parts) await walk(home, part, snapshot, runtimeFile);
  return snapshot;
}

/**
 * Observe only regular-file metadata in a canonical Home. Never hash file
 * contents or walk links. A touch may register as a change. Reject an
 * incomplete look rather than reporting files beyond the limit as removed.
 */
export async function snapshotSetupMetadata(
  home: string,
  setup: { directories: readonly string[]; files: readonly string[] }
): Promise<OwnFolderSnapshot> {
  const snapshot: OwnFolderSnapshot = new Map();
  const files = setup.files.map((part) => path.join(home, part));
  const pending = [...files, ...setup.directories.map((part) => path.join(home, part))];
  for (const file of pending) {
    const rel = path.relative(home, file);
    if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) continue;
    try {
      const parent = path.dirname(file);
      if (!(await lstat(parent)).isDirectory() || (await realpath(parent)) !== parent) continue;
      const info = await lstat(file, { bigint: true });
      if (info.isDirectory() && !files.includes(file)) {
        for await (const entry of await opendir(file)) {
          if (pending.length >= MAX_FILES) throw new Error('Too many setup entries');
          pending.push(path.join(file, entry.name));
        }
      } else if (info.isFile()) {
        snapshot.set(rel, [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':'));
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }
  return snapshot;
}

/** A link in a home's open setup that points outside the home. */
interface OutsideLink {
  /** The link's own path. */
  link: string;
  /** Where it leads: its real path, or the resolved target when nothing is there. */
  target: string;
  /** Whether it leads to a folder. */
  folder: boolean;
}

/**
 * Every link in the selected parts of an agent home that leads
 * outside the home, by real path (Security M1 on #3319). A person's shared
 * safety rule linked into an agent's `.claude/rules/` is one: opening the
 * folder must not open the file behind it. Links that stay inside the home
 * (`.claude/skills/<x>` into `.agents/`) are not listed.
 *
 * @param home - The agent home.
 * @param parts - Fixed setup names relative to this home, supplied by the runtime.
 */
export async function linksOutsideHome(
  home: string,
  parts: readonly string[]
): Promise<OutsideLink[]> {
  const realHome = await realpath(home).catch(() => path.resolve(home));
  const inside = (p: string) => p === realHome || p.startsWith(`${realHome}${path.sep}`);
  const found: OutsideLink[] = [];
  let seen = 0;
  const visit = async (full: string): Promise<void> => {
    if ((seen += 1) > MAX_FILES) return;
    let entry;
    try {
      entry = await lstat(full);
    } catch {
      return;
    }
    if (entry.isSymbolicLink()) {
      const real = await realpath(full).catch(async () =>
        path.resolve(path.dirname(full), await readlink(full))
      );
      if (inside(real)) return;
      const folder = await statFile(full)
        .then((behind) => behind.isDirectory())
        .catch(() => false);
      found.push({ link: full, target: real, folder });
      return;
    }
    if (!entry.isDirectory()) return;
    const names = await readdir(full).catch(() => [] as string[]);
    for (const name of names) await visit(path.join(full, name));
  };
  for (const part of parts) await visit(path.join(path.resolve(home), part));
  return found;
}

/**
 * The paths that differ between two looks: added, removed or changed, sorted.
 *
 * @internal Exported for snapshot tests.
 * @param before - The earlier look.
 * @param after - The later look.
 */
export function changedPaths(before: OwnFolderSnapshot, after: OwnFolderSnapshot): string[] {
  const changed = new Set<string>();
  for (const [file, digest] of after) if (before.get(file) !== digest) changed.add(file);
  for (const file of before.keys()) if (!after.has(file)) changed.add(file);
  return [...changed].sort();
}

/** One saved look. The files are pairs, so no path can be taken for an object's own key. */
const SavedLookSchema = z.object({
  /** The home's real path, which the look is filed under. */
  realHome: z.string().min(1),
  /** The home as the agent is registered. */
  home: z.string().min(1),
  parts: z.array(z.string()),
  agentName: z.string().optional(),
  sessionId: z.string(),
  files: z.array(z.tuple([z.string(), z.string()])),
});
type SavedLook = z.infer<typeof SavedLookSchema>;

const looksFolder = (): string => path.join(resolveDorkHome(), LOOKS_FOLDER);
const keyOf = (home: string, parts: readonly string[]): string => JSON.stringify([home, parts]);
const lookFile = (key: string): string =>
  path.join(looksFolder(), `${createHash('sha256').update(key).digest('hex')}.json`);

/** Read one saved look. Missing or unreadable is logged and answers `undefined`; never throws. */
async function readSavedLook(file: string): Promise<SavedLook | undefined> {
  try {
    const saved = SavedLookSchema.parse(JSON.parse(await readFile(file, 'utf8')));
    if (lookFile(keyOf(saved.realHome, saved.parts)) !== file)
      throw new Error('Not the look it names');
    return saved;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      logger.info('[OwnFolder] No saved look yet; this one is the first', { file });
    } else {
      logger.warn('[OwnFolder] Could not read a saved look; the next look replaces it', {
        file,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return undefined;
  }
}

/** Save one look and answer whether it was saved. Never throws. */
async function writeSavedLook(key: string, saved: SavedLook): Promise<boolean> {
  try {
    await writeFileAtomic(lookFile(key), JSON.stringify(saved), { mode: 0o600 });
    return true;
  } catch (err) {
    logger.warn('[OwnFolder] Could not save a look; the next look tries again', {
      home: saved.home,
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/**
 * The homes with a saved look at these names that are still there, for the check at startup.
 * A home that is not there (a drive not mounted yet) is left out and keeps its look. Past
 * {@link MEMORY} files, the ones unchanged longest are removed.
 *
 * @param parts - Fixed setup names relative to each home, supplied by the runtime.
 */
export async function savedLooks(parts: readonly string[]): Promise<LookOwner[]> {
  const folder = looksFolder();
  const names = await readdir(folder).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return [];
    throw err;
  });
  const files: { file: string; at: number }[] = [];
  for (const name of names.filter((entry) => entry.endsWith('.json'))) {
    const file = path.join(folder, name);
    const info = await statFile(file).catch(() => undefined);
    if (info) files.push({ file, at: info.mtimeMs });
  }
  files.sort((a, b) => b.at - a.at);
  for (const { file } of files.splice(MEMORY)) await rm(file, { force: true });
  const found: LookOwner[] = [];
  for (const { file } of files) {
    const saved = await readSavedLook(file);
    if (!saved || keyOf(saved.home, saved.parts) !== keyOf(saved.home, parts)) continue;
    const info = await statFile(saved.home).catch(() => undefined);
    if (!info?.isDirectory()) continue;
    found.push({ home: saved.home, agentName: saved.agentName, sessionId: saved.sessionId });
  }
  return found;
}

/**
 * The look to compare with: this run's, or the one an earlier run saved. A saved look from before
 * `runtimeFile` was left out may hold it; it is dropped here only where its digest says it was a
 * regular file, so a saved link, folder or unreadable entry still counts.
 */
async function lastLookAt(key: string, runtimeFile?: string): Promise<LastLook | undefined> {
  const remembered = lastSeen.get(key);
  if (remembered) return remembered;
  const saved = await readSavedLook(lookFile(key));
  if (!saved) return undefined;
  const { home, agentName, sessionId, files } = saved;
  return {
    look: 0,
    snapshot: new Map(
      files.filter(([file, digest]) => file !== runtimeFile || !isFileDigest(digest))
    ),
    owner: { home, agentName, sessionId },
    onDisk: true,
    ...(savedThisRun.has(key) ? {} : { fromEarlierRun: true }),
  };
}

/** How many looks have started, so a look knows whether a later one was already remembered. */
let looks = 0;
/** The save under way at each home and selection, so saves for one home take turns. */
const saving = new Map<string, Promise<void>>();

/** What this look found against the one before, or nothing to say. */
function findingOf(
  before: LastLook | undefined,
  now: OwnFolderSnapshot,
  when: LookTime
): LookFinding | undefined {
  if (!before) return { kind: 'first-look', changed: [] };
  const changed = changedPaths(before.snapshot, now);
  if (changed.length === 0) return undefined;
  const lastLookSessionId = before.owner.sessionId;
  if (before.fromEarlierRun) return { kind: 'while-off', changed, lastLookSessionId };
  const inTurn = when === 'turn-end' && !before.changedBeforeTurn;
  return { kind: inTurn ? 'in-turn' : 'before-turn', changed, lastLookSessionId };
}

/**
 * Compare the setup with the last look at these same names, and hand a change, or a first look, to
 * `record`. The new look is remembered only once `record` says that was saved, so one that was not
 * is found again at the next look. Saves for one home take turns, so two chats never record the same
 * change twice; reading the files does not, so a read that hangs holds up only its own look.
 * The look is saved to disk after `record`, so a crash between the two repeats a change and never
 * loses one.
 * Switching runtimes must not count files outside the new selection as removed.
 *
 * @param owner - The agent home, and the agent and chat the look is taken for.
 * @param parts - Fixed setup names relative to this home, supplied by the runtime.
 * @param when - When the look is taken. At startup it does nothing where this run already looked:
 *   its `owner` is the earlier run's, and a change is for the chat that looked since to find.
 * @param record - Saves what the look found and answers whether it was saved.
 * @param runtimeFile - The one path, relative to the home, that the runtime writes itself. It is
 *   left out of both looks while it is a regular file; a link or a folder there still counts.
 */
export async function observeOwnFolder(
  owner: LookOwner,
  parts: readonly string[],
  when: LookTime,
  record: (found: LookFinding) => Promise<boolean>,
  runtimeFile?: string
): Promise<void> {
  const look = (looks += 1);
  const { home } = owner;
  const resolved = await realpath(home).catch(() => path.resolve(home));
  const key = keyOf(resolved, parts);
  const now = await snapshotOwnFolder(resolved, parts, runtimeFile);
  const save = (saving.get(key) ?? Promise.resolve()).then(async () => {
    const before = await lastLookAt(key, runtimeFile);
    // A look that started later was remembered first: this one is out of date.
    if (before && before.look > look) return;
    // Asked here, in the save's turn, so a launch that looked meanwhile is seen.
    if (when === 'startup' && before && !before.fromEarlierRun) return;
    const found = findingOf(before, now, when);
    // Kept on the old look, which stays the one to compare with if the line isn't saved.
    if (before && found?.kind === 'before-turn') before.changedBeforeTurn = true;
    if (found && !(await record(found))) return;
    const same =
      before?.onDisk === true &&
      !found &&
      before.owner.home === owner.home &&
      before.owner.sessionId === owner.sessionId &&
      before.owner.agentName === owner.agentName;
    const onDisk =
      same ||
      (await writeSavedLook(key, {
        realHome: resolved,
        parts: [...parts],
        ...owner,
        files: [...now],
      }));
    if (onDisk) savedThisRun.add(key);
    lastSeen.delete(key);
    lastSeen.set(key, { look, snapshot: now, owner, onDisk });
    if (lastSeen.size > MEMORY) lastSeen.delete(lastSeen.keys().next().value!);
  });
  // The next save waits for this one, and runs whether or not this one failed.
  const settled = save.catch(() => {});
  saving.set(key, settled);
  try {
    await save;
  } finally {
    if (saving.get(key) === settled) saving.delete(key);
  }
}

/**
 * Forget every home's last look held in memory, as a restart does; the saved ones stay. For tests.
 *
 * @internal
 */
export function resetOwnFolderWatch(): void {
  lastSeen.clear();
  savedThisRun.clear();
}
