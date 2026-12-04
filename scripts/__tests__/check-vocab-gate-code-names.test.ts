/**
 * Pins for the vocab gate's code-names scope (`vocab-gate/code-names.ts`,
 * DOR-5598): no identifier, wire value, stored key or file name in code says
 * "wifi", apart from the short kept list. The last rows read the real tree: it
 * is clean, and every kept name is still in use, so the list cannot go stale.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { codeProseRoots } from '../vocab-gate/code-prose.ts';
import { KEPT_NAMES, runCodeNamesScan, scanCodeNames } from '../vocab-gate/code-names.ts';

const FILE = 'apps/server/src/lib/reach.ts';
const REPO = join(import.meta.dirname, '../..');

/** The lines the scope reports for `source`, scanned as `file`. */
function hits(source: string, file = FILE): number[] {
  return scanCodeNames(file, source).map((v) => v.line);
}

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('code-names scope', () => {
  it.each([
    ['an identifier', 'export const allowFromWifi = true;\n'],
    ['a wire value', "export const route = 'wifi';\n"],
    ['a stored key', "export const at = integer('wifi_seen_at');\n"],
    ['a path in a template', 'export const p = (s: string) => `/api/wifi-sign-in/${s}`;\n'],
    ['a regular expression', 'export const r = /from-wifi/;\n'],
    ['a longer icon-like name', 'export const WifiSettings = 1;\n'],
    ['JSX text', 'export const A = () => <span>wifi</span>;\n'],
  ])('reports %s', (_label, source) => {
    expect(hits(source, 'apps/client/src/a.tsx')).toEqual([1]);
  });

  it('reports a file name', () => {
    expect(hits('export {};\n', 'apps/server/src/lib/wifi-level.ts')).toEqual([1]);
  });

  it.each([
    ['a comment', '// A wifi device.\nexport const a = 1;\n'],
    ['a TSDoc link', '/** Reads {@link allowFromWifi}. */\nexport const a = 1;\n'],
    ['a test title', "it('shows the WifiOff icon', () => {});\n"],
    ['prose with the hyphen', "export const s = 'on the Wi-Fi';\n"],
    ['the stored column', "db.exec('UPDATE session SET wifi_agent_turns_at = 1');\n"],
    ['the kept card reason', "export const k = 'wifi-open';\n"],
    ['the radio icons', "import { Wifi, WifiOff } from 'lucide-react';\n"],
  ])('allows %s', (_label, source) => {
    expect(hits(source)).toEqual([]);
  });

  it('allows a pin of the value before only in its own file', () => {
    const pin = KEPT_NAMES.find((kept) => kept.path?.endsWith('session-route-lan.test.ts'))!;
    const source = "export const UNKNOWN = ['wifi', 'WiFi'];\n";
    expect(hits(source, pin.path)).toEqual([]);
    expect(hits(source)).toEqual([1, 1]);
  });

  it('reports the line, column and wave of a hit, and scans tests under apps and packages', () => {
    const root = mkdtempSync(join(tmpdir(), 'vocab-code-names-'));
    tempDirs.push(root);
    mkdirSync(join(root, 'packages/shared/src/__tests__'), { recursive: true });
    mkdirSync(join(root, 'apps/client/src/dist'), { recursive: true });
    writeFileSync(
      join(root, 'packages/shared/src/__tests__/a.test.ts'),
      "it('x', () => {\n  expect(f({ wifi: true })).toBe(1);\n});\n"
    );
    writeFileSync(join(root, 'apps/client/src/dist/b.js'), 'export const wifi = 1;\n');
    const found = runCodeNamesScan(root, ['apps/client/src', 'packages/shared/src']);
    expect(found).toEqual([
      expect.objectContaining({
        file: 'packages/shared/src/__tests__/a.test.ts',
        line: 2,
        column: 14,
        wave: 'code-names',
      }),
    ]);
  });
});

describe('the tree today', () => {
  it('has no name that says the word outside the kept list', () => {
    expect(runCodeNamesScan(REPO, codeProseRoots(REPO))).toEqual([]);
  });

  it('still uses every kept name, so none outlives its reason', () => {
    for (const kept of KEPT_NAMES) {
      if (kept.path !== undefined) {
        const file = join(REPO, kept.path);
        expect(existsSync(file), kept.path).toBe(true);
        expect(readFileSync(file, 'utf8').toLowerCase()).toContain(kept.text.toLowerCase());
        continue;
      }
      const used = execFileSync(
        'git',
        ['grep', '-l', '-w', '-F', kept.text, '--', ':/apps', ':/packages'],
        {
          cwd: REPO,
          encoding: 'utf8',
        }
      );
      expect(used.trim(), kept.text).not.toBe('');
    }
  });
});
