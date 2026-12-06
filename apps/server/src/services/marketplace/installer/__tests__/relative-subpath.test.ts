/**
 * A remote marketplace's relative package folder becomes a git-subdir path,
 * and that path must stay inside the marketplace repo (DOR-2642).
 */
import { describe, expect, it } from 'vitest';
import { PathEscapeError } from '../../lib/package-paths.js';
import { resolveRelativeSubpath } from '../staging.js';

describe('resolveRelativeSubpath', () => {
  it.each([
    ['./plugins/code-reviewer', undefined, 'plugins/code-reviewer'],
    ['code-reviewer', './plugins', 'plugins/code-reviewer'],
    ['code-reviewer', undefined, 'code-reviewer'],
  ])('turns %s (root %s) into %s', (source, root, expected) => {
    expect(resolveRelativeSubpath(source, root)).toBe(expected);
  });

  it.each([
    ['./../outside', undefined],
    ['./plugins/../../outside', undefined],
    ['../outside', './plugins'],
    ['code-reviewer', './../outside'],
    ['/etc', undefined],
    ['plugins\\..\\..\\outside', undefined],
  ])('refuses %s (root %s), which leaves the marketplace repo', (source, root) => {
    expect(() => resolveRelativeSubpath(source, root)).toThrow(PathEscapeError);
  });
});
