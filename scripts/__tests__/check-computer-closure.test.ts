/**
 * The computer side's import-closure ratchet (`scripts/computer-closure/check-computer-closure.ts`,
 * spec `computer-side-starts-alone` §7.4, C23): what the computer side's roots reach may only
 * shrink, and the baseline may only go down.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe as group, expect, it } from 'vitest';
import {
  BASELINE_PATH,
  describe,
  judge,
  lowered,
  measure,
  readBaseline,
  valueSpecifiers,
  type Counts,
} from '../computer-closure/check-computer-closure.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Time allowed for the case that walks the real closure. */
const SCAN_TIMEOUT_MS = 30_000;

const HELD: Counts = { files: 700, space: 300, coreAuth: 2, routes: 0 };

group('valueSpecifiers', () => {
  it('follows value imports and literal import(), and skips type-only ones and packages', () => {
    const text = [
      "import { a } from './a.js';",
      "import type { B } from './b.js';",
      "import { type C } from './c.js';",
      "import { type D, e } from './de.js';",
      "import './side-effect.js';",
      "export { f } from './f.js';",
      "export type { G } from './g.js';",
      "export * from './h.js';",
      "import { z } from 'zod';",
      "const later = () => import('./lazy.js');",
    ].join('\n');
    expect(valueSpecifiers('x.ts', text)).toEqual([
      './a.js',
      './de.js',
      './side-effect.js',
      './f.js',
      './h.js',
      './lazy.js',
    ]);
  });
});

group('judge', () => {
  it('passes a drop and notes --update', () => {
    const { failures, notes } = judge({ ...HELD, files: 690, space: 299 }, HELD, null);
    expect(failures).toEqual([]);
    expect(notes.map((f) => f.column)).toEqual(['files', 'space']);
    expect(describe(notes[0]!)).toContain('pnpm check:computer-closure -- --update');
    expect(lowered({ ...HELD, files: 690, routes: 1 }, HELD)).toEqual({ ...HELD, files: 690 });
  });

  it('fails a rise', () => {
    const { failures } = judge({ ...HELD, coreAuth: 3 }, HELD, null);
    expect(failures).toEqual([{ kind: 'grew', column: 'coreAuth', count: 3, baseline: 2 }]);
  });

  it('refuses a baseline raised against its base', () => {
    const raised = { ...HELD, space: 310 };
    const { failures } = judge(raised, raised, HELD);
    expect(failures).toEqual([{ kind: 'raised', column: 'space', count: 310, baseline: 300 }]);
    expect(describe(failures[0]!)).toContain('only goes down');
  });
});

group('the committed baseline', () => {
  it(
    'holds the closure: no number above its baseline',
    () => {
      const held = readBaseline(readFileSync(join(ROOT, BASELINE_PATH), 'utf8'), BASELINE_PATH);
      expect(judge(measure(ROOT), held, null).failures).toEqual([]);
    },
    SCAN_TIMEOUT_MS
  );
});
