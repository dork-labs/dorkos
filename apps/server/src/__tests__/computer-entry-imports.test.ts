/**
 * The computer entry's import graph (spec `computer-side-starts-alone` §7.4,
 * I1, W3; Security condition C11).
 *
 * - `core/auth` and `routes/` are forbidden in code here. They can never be
 *   allow-listed: the baseline is refused if it names one.
 * - Space-side and front-door files are on a shrink-only allow list, the
 *   committed baseline beside this file. A file the entry newly reaches fails;
 *   a listed file it no longer reaches fails until it is removed from the
 *   list; and the list may not name a file the base branch's list does not.
 *   Its space section must be empty when C23b lands (I1).
 * - A load the walk cannot follow fails: `computer-entry-graph.ts` says which.
 *
 * W3 proves each rule can fail, with a fixture entry that breaks it.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sideOf } from '../../eslint-rules/computer-wall.js';
import { REPO_ROOT, scanLoads, walkEntryGraph, type EntryGraph } from './computer-entry-graph.js';

const ENTRY = 'apps/server/src/computer-entry.ts';
const BASELINE = 'apps/server/src/__tests__/computer-entry-imports-baseline.json';
const FIXTURES = 'apps/server/src/__tests__/fixtures/computer-entry-graph';

/** Forbidden in code, never on the list (C11). */
const FORBIDDEN: readonly { prefix: string; why: string }[] = [
  { prefix: 'apps/server/src/services/core/auth/', why: 'sign-in code' },
  { prefix: 'apps/server/src/routes/', why: 'an HTTP route' },
];

/** The allow list, by side. */
interface AllowList {
  space: string[];
  frontDoor: string[];
}

const SIDES = ['space', 'frontDoor'] as const;

function readAllowList(text: string): AllowList {
  const parsed = JSON.parse(text) as Partial<AllowList>;
  return { space: parsed.space ?? [], frontDoor: parsed.frontDoor ?? [] };
}

/**
 * Every rule the graph breaks, as one line each.
 *
 * @param graph - The walk.
 * @param list - The allow list it is held to.
 */
function judge(graph: EntryGraph, list: AllowList): string[] {
  const found: string[] = [];
  for (const file of graph.files)
    for (const { prefix, why } of FORBIDDEN)
      if (file.startsWith(prefix)) found.push(`forbidden: ${file} (${why})`);
  for (const load of graph.computedLoads) found.push(`computed load: ${load}`);
  for (const side of SIDES) {
    const reached = new Set(graph.files.filter((f) => sideOf(join(REPO_ROOT, f)) === side));
    const listed = new Set(list[side]);
    for (const file of reached)
      if (!listed.has(file)) found.push(`new ${side} file: ${file}; reach it through a port`);
    for (const file of listed)
      if (!reached.has(file)) found.push(`no longer reached: ${file}; remove it from the list`);
  }
  return found.sort();
}

/**
 * The commit the list must only shrink from: the merge's first parent. CI
 * checks out a pull request's merge commit, or a merge-queue commit, with
 * `fetch-depth: 2`, so `HEAD^1` is the base there; locally it is the commit
 * before this one.
 */
const BASE_REF = 'HEAD^1';

/** Run git in the repository and answer its output, or `null` when it exits non-zero. */
function git(args: string[]): string | null {
  try {
    return execFileSync('git', args, {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
}

/**
 * The allow list at `ref`, or `null` only when git says the list does not
 * exist there (it is new on this branch). A ref git cannot find throws: a
 * shrink check with nothing to compare against must fail, never pass.
 *
 * @param ref - The commit to read the list at.
 */
function allowListAt(ref: string): AllowList | null {
  if (git(['cat-file', '-e', `${ref}^{commit}`]) === null)
    throw new Error(
      `The import-graph allow list has no base to shrink from: ${ref} is not a commit here.`
    );
  if (git(['cat-file', '-e', `${ref}:${BASELINE}`]) === null) return null;
  const text = git(['show', `${ref}:${BASELINE}`]);
  if (text === null) throw new Error(`Could not read ${BASELINE} at ${ref}.`);
  return readAllowList(text);
}

/**
 * The entries `list` adds to `base`, as one line each.
 *
 * @param list - The committed list.
 * @param base - The list at the base commit.
 */
function grownFrom(list: AllowList, base: AllowList): string[] {
  return SIDES.flatMap((side) => {
    const before = new Set(base[side]);
    return list[side].filter((f) => !before.has(f)).map((f) => `added to ${side}: ${f}`);
  });
}

const committed = readAllowList(readFileSync(join(REPO_ROOT, BASELINE), 'utf8'));

describe('the computer entry imports (C11)', () => {
  it('reaches no forbidden file, no load it cannot follow, and only listed space and front-door files', async () => {
    const graph = await walkEntryGraph([ENTRY]);
    // The walk is real: it reaches the computer step and the turn port.
    expect(graph.files).toContain('apps/server/src/startup/compose/computer.ts');
    expect(graph.files).toContain(
      'apps/server/src/services/session/turn-port/computer-turn-port.ts'
    );
    expect(judge(graph, committed)).toEqual([]);
  }, 120_000);

  it('never lists a forbidden file', () => {
    const listed = [...committed.space, ...committed.frontDoor];
    expect(listed.filter((f) => FORBIDDEN.some(({ prefix }) => f.startsWith(prefix)))).toEqual([]);
  });

  it('only shrinks against the base commit', () => {
    const base = allowListAt(BASE_REF);
    if (base) expect(grownFrom(committed, base)).toEqual([]);
  });

  it('fails when the base commit is missing, rather than passing', () => {
    expect(() => allowListAt('refs/heads/no-such-base-for-the-allow-list')).toThrow(
      /not a commit here/u
    );
  });

  it('names an entry the committed list adds to its base', () => {
    const base = { space: committed.space.slice(1), frontDoor: committed.frontDoor };
    expect(grownFrom(committed, base)).toEqual([`added to space: ${committed.space[0]}`]);
  });
});

describe('W3: the import-graph test fails a fixture entry that breaks a rule', () => {
  it.each([
    ['with-space-import.ts', 'new space file: apps/server/src/services/search/query.ts'],
    ['with-auth-import.ts', 'forbidden: apps/server/src/services/core/auth/gate-policy.ts'],
    ['with-computed-load.ts', 'computed load: ' + `${FIXTURES}/with-computed-load.ts`],
  ])(
    '%s',
    async (fixture, expected) => {
      const graph = await walkEntryGraph([`${FIXTURES}/${fixture}`]);
      const found = judge(graph, committed);
      expect(found.some((line) => line.startsWith(expected))).toBe(true);
    },
    120_000
  );
});

describe('the load scan', () => {
  /** Scan one source text, written to a throwaway file. */
  function scan(source: string): string[] {
    const file = join(mkdtempSync(join(tmpdir(), 'entry-scan-')), 'probe.ts');
    writeFileSync(file, source);
    return scanLoads(file).computed;
  }

  it.each([
    ['process.dlopen(module, where);'],
    ['module.require(name);'],
    ['eval(code);'],
    ['new Function(code)();'],
    ["spawn('node', [script]);"],
    ['spawn(process.argv[0], [script]);'],
    ['execFile(process.execPath, [script]);'],
    [
      "import { createRequire } from 'node:module';\nconst r = createRequire(import.meta.url);\nconst load = r;",
    ],
    [
      "import { createRequire } from 'node:module';\nconst r = createRequire(import.meta.url);\nr.call(null, name);",
    ],
    [
      "import { createRequire as made } from 'node:module';\nconst r = made(import.meta.url);\nr(name);",
    ],
  ])('fails %s', (source) => {
    expect(scan(source)).toHaveLength(1);
  });

  it.each([
    [
      "import { createRequire } from 'node:module';\nconst r = createRequire(import.meta.url);\nr.resolve('x');",
    ],
    ["spawn('git', ['status']);"],
    ["// eval(code) in a comment\nconst s = 'new Function(x)';"],
  ])('lets %s through', (source) => {
    expect(scan(source)).toEqual([]);
  });
});
