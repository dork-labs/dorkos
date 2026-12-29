/** Runtime-neutral refusal checks for native file tools, before mode or grants. */
import path from 'node:path';
import { lstatSync, readlinkSync, readdirSync, statSync } from 'node:fs';
import { protectedPathsAt, type ProtectedPath } from './protected-paths.js';

/** Roots captured for one turn; discovery never widens file access. */
export interface ProtectedPathRoots {
  cwd: string;
  data: string;
  home: string;
  accounts: readonly string[];
  agentFolders: readonly string[];
  agentHomes: readonly string[];
  /**
   * A home opened to its own agent (`own-folder-open.ts`): the agent-home entries leave its
   * setup to it, all but its `.dork/agent.json` (DOR-5746). Every other entry still holds there.
   */
  openHome?: string;
  /**
   * Whether the call runs at Full, which leaves out the paths refused below Full only
   * (`ProtectedPath.belowFull`, DOR-4136). Absent counts as below Full.
   */
  full?: boolean;
}

/** Match a shared path glob: a star spans one name, never a separator. */
function expression(entry: ProtectedPath, nested: boolean): RegExp {
  const escaped = entry.path
    .split('*')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('[^/]*');
  return new RegExp(
    `^${nested ? '(?:[^/]+/)*' : ''}${escaped}${entry.kind === 'folder' ? '(?:/.*)?' : ''}$`,
    'i'
  );
}

/**
 * A name longer than this, in UTF-16 code units, can't exist on any file system DorkOS runs on.
 * APFS allows 255 UTF-16 code units, which can be 510 or more UTF-8 bytes (255 `é` is a real
 * name), and ext4 allows 255 UTF-8 bytes; a name's UTF-8 bytes are never fewer than its UTF-16
 * units, so past 255 units neither holds it. A shorter name too long for the disk at hand is
 * that disk's to say, and its error refuses.
 */
const MAX_NAME_UNITS = 255;

/**
 * Resolve links before parent segments, including destinations not created yet. A name longer
 * than {@link MAX_NAME_UNITS} can't exist, so the rest of the path is taken as written, with no
 * disk read. Every other error but a missing name throws, so the caller refuses.
 *
 * @param input - The path as given.
 * @param cwd - The folder a relative path starts in.
 * @param hops - How many links were followed so far.
 */
export function canonical(input: string, cwd: string, hops = 0): string {
  if (!input || input.includes('\0') || hops > 40)
    throw new Error('This file path cannot be checked. Choose another path.');
  const absolute = path.isAbsolute(input) ? input : `${cwd}${path.sep}${input}`;
  const root = path.parse(absolute).root;
  const segments = absolute.slice(root.length).split(path.sep);
  let current = root;
  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index];
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      current = path.dirname(current);
      continue;
    }
    // Assumes no mounted file system takes names past 255 units; a rare network mount that does
    // would hold a real name here, and its links would go unread.
    if (segment.length > MAX_NAME_UNITS) {
      return path.join(current, ...segments.slice(index));
    }
    const next = path.join(current, segment);
    try {
      if (lstatSync(next).isSymbolicLink()) {
        const link = readlinkSync(next);
        const destination = path.isAbsolute(link) ? link : `${current}${path.sep}${link}`;
        return canonical(
          `${destination}${path.sep}${segments.slice(index + 1).join(path.sep)}`,
          cwd,
          hops + 1
        );
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    current = next;
  }
  return current;
}

/** Given and resolved spellings both refuse, including aliases of protected roots. */
function spellings(file: string, cwd: string): string[] {
  return [...new Set([path.resolve(cwd, file), canonical(file, cwd)])];
}

/**
 * Compile root spellings once per check or tree scan, never across turns. `asWritten` tests each
 * path only as written, with no link in it followed: for a path the disk can't resolve.
 */
function checker(
  roots: ProtectedPathRoots,
  operation: ProtectedPath['deny'],
  asWritten = false,
  nativeDeny?: (target: string) => boolean
): (input: string) => boolean {
  const cache = new Map<string, string[]>();
  const expanded = (base: string): string[] => {
    let found = cache.get(base);
    if (!found) {
      found = spellings(base, roots.cwd);
      cache.set(base, found);
    }
    return found;
  };
  const entries = protectedPathsAt(roots.full === true);
  const rules = entries
    .filter((entry) => entry.deny === operation)
    .flatMap((entry) => {
      const bases =
        entry.root === 'data'
          ? [roots.data]
          : entry.root === 'home'
            ? [roots.home]
            : entry.root === 'account'
              ? roots.accounts
              : entry.root === 'agent-folder'
                ? roots.agentFolders
                : entry.root === 'agent-home'
                  ? roots.agentHomes
                  : [path.parse(roots.cwd).root];
      const regex = expression(entry, entry.root === 'anywhere' || entry.root === 'agent-folder');
      // The open home's own setup is its agent's to write, but never its agent file.
      const ownable = entry.root === 'agent-home' && entry.path !== '.dork/agent.json';
      // `future`: the base is the agents folder, and the home a target is in is its first name.
      const rules: { base: string; regex: RegExp; ownable: boolean; future?: boolean }[] =
        bases.flatMap((base) => expanded(base).map((base) => ({ base, regex, ownable })));
      if (entry.root === 'agent-home') {
        // New homes are protected before the registry notices them.
        const future = expression({ ...entry, path: `*/${entry.path}` }, false);
        rules.push(
          ...expanded(path.join(roots.data, 'agents')).map((base) => ({
            base,
            regex: future,
            ownable,
            future: true,
          }))
        );
      }
      return rules;
    });
  // Only a rule guarding the open home itself is skipped, by that home's own spelling: a home
  // nested inside it, or under it in the data folder, keeps every rule.
  const open = new Set(roots.openHome ? expanded(roots.openHome) : []);
  return (input) => {
    const targets = asWritten ? [path.resolve(roots.cwd, input)] : spellings(input, roots.cwd);
    if (nativeDeny && targets.some(nativeDeny)) return true;
    return rules.some((rule) =>
      targets.some((target) => {
        const relative = path.relative(rule.base, target);
        if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
          return false;
        const guarded = rule.future
          ? path.join(rule.base, relative.split(path.sep)[0]!)
          : rule.base;
        if (rule.ownable && open.has(guarded)) return false;
        return rule.regex.test(relative.split(path.sep).join('/'));
      })
    );
  };
}

/**
 * Whether a native file tool must refuse this target, before mode or grants.
 * Both the path given and its canonical target count as protected. Root
 * spellings are refreshed on every call so a changed link cannot reuse a check.
 */
export function isProtectedPath(
  input: string,
  operation: ProtectedPath['deny'],
  roots: ProtectedPathRoots
): boolean {
  return checker(roots, operation)(input);
}

/**
 * {@link isProtectedPath} for the many paths one shell command names, its rules compiled once
 * (DOR-4522). Use it for one check only, so a changed link is read again next time. Throws, like
 * it, on a path it can't check.
 *
 * @param roots - The turn's roots.
 * @param operation - Which entries refuse: `read` or `write`.
 */
export function protectedPathTest(
  roots: ProtectedPathRoots,
  operation: ProtectedPath['deny']
): (input: string) => boolean {
  return checker(roots, operation);
}

/**
 * {@link protectedPathTest}, with each path taken only as written: no link in it is followed, so
 * it never reads the disk for the path itself. For a path the disk can't resolve, such as one
 * through a file: a path that names a protected place still counts.
 *
 * @param roots - The turn's roots.
 * @param operation - Which entries refuse: `read` or `write`.
 */
export function protectedPathAsWritten(
  roots: ProtectedPathRoots,
  operation: ProtectedPath['deny']
): (input: string) => boolean {
  return checker(roots, operation, true);
}

/** The most entries a folder walk looks at before it counts as protected. */
const MAX_WALK_ENTRIES = 50_000;

/**
 * Walk the tree at `input`, bounded and cycle-aware, until `found` says yes. A tree too big to
 * finish, or one that can't be read, counts as yes. With `follow`, the walk goes into linked
 * folders, each entry where it really is, as a search does. Without it a link is an entry like
 * any other, as a removal or a move takes it, and an entry that isn't there holds nothing.
 */
function walkFinds(
  input: string,
  found: (entry: string) => boolean,
  follow?: (entry: string) => string,
  skip?: (entry: string) => boolean
): boolean {
  const pending = [input];
  const seen = new Set<string>();
  let entries = 0;
  try {
    while (pending.length > 0) {
      const supplied = pending.pop()!;
      if (found(supplied)) return true;
      const current = follow ? follow(supplied) : supplied;
      if (seen.has(current)) continue;
      seen.add(current);
      if (++entries > MAX_WALK_ENTRIES) return true;
      let folder: boolean;
      try {
        folder = (follow ? statSync(current) : lstatSync(current)).isDirectory();
      } catch (error) {
        if (follow || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        continue;
      }
      if (folder && !skip?.(current)) {
        for (const entry of readdirSync(current)) pending.push(path.join(current, entry));
      }
    }
    return false;
  } catch {
    return true;
  }
}

/**
 * Refuse a native folder search only when its tree contains a protected read,
 * or cannot be checked completely. No file contents are opened. A bounded,
 * cycle-aware walk prevents a symlink loop or a huge tree from blocking a turn.
 * A runtime can add its native read refusals on both spellings of every entry.
 */
export function searchTouchesProtectedPath(
  input: string,
  roots: ProtectedPathRoots,
  nativeDeny?: (target: string) => boolean
): boolean {
  let protectedRead: (input: string) => boolean;
  try {
    protectedRead = checker(roots, 'read', false, nativeDeny);
  } catch {
    return true;
  }
  return walkFinds(input, protectedRead, (entry) => canonical(entry, roots.cwd));
}

/**
 * Folders a whole-removal walk does not go into: DorkOS loads no plugin from
 * either, and they are the trees that would pass the walk's limit. Their own
 * name is still checked, as every entry's is.
 */
const NOT_WALKED = new Set(['node_modules', '.git']);

/**
 * Whether removing or moving the whole of `input` takes with it a protected write that can sit at
 * any depth, such as a project's `.dork/plugins` (DOR-5249): `input` is the folder such an entry
 * starts with (`.dork`), or the same bounded walk as a search finds one below it. A tree too big
 * to finish, or one that can't be read, counts as yes. Links below `input` are not followed: a
 * removal or a move takes the link, not what it names.
 *
 * The entries measured from a fixed folder are the caller's: where they sit is known without a
 * walk. An `agent-folder` entry counts wherever it sits, which only ever refuses more.
 *
 * @param input - The absolute path a command removes or moves as a whole.
 * @param full - Whether the command runs at Full.
 */
export function wholeTakesProtectedWrite(input: string, full: boolean): boolean {
  const entries = protectedPathsAt(full).filter(
    (entry) =>
      entry.deny === 'write' && (entry.root === 'anywhere' || entry.root === 'agent-folder')
  );
  const named = entries.map((entry) => expression(entry, true));
  const leading = entries.flatMap((entry) => {
    const parts = entry.path.split('/');
    return parts
      .slice(1)
      .map((_, i) =>
        expression({ ...entry, path: parts.slice(0, i + 1).join('/'), kind: 'file' }, true)
      );
  });
  const fromRoot = (entry: string): string =>
    path.relative(path.parse(entry).root, entry).split(path.sep).join('/');
  if (leading.some((test) => test.test(fromRoot(input)))) return true;
  return walkFinds(
    input,
    (entry) => named.some((test) => test.test(fromRoot(entry))),
    undefined,
    (folder) => NOT_WALKED.has(path.basename(folder))
  );
}
