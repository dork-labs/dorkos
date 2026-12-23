/**
 * Census: the places that still read a turn's mode from the old bounds
 * (`chosenModeWithinOwnBounds`) instead of the turn's rules object.
 *
 * Until spec `computer-side-starts-alone` step C23, a send with no valid rules
 * object falls back to the old bounds, which are never looser. This pins every
 * use outside the reader (`turn-chosen-mode.ts`) and the function's own file
 * (`full-autonomy.ts`), so the list only falls. C23 is done when it is empty.
 *
 * A use is `fallback` when the function is handed to `chosenModeOfTurn` as its
 * fallback, and `direct` when it is called outright. Comments are blanked
 * first, so a comment can neither add a use nor hide one.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(__dirname, '../../../../..');

/** The files the function may appear in without counting. */
const EXEMPT = new Set([
  'services/core/turn-power/full-autonomy.ts',
  'services/runtimes/shared/policy/turn-chosen-mode.ts',
]);

/** Every use left, by file relative to `apps/server/src`, with why it stays for now. */
const BASELINE: Record<string, { uses: string[]; why: string }> = {
  'services/runtimes/claude-code/tool-turn/live-tool-turn.ts': {
    uses: ['direct', 'fallback'],
    why: 'Claude Code tool turns: the background bound read directly, then the fallback',
  },
  'services/runtimes/claude-code/turn-permission.ts': {
    uses: ['direct', 'fallback'],
    why: 'Claude Code permission mode: the fallback, then the background bound read directly',
  },
  'services/runtimes/codex/tool-turn/prepared-turn-settings.ts': {
    uses: ['fallback'],
    why: 'Codex turn settings fall back to the old bounds',
  },
  'services/runtimes/doe/execute-turn.ts': {
    uses: ['fallback'],
    why: 'Doe turns fall back to the old bounds',
  },
  'services/runtimes/opencode/tool-turn/context.ts': {
    uses: ['fallback'],
    why: 'OpenCode tool turns fall back to the old bounds',
  },
};

/** Every non-test source file under `dir`, relative to `SRC`. */
function sourceFiles(dir: string): string[] {
  return fs.readdirSync(path.join(SRC, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) {
      return ['__tests__', 'node_modules', 'dist'].includes(entry.name) ? [] : sourceFiles(rel);
    }
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [rel] : [];
  });
}

/** A source with its comments removed. */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

/** Each use of the old-bounds reader in a source, sorted. */
function usesIn(raw: string): string[] {
  const source = withoutComments(raw);
  const uses: string[] = [];
  for (const match of source.matchAll(/\bchosenModeWithinOwnBounds\b(\s*\()?/g)) {
    if (match[1]) uses.push('direct');
    else if (/\bfallback\s*:\s*$/.test(source.slice(0, match.index))) uses.push('fallback');
  }
  return uses.sort();
}

describe('the old-bounds fallback census', () => {
  const found = Object.fromEntries(
    sourceFiles('.')
      .map((file) => file.replace(/^\.\//, ''))
      .filter((file) => !EXEMPT.has(file))
      .map((file) => [file, usesIn(fs.readFileSync(path.join(SRC, file), 'utf8'))] as const)
      .filter(([, uses]) => uses.length > 0)
  );

  it('lets no new file read the old bounds', () => {
    const added = Object.keys(found).filter((file) => !(file in BASELINE));
    expect(added, 'read the turn rules object (chosenModeOfTurn) instead').toEqual([]);
  });

  it('only ever falls: a use gone means lower the baseline', () => {
    for (const [file, { uses }] of Object.entries(BASELINE)) {
      expect(
        found[file] ?? [],
        `${file} changed its uses; if one went away, lower BASELINE in this test`
      ).toEqual(uses);
    }
  });

  it.each([
    ['a fallback', 'chosenModeOfTurn(id, { fallback: chosenModeWithinOwnBounds })', ['fallback']],
    ['a direct call', 'const m = chosenModeWithinOwnBounds(a, b, c);', ['direct']],
    ['an import alone', "import { chosenModeWithinOwnBounds } from './x.js';", []],
    ['a comment', '// chosenModeWithinOwnBounds(a)\n/* fallback: chosenModeWithinOwnBounds */', []],
  ])('reads %s', (_name, source, uses) => {
    expect(usesIn(source)).toEqual(uses);
  });
});
