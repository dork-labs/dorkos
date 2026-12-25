/**
 * Hold the computer entry's import allow list to a list that may only lose
 * entries (spec `computer-side-starts-alone` §7.4, I1; Security condition C11,
 * DOR-5158).
 *
 * --help
 * Purpose: refuse an allow list for the computer entry's import graph that
 *          names a space-side or front-door file its base's list does not.
 * Runs in: `pnpm ratchet` (pre-push; the required `typecheck` job).
 * To fix:  cut the import that pulled the new file in, or reach it through a
 *          port, and take the entry back out of the list. Never add one. A
 *          file the entry stops reaching comes off the list by hand, in the
 *          same change; `apps/server/src/__tests__/computer-entry-imports.test.ts`
 *          names it. `--update` changes nothing.
 * Usage:   pnpm check:computer-entry-imports [-- --base <ref> | --update | --root <dir>]
 * --help end
 *
 * WHY A RATCHET AND NOT THE GRAPH TEST. The graph test holds the list to what
 * the entry reaches, both ways, from the tree alone. Whether the list grew
 * needs the base commit, and only the ratchet step has the right one: the
 * merge's first parent on a pull request and `merge_group.base_sha` in the
 * queue, where `HEAD^1` is the previous queue entry. The test shards check out
 * one commit, so a base read there has nothing to read.
 *
 * WHAT FAILS (exit 1): with `--base <ref>`, an entry the list names that the
 * list at `<ref>` does not. A list new on this branch has nothing to shrink
 * from and passes. Exit 2 means it could not run: an unreadable list, or a
 * `--base` that is not a commit this checkout has. A shrink check with nothing
 * to compare against fails, never passes.
 *
 * @module scripts/computer-entry-imports/check-computer-entry-imports
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { exitOnHelp } from '../lib/gate-help.mjs';

/** Where the allow list lives, relative to the root. */
export const ALLOW_LIST_PATH = 'apps/server/src/__tests__/computer-entry-imports-baseline.json';

/** The list's sections, in the order a person reads them. */
const SIDES = ['space', 'frontDoor'] as const;

/** The allow list, by side. */
export type AllowList = Record<(typeof SIDES)[number], string[]>;

/** A run that cannot judge: exit 2. */
export class ComputerEntryImportsError extends Error {}

/**
 * Read an allow list's text.
 *
 * @param text - The file's text.
 * @param where - Its name, for an error.
 */
export function readAllowList(text: string, where: string): AllowList {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ComputerEntryImportsError(`${where} is not valid JSON`);
  }
  const list = parsed as Partial<Record<string, unknown>>;
  const whole = SIDES.every(
    (side) =>
      Array.isArray(list?.[side]) && (list[side] as unknown[]).every((f) => typeof f === 'string')
  );
  if (!whole)
    throw new ComputerEntryImportsError(
      `${where} must hold ${SIDES.join(' and ')} as lists of paths`
    );
  return Object.fromEntries(SIDES.map((side) => [side, list[side]])) as AllowList;
}

/**
 * The entries `list` adds to `base`, one line each.
 *
 * @param list - The committed list.
 * @param base - The list at the base commit.
 */
export function grownFrom(list: AllowList, base: AllowList): string[] {
  return SIDES.flatMap((side) => {
    const before = new Set(base[side]);
    return list[side].filter((f) => !before.has(f)).map((f) => `added to ${side}: ${f}`);
  });
}

/**
 * The list at `ref`, or `null` only when that commit has no list (it is new
 * on this branch).
 *
 * @param root - The repository root.
 * @param ref - The base commit.
 */
export function allowListAt(root: string, ref: string): AllowList | null {
  try {
    execFileSync('git', ['cat-file', '-e', `${ref}^{commit}`], { cwd: root, stdio: 'ignore' });
  } catch {
    throw new ComputerEntryImportsError(`--base ${ref} is not a commit this checkout has`);
  }
  try {
    execFileSync('git', ['cat-file', '-e', `${ref}:${ALLOW_LIST_PATH}`], {
      cwd: root,
      stdio: 'ignore',
    });
  } catch {
    return null;
  }
  const text = execFileSync('git', ['show', `${ref}:${ALLOW_LIST_PATH}`], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return readAllowList(text, `${ALLOW_LIST_PATH} at ${ref}`);
}

function main(argv: string[]): number {
  const value = (name: string) => {
    const i = argv.indexOf(name);
    return i === -1 ? undefined : argv[i + 1];
  };
  const root = resolve(value('--root') ?? process.cwd());
  let text: string;
  try {
    text = readFileSync(join(root, ALLOW_LIST_PATH), 'utf8');
  } catch {
    throw new ComputerEntryImportsError(`cannot read ${ALLOW_LIST_PATH}`);
  }
  const list = readAllowList(text, ALLOW_LIST_PATH);
  const counts = `${list.space.length} space, ${list.frontDoor.length} front-door`;

  if (argv.includes('--update')) {
    console.log(`computer-entry-imports: clean. ${counts}; the list is edited by hand.`);
    return 0;
  }
  const ref = value('--base');
  const base = ref ? allowListAt(root, ref) : null;
  const grown = base ? grownFrom(list, base) : [];
  if (grown.length === 0) {
    console.log(`computer-entry-imports: clean. ${counts}.`);
    return 0;
  }
  console.error(`computer-entry-imports: ${grown.length} problem(s), raised against ${ref}:`);
  for (const line of grown) console.error(`  ${line}`);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  exitOnHelp(import.meta.url);
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (err: unknown) {
    console.error(
      `computer-entry-imports: cannot run: ${err instanceof Error ? err.message : String(err)}`
    );
    process.exit(2);
  }
}
