/**
 * A declared folder move for the services import boundary (`scripts/import-boundary/moves.mjs`,
 * DOR-4924): the moved files count under their new domain on both sides, so a pure move passes the
 * raised test and a move that adds one real import fails it.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  raisedAgainst,
  valueSpecifiers,
  type Edges,
} from '../import-boundary/check-import-boundary.js';
import {
  countBoth,
  judgeMoves,
  movedEdgeOf,
  relabel,
  type Move,
} from '../import-boundary/moves.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const S = 'apps/server/src/services';
const MOVE: Move = { from: 'session/notes', to: 'notes', ticket: 'DOR-0000' };

/** A base tree: canvas reaches into session/notes, which reaches canvas and the rest of session. */
const BASE = [
  { path: `${S}/canvas/page.ts`, text: "import { a } from '../session/notes/a.js';" },
  {
    path: `${S}/session/notes/a.ts`,
    text: "import { q } from '../queue.js';\nimport { t } from '../../canvas/tx.js';",
  },
  { path: `${S}/session/runner.ts`, text: "import { a } from './notes/a.js';" },
];

/** The same tree after the move: the same statements, at the new path. */
const MOVED = [
  { path: `${S}/canvas/page.ts`, text: "import { a } from '../notes/a.js';" },
  {
    path: `${S}/notes/a.ts`,
    text: "import { q } from '../session/queue.js';\nimport { t } from '../canvas/tx.js';",
  },
  { path: `${S}/session/runner.ts`, text: "import { a } from '../notes/a.js';" },
];

/** A tree's pairs as written, the way the checker counts them. */
const pairsOf = (files: typeof BASE): Edges => countBoth(ROOT, files, [], valueSpecifiers).plain;

describe('a declared move', () => {
  it('counts a file under the old folder in the new domain, at both ends of an import', () => {
    const file = join(ROOT, S, 'session/notes/a.ts');
    expect(movedEdgeOf(file, '../queue.js', [MOVE])).toBe('notes -> session');
    expect(movedEdgeOf(join(ROOT, S, 'canvas/page.ts'), '../session/notes/a.js', [MOVE])).toBe(
      'canvas -> notes'
    );
    expect(movedEdgeOf(file, '../queue.js', [])).toBeNull();
  });

  it('moves one file when the entry names it with its extension', () => {
    const fileMove: Move = { from: 'session/runner.ts', to: 'notes', ticket: 'DOR-0000' };
    const runner = join(ROOT, S, 'session/runner.ts');
    expect(movedEdgeOf(runner, '../canvas/tx.js', [fileMove])).toBe('notes -> canvas');
    expect(movedEdgeOf(runner, './queue.js', [fileMove])).toBe('notes -> session');
  });

  it('passes a pure move: the relabelled base holds every pair the moved tree makes', () => {
    const before = pairsOf(BASE);
    expect(before).toEqual({ 'canvas -> session': 1, 'session -> canvas': 1 });
    const { plain, moved } = countBoth(ROOT, BASE, [MOVE], valueSpecifiers);
    const base = relabel(before, plain, moved);
    const after = pairsOf(MOVED);
    expect(after).toEqual({
      'canvas -> notes': 1,
      'notes -> canvas': 1,
      'notes -> session': 1,
      'session -> notes': 1,
    });
    expect(raisedAgainst(after, base)).toEqual([]);
    // Without the move, the same tree reads as four pairs added by hand.
    expect(raisedAgainst(after, before)).toHaveLength(4);
  });

  it('fails a move that adds one real import', () => {
    const { plain, moved } = countBoth(ROOT, BASE, [MOVE], valueSpecifiers);
    const base = relabel(pairsOf(BASE), plain, moved);
    const grown = [
      ...MOVED,
      { path: `${S}/canvas/other.ts`, text: "import { b } from '../notes/a.js';" },
    ];
    expect(raisedAgainst(pairsOf(grown), base)).toEqual([
      { kind: 'raised', pair: 'canvas -> notes', count: 2, baseline: 1 },
    ]);
  });

  it('keeps a base count the tree did not measure, shifting only what the move relabels', () => {
    expect(
      relabel(
        { 'canvas -> session': 3, 'rooms -> tasks': 2 },
        { 'canvas -> session': 1 },
        {
          'canvas -> notes': 1,
        }
      )
    ).toEqual({ 'canvas -> session': 2, 'rooms -> tasks': 2, 'canvas -> notes': 1 });
  });
});

describe('a move entry is honoured once', () => {
  const basePaths = ['session/notes/a.ts', 'canvas/page.ts'];
  const before = new Set(['session', 'canvas']);
  const landed = new Set(['session', 'canvas', 'notes']);

  it('is applied, with no problem, in the pull request that makes the move', () => {
    expect(judgeMoves([MOVE], [], basePaths, before, ['notes/a.ts'])).toEqual({
      live: [MOVE],
      problems: [],
      warnings: [],
    });
  });

  it('names what is wrong with a live entry', () => {
    const { problems } = judgeMoves([{ ...MOVE, ticket: ' ' }], [], ['canvas/page.ts'], before, [
      'session/notes/left.ts',
    ]);
    expect(problems.map((p) => p.detail)).toEqual([
      'names no ticket',
      'the base has no services/session/notes/ to move',
      'services/session/notes/ still holds files here: a move leaves nothing behind',
    ]);
  });

  it('warns and passes on a stale entry already on the base, so it blocks no later pull request', () => {
    const verdict = judgeMoves([MOVE], [MOVE], ['notes/a.ts'], landed, ['notes/a.ts']);
    expect(verdict.live).toEqual([]);
    expect(verdict.problems).toEqual([]);
    expect(verdict.warnings).toHaveLength(1);
    expect(verdict.warnings[0]!.detail).toMatch(
      /stale.*delete it \(owner: architecture \(t1m\)\)/u
    );
  });

  it('fails a stale entry this pull request adds or edits', () => {
    const added = judgeMoves([MOVE], [], ['notes/a.ts'], landed, ['notes/a.ts']);
    const edited = judgeMoves([MOVE], [{ ...MOVE, ticket: 'DOR-1' }], ['notes/a.ts'], landed, []);
    for (const verdict of [added, edited]) {
      expect(verdict.live).toEqual([]);
      expect(verdict.warnings).toEqual([]);
      expect(verdict.problems.map((p) => p.detail)).toEqual([
        'added or edited here, but the base already has domain notes: a move is declared only in the pull request that makes it',
      ]);
    }
  });
});
