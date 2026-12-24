/**
 * Keep Codex's Linux mask list out of folders the profile already hides whole.
 *
 * On Linux, Codex expands every deny glob to the files it matches and asks
 * bwrap to mask each one (codex-rs `linux-sandbox/src/bwrap.rs`,
 * `expand_unreadable_globs`). A literal `deny` folder becomes an empty
 * read-only tmpfs, so a mask inside it is one bwrap can never create, and
 * Codex 0.163 refused to start (DOR-3949). By 0.180 Codex skips a mask that an
 * already-masked folder covers, so a match inside such a folder no longer
 * refuses a start. This module still drops the profile's own keys inside a
 * folder hidden whole: nothing there can be read anyway, and Codex need not
 * walk or mask it.
 *
 * Until the 0.180 bump this module also wrote `!`-led keys that told 0.163's
 * `rg` scan to skip the hidden folder. Codex 0.168 (#59711) replaced `rg` with
 * an in-process walker that anchors each glob to its scan root and reads a
 * leading `!` literally, so those keys excluded nothing and are gone, along
 * with the copy check that guarded them.
 *
 * One residual, closed rather than open: a link added inside the folder after
 * the profile is rendered is not re-checked until the next render (inside the
 * sandbox the folder is an empty `--perms 000` tmpfs, so the agent cannot
 * reach its files to link them).
 *
 * @module services/runtimes/codex/policy/hidden-folder-scans
 */
import fs from 'node:fs';

type Access = 'read' | 'deny';

/** Characters that make a profile key a glob rather than a literal path. */
const GLOB = /[*?[\]{}]/;
/** A hidden folder this large is not walked; it keeps every mask instead. */
const WALK_CAP = 4096;

/**
 * The folder Codex's scanner searches for one glob key: everything before the
 * first glob character, up to its last slash. This mirrors codex-rs
 * `split_glob_pattern`, which splits on `*`, `?`, `[` and `]` only.
 *
 * @param pattern - A profile key in Codex's slash spelling.
 */
export function codexScanRoot(pattern: string): string | undefined {
  const index = pattern.search(/[*?[\]]/);
  if (index < 0) return undefined;
  const prefix = pattern.slice(0, index);
  const end = prefix.endsWith('/') ? prefix.length - 1 : prefix.lastIndexOf('/');
  return end > 0 ? pattern.slice(0, end) : undefined;
}

/**
 * Whether bwrap hides this folder's whole contents and nothing inside can lead
 * elsewhere: a real directory, spelled by its real path, holding no links.
 * Anything unproven keeps every mask, so a failure stays a refused start.
 */
function hiddenWhole(dir: string): boolean {
  try {
    if (!fs.lstatSync(dir).isDirectory() || fs.realpathSync.native(dir) !== dir) return false;
    const pending = [dir];
    let seen = 0;
    while (pending.length > 0) {
      const current = pending.pop()!;
      for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        // A link inside would move its target out of the hidden folder; Codex
        // masks a matched link's target too, so its keys must stay.
        if (++seen > WALK_CAP || entry.isSymbolicLink()) return false;
        if (entry.isDirectory()) pending.push(`${current}/${entry.name}`);
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Drop the keys inside a folder the profile hides whole. Every other key stays
 * as it is.
 *
 * For each literal `deny` folder D that is hidden whole, literal keys inside D
 * are removed, and so are globs that only scan inside D. D's own key stays, so
 * nothing in it becomes readable. A folder that holds one of `opened` keeps
 * every mask: Codex opens that folder back up inside the tmpfs, so its
 * contents are not hidden. Linux only: macOS and Windows build no masks from
 * a scan.
 *
 * @param entries - The rendered, collapsed protected entries.
 * @param opened - Folders Codex binds back in: the cwd, writable and agent folders.
 * @param platform - The platform the profile is rendered for.
 */
export function keepScansOutOfHiddenFolders(
  entries: Readonly<Record<string, Access>>,
  opened: readonly string[],
  platform: NodeJS.Platform = process.platform
): Record<string, Access> {
  if (platform !== 'linux') return { ...entries };
  const keys = Object.keys(entries);
  const within = (file: string, dir: string) => file === dir || file.startsWith(`${dir}/`);
  const hidden = keys.filter(
    (key) =>
      entries[key] === 'deny' &&
      !GLOB.test(key) &&
      !opened.some((folder) => within(folder, key)) &&
      hiddenWhole(key)
  );
  const skipped = hidden.filter((dir) => !hidden.some((other) => dir.startsWith(`${other}/`)));
  if (skipped.length === 0) return { ...entries };
  // A literal goes when it sits inside D; a glob when the folder it scans is D
  // or inside it.
  const inside = (key: string) => {
    const glob = GLOB.test(key);
    const file = glob ? codexScanRoot(key) : key;
    return (
      file !== undefined &&
      skipped.some((dir) => (glob ? within(file, dir) : file.startsWith(`${dir}/`)))
    );
  };
  const result: Record<string, Access> = {};
  for (const key of keys) if (!inside(key)) result[key] = entries[key]!;
  return result;
}
