/**
 * The folders a held turn's shell may not write, as the shell check meets them (DOR-5023): every
 * dev-linked folder and every mini apps folder, whose code runs with no click. Runs in the guard's
 * own process, like the rest of the check, and only when the launch names held folders
 * (`ShellGuardRoots.heldFolders`).
 *
 * @module services/runtimes/claude-code/folder-settings/held-folder-test
 */
import path from 'node:path';
import type { HeldFolders } from './dev-link-deny.js';
import { realLocation } from '../tool-gate/held-turn-reads.js';

/** Which held-only folder a refused write reached, for the words the agent reads. */
export type HeldFolderKind = 'dev-link' | 'own-mini-apps' | 'other-mini-apps';

/** Whether this computer's disks usually ignore letter case (macOS and Windows). */
const CASE_BLIND = process.platform === 'darwin' || process.platform === 'win32';

/** Whether `child` is `parent` or below it. */
function within(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/**
 * The test for a held turn's held-only folders, or `undefined` when there are none (DOR-5023).
 * `reaches` says which kind a write to `target` lands in: inside one, or, for a whole-folder
 * removal or move, above one. `mayName` keeps a padded script's word that could name one.
 *
 * @param folders - This turn's held-only folders, when it is held.
 * @param spellings - A folder's spellings: as given and where it really is.
 */
export function heldFolderTest(
  folders: HeldFolders | undefined,
  spellings: (folder: string) => string[]
):
  | {
      reaches(target: string, whole: boolean): HeldFolderKind | undefined;
      /** {@link reaches} for any of `targets`, each as named and where it really is. */
      reachesAny(targets: readonly string[]): HeldFolderKind | undefined;
      mayName(word: string, cwd: string): boolean;
    }
  | undefined {
  if (!folders) return undefined;
  const kinds: Array<[HeldFolderKind, string[]]> = [
    ['own-mini-apps', folders.ownMiniApps.flatMap(spellings)],
    ['dev-link', folders.devLinks.flatMap(spellings)],
    ['other-mini-apps', folders.otherMiniApps.flatMap(spellings)],
  ];
  if (kinds.every(([, names]) => names.length === 0)) return undefined;
  // Case folded where the disk ignores case, one Unicode form, so more spellings match, never
  // fewer. Never a compatibility fold: that can turn a name into `/`, `.` or `..`.
  const fold = (name: string) =>
    CASE_BLIND ? name.normalize('NFC').toUpperCase().toLowerCase() : name;
  const inside = (parent: string, child: string) => within(fold(parent), fold(child));
  const reaches = (target: string, whole: boolean): HeldFolderKind | undefined =>
    kinds.find(([, names]) =>
      names.some((folder) => inside(folder, target) || (whole && inside(target, folder)))
    )?.[0];
  const lastNames = kinds.flatMap(([, names]) =>
    names.map((folder) => fold(path.basename(folder)).toLowerCase())
  );
  return {
    reaches,
    reachesAny: (targets) =>
      targets
        .flatMap((one) => [one, realLocation(one)])
        .map((one) => reaches(one, false))
        .find(Boolean),
    mayName: (word, cwd) => {
      const lower = fold(word).toLowerCase();
      if (lastNames.some((name) => lower.includes(name))) return true;
      try {
        const target = path.resolve(cwd, word);
        return (
          reaches(target, true) !== undefined || reaches(realLocation(target), true) !== undefined
        );
      } catch {
        return true;
      }
    },
  };
}
