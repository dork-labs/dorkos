/**
 * The version an approved update replaced, kept so a person can go back to it
 * in one click (DOR-4852 undo, Security's DOR-4856 point 7).
 *
 * What is kept is a version's STAGED tree, before npm ran: the exact bytes its
 * own card bound by content hash, never a copy of the live install folder
 * (npm's output, generated schedules and the person's own files live there).
 * Each installation has two slots:
 *
 * - `current`: the bytes of the version installed now, kept when an install
 *   or update a person approved lands;
 * - `previous`: the version an approved update replaced, which undo offers.
 *
 * An approved update moves `current` to `previous` and keeps its own bytes as
 * `current`; an undo moves `previous` back to `current` and keeps nothing to
 * undo the undo. A new slot is written through a temporary folder and a
 * rename; a move replaces its target and then renames, so a crash between the
 * two only loses what could be undone. A copy whose files no longer hash to
 * what was recorded is never offered or reinstalled.
 *
 * @module services/marketplace/previous/kept-version
 */
import { createHash, randomUUID } from 'node:crypto';
import { cp, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { packageContentHash } from '../lib/content-hash.js';
import type { ResolvedPackageSource } from '../package-resolver.js';

/** The folder kept versions live in, under the data directory. */
const KEPT_ROOT = path.join('marketplace', 'kept-versions');

/** The tree folder and the facts file inside one slot. */
const TREE = 'tree';
const FACTS = 'version.json';

/** Which kept version of an installation. */
export type KeptSlot = 'current' | 'previous';

/** What a kept version records about itself. */
const KeptVersionFactsSchema = z.object({
  /** The package, as installed. */
  name: z.string().min(1),
  /** The installation the version belongs to. */
  installPath: z.string().min(1),
  /** The version it declared. */
  version: z.string().min(1),
  /** `sha256:<hex>` of the kept tree: what its card bound and what undo rebinds. */
  contentHash: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  /** The commit it was installed from, when it came from git. */
  commitSha: z.string().optional(),
  /**
   * Where it was installed from, exactly as that install resolved it, so an
   * undo reinstalls it under the same source without looking the package up
   * again: a package pulled from its marketplace, or one from a direct
   * source, can still be undone, and a same-named package elsewhere can't
   * stand in for it.
   */
  resolved: z.object({ kind: z.string(), packageName: z.string().min(1) }).passthrough(),
  /** The fetch source it was recorded under, when it had one. */
  sourceKey: z.unknown().optional(),
  /** When it was kept, ISO time. */
  keptAt: z.string(),
});

/** What a kept version records about itself. */
export type KeptVersionFacts = z.infer<typeof KeptVersionFactsSchema>;

/** A kept version on disk: its facts and the folder holding its files. */
export interface KeptVersion {
  facts: KeptVersionFacts;
  treePath: string;
}

/** The folder holding one installation's kept versions. */
function installDir(dorkHome: string, installPath: string): string {
  const key = createHash('sha256').update(path.resolve(installPath)).digest('hex');
  return path.join(dorkHome, KEPT_ROOT, key);
}

/** The folder of one slot. */
const slotDir = (dorkHome: string, installPath: string, slot: KeptSlot) =>
  path.join(installDir(dorkHome, installPath), slot);

/** Whether anything exists at `target`. */
const exists = (target: string) =>
  stat(target).then(
    () => true,
    () => false
  );

/**
 * Whether `packagePath` is an installation's kept previous version, which an
 * undo installs from. npm then installs exactly what its shipped lockfile pins
 * (`npm ci`), so the undo puts back the earlier library versions where it can.
 *
 * @param packagePath - The staged package a flow installs from.
 */
export function isKeptVersionTree(packagePath: string): boolean {
  const parts = path.resolve(packagePath).split(path.sep);
  const n = parts.length;
  return (
    n >= 5 &&
    parts[n - 1] === TREE &&
    parts[n - 2] === 'previous' &&
    parts[n - 4] === 'kept-versions' &&
    parts[n - 5] === 'marketplace'
  );
}

/**
 * Keep `tree` as an installation's `current` version, replacing what was kept
 * there. Refuses, keeping nothing new, when the tree does not hash to
 * `facts.contentHash`: only bytes a card bound are ever kept.
 *
 * @param dorkHome - The data directory.
 * @param tree - The version's staged tree.
 * @param facts - What to record about it.
 * @returns Whether it was kept.
 */
export async function keepCurrentVersion(
  dorkHome: string,
  tree: string,
  facts: Omit<KeptVersionFacts, 'keptAt' | 'resolved'> & { resolved: ResolvedPackageSource }
): Promise<boolean> {
  const final = slotDir(dorkHome, facts.installPath, 'current');
  const temp = `${final}.tmp-${randomUUID()}`;
  try {
    await mkdir(temp, { recursive: true });
    // `.git` is left out, as the content hash leaves it out: a local source
    // may be someone's own repository or worktree.
    await cp(tree, path.join(temp, TREE), {
      recursive: true,
      verbatimSymlinks: true,
      filter: (source) =>
        !path.relative(tree, source).toLowerCase().split(path.sep).includes('.git'),
    });
    if ((await packageContentHash(path.join(temp, TREE))) !== facts.contentHash) return false;
    const recorded = { ...facts, keptAt: new Date().toISOString() };
    await writeFile(path.join(temp, FACTS), `${JSON.stringify(recorded, null, 2)}\n`);
    await rm(final, { recursive: true, force: true });
    await rename(temp, final);
    return true;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

/**
 * Move one slot onto the other, replacing what was there: `current` to
 * `previous` when an approved update lands, `previous` to `current` when an
 * undo lands. A missing source clears the target, so a slot never names a
 * version that is not the one before it.
 *
 * @param dorkHome - The data directory.
 * @param installPath - The installation.
 * @param from - The slot that moves.
 * @param to - The slot it replaces.
 */
export async function moveKeptVersion(
  dorkHome: string,
  installPath: string,
  from: KeptSlot,
  to: KeptSlot
): Promise<void> {
  const source = slotDir(dorkHome, installPath, from);
  const target = slotDir(dorkHome, installPath, to);
  await rm(target, { recursive: true, force: true });
  if (await exists(source)) await rename(source, target);
}

/**
 * One kept version of an installation, or `null` when there is none or its
 * facts can't be read.
 *
 * @param dorkHome - The data directory.
 * @param installPath - The installation.
 * @param slot - Which kept version.
 */
export async function readKeptVersion(
  dorkHome: string,
  installPath: string,
  slot: KeptSlot
): Promise<KeptVersion | null> {
  const dir = slotDir(dorkHome, installPath, slot);
  try {
    const parsed = KeptVersionFactsSchema.safeParse(
      JSON.parse(await readFile(path.join(dir, FACTS), 'utf-8'))
    );
    if (!parsed.success) return null;
    if (path.resolve(parsed.data.installPath) !== path.resolve(installPath)) return null;
    return { facts: parsed.data, treePath: path.join(dir, TREE) };
  } catch {
    return null;
  }
}

/**
 * Whether a kept version's files still hash to what was recorded. A version
 * that doesn't is never offered or reinstalled.
 *
 * @param kept - The kept version.
 */
export async function keptVersionIsWhole(kept: KeptVersion): Promise<boolean> {
  try {
    return (await packageContentHash(kept.treePath)) === kept.facts.contentHash;
  } catch {
    return false;
  }
}

/**
 * Forget one kept version of an installation.
 *
 * @param dorkHome - The data directory.
 * @param installPath - The installation.
 * @param slot - Which kept version.
 */
export async function dropKeptSlot(
  dorkHome: string,
  installPath: string,
  slot: KeptSlot
): Promise<void> {
  await rm(slotDir(dorkHome, installPath, slot), { recursive: true, force: true });
}

/**
 * Forget every version kept for an installation, after it was uninstalled.
 *
 * @param dorkHome - The data directory.
 * @param installPath - The installation.
 */
export async function dropKeptVersions(dorkHome: string, installPath: string): Promise<void> {
  await rm(installDir(dorkHome, installPath), { recursive: true, force: true });
}
