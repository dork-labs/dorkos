/**
 * The computer entry's import graph (spec `computer-side-starts-alone` §7.4,
 * I1, W3; Security condition C11).
 *
 * - `core/auth` and `routes/` are forbidden in code here. They can never be
 *   allow-listed: the baseline is refused if it names one.
 * - Space-side and front-door files are on a shrink-only allow list, the
 *   committed baseline beside this file. A file the entry newly reaches fails;
 *   a listed file it no longer reaches fails until it is removed from the
 *   list. That it never names a file its base's list does not is the
 *   `computer-entry-imports` ratchet's job (`pnpm ratchet --base`), which has
 *   the base commit; these tests run in a one-commit checkout.
 *   Its space section is empty and stays empty (I1): the entry reaches no
 *   space-side file, and a second test holds the list itself to that.
 * - A load the walk cannot follow fails: `computer-entry-graph.ts` says which.
 *
 * W3 proves each rule can fail, with a fixture entry that breaks it.
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sideOf } from '../../eslint-rules/computer-wall.js';
import { REPO_ROOT, scanLoads, walkEntryGraph, type EntryGraph } from './computer-entry-graph.js';

const ENTRY = 'apps/server/src/computer-entry.ts';
const BASELINE = 'apps/server/src/__tests__/computer-entry-imports-baseline.json';
const WALL_BASELINE = 'apps/server/eslint-rules/computer-wall.baseline.json';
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

  it('lists no space-side file, and the wall allows no space-side import or table', () => {
    // Purpose: fails if either baseline takes a space-side entry back, which the walk above
    // would then accept (C23b's close, DOR-5158).
    const wall = JSON.parse(readFileSync(join(REPO_ROOT, WALL_BASELINE), 'utf8')) as {
      files: Record<string, { space: number; tables: number }>;
    };
    const allowed = Object.entries(wall.files).filter(([, n]) => n.space > 0 || n.tables > 0);
    expect(committed.space).toEqual([]);
    expect(allowed).toEqual([]);
  });

  it('never lists a forbidden file', () => {
    const listed = [...committed.space, ...committed.frontDoor];
    expect(listed.filter((f) => FORBIDDEN.some(({ prefix }) => f.startsWith(prefix)))).toEqual([]);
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
