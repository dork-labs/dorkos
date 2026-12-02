/**
 * Pins for the vocab gate's code-prose scope (`vocab-gate/code-prose.ts`,
 * DOR-5598): wave 8's "Wi-Fi" in comments and test titles. One row is a hit
 * that must fire; each other row is a form the scope allows and must stay
 * silent on. The terms come from the shipped `banned-terms.json`, so the test
 * also fails if wave 8 loses a spelling.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isAllowlisted, loadBannedTerms } from '../check-vocab-gate.ts';
import { CODE_PROSE_WAVES, runCodeProseScan, scanCodeProse } from '../vocab-gate/code-prose.ts';

const FILE = 'apps/server/src/lib/reach.ts';
const terms = loadBannedTerms().filter((t) => CODE_PROSE_WAVES.has(t.wave));

/** The terms the scope reports for `source`, scanned as {@link FILE}. */
function hits(source: string, file = FILE): string[] {
  return scanCodeProse(file, source, terms).map((v) => v.term);
}

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('code-prose scope', () => {
  it.each([
    [
      'a line comment',
      '// A device on the same Wi-Fi can open it.\nexport const a = 1;\n',
      ['wi-fi'],
    ],
    ['a TSDoc block', '/**\n * Refuse a wifi request.\n */\nexport function f() {}\n', ['wifi']],
    ['a test title', "it('refuses a WiFi device', () => {});\n", ['wifi']],
    ['a title through .each', "describe.each([1])('on Wi-Fi %s', () => {});\n", ['wi-fi']],
  ])('reports the word in %s', (_label, source, expected) => {
    expect(hits(source, 'apps/server/src/lib/__tests__/reach.test.ts')).toEqual(expected);
  });

  it.each([
    ['a backticked identifier', '// `allowFromWifi` decides network access.\n'],
    ['a camelCase name', '// Reads allowFromWifi and fromWifi from config.\n'],
    ['a constant name', '// See WIFI_REFUSED_ROUTES for the list.\n'],
    ['a file name', '// Signed in wifi-reach.baseline.json, built by lib/wifi-level.ts.\n'],
    ['a backticked wire value in a title', "it('sends surface `wifi`', () => {});\n"],
    ['a string that is not a test title', "export const surface = 'wifi';\n"],
  ])('allows %s', (_label, source) => {
    expect(hits(source)).toEqual([]);
  });

  it('reports the line and column of a hit inside a block comment', () => {
    const [v] = scanCodeProse(FILE, 'export const a = 1;\n/*\n * on the Wi-Fi\n */\n', terms);
    expect(v).toMatchObject({ line: 3, column: 11, wave: 'wave-8' });
  });

  it('scans tests under apps and packages, and honours the allowlist', () => {
    const root = mkdtempSync(join(tmpdir(), 'vocab-code-prose-'));
    tempDirs.push(root);
    mkdirSync(join(root, 'packages/shared/src/__tests__'), { recursive: true });
    mkdirSync(join(root, 'apps/client/src'), { recursive: true });
    writeFileSync(
      join(root, 'packages/shared/src/__tests__/a.test.ts'),
      "it('on Wi-Fi', () => {});\n"
    );
    writeFileSync(join(root, 'apps/client/src/b.ts'), "// The phone's Wi-Fi settings.\n");
    const allowlist = [
      { path: 'apps/client/src/b.ts', contains: 'phone', reason: 'a real Wi-Fi menu' },
    ];
    const found = runCodeProseScan(root, ['apps/client/src', 'packages/shared/src'], terms, (v) =>
      isAllowlisted(v.file, v.term, allowlist, v.snippet)
    );
    expect(found.map((v) => v.file)).toEqual(['packages/shared/src/__tests__/a.test.ts']);
  });
});
