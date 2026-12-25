/**
 * Census: the old-bounds reader (`chosenModeWithinOwnBounds`) is gone, and no
 * file brings it back (spec `computer-side-starts-alone` step C23, Security's
 * condition Q1). Every turn is refused without its rules object, so a runtime
 * reads its mode from that object (`chosenModeOfTurn`) and refuses the call
 * when none matches. The background bound a warm process carries is the pure
 * kernel `chosenModeWithinCarriedBound` in `@dorkos/shared/turn-rules` (C1).
 *
 * A use is `fallback` when the name is handed over as a fallback, and `direct`
 * when it is called outright. Comments are blanked first, so a comment can
 * neither add a use nor hide one.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { lexWithoutComments } from '../../../../../../../../scripts/lib/code-only.mjs';

const SRC = path.resolve(__dirname, '../../../../..');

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

/** Each use of the old-bounds reader in a source, sorted. */
function usesIn(raw: string): string[] {
  const source = lexWithoutComments(raw).code;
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
      .map((file) => [file, usesIn(fs.readFileSync(path.join(SRC, file), 'utf8'))] as const)
      .filter(([, uses]) => uses.length > 0)
  );

  it('no source file reads the old bounds, the function itself included', () => {
    expect(found, 'read the turn rules object (chosenModeOfTurn) instead').toEqual({});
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
