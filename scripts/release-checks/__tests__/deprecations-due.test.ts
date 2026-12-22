/**
 * Holds `release-checks/deprecations-due.ts` to the lint rule it predicts (DOR-5744): for every
 * fixture file and version, the markers the script calls due are exactly the lines
 * `dorkos/deprecated-removal` reports as expired through the shared ESLint preset. A drift
 * either way is a cut that refuses for nothing, or a back-merge that goes red after npm.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';
import baseConfig from '../../../packages/eslint-config/base.js';
import { cli, findMarkers, judge } from '../deprecations-due.ts';

const ruleId = 'dorkos/deprecated-removal';

/** Lines the real rule reports as expired at `version`. */
function ruleDue(code: string, filename: string, version: string): number[] {
  const linter = new Linter();
  return linter
    .verify(code, [...baseConfig, { rules: { [ruleId]: ['error', { version }] } }], { filename })
    .filter((m) => m.ruleId === ruleId && m.messageId === 'expired')
    .map((m) => m.line);
}

/** Lines the script calls due at `version`. */
function scriptDue(code: string, version: string): number[] {
  const current = version.split('.').map(Number);
  return findMarkers(code)
    .filter((m) => judge(current, m.removal, 0) === 'due')
    .map((m) => m.line);
}

const FIXTURES: [string, string][] = [
  ['single.ts', '/** @deprecated since 0.135, remove in 0.157. Use x. */\nconst a = 1;'],
  [
    'multi.ts',
    '/**\n * Old.\n * @deprecated since 0.135, remove in 0.157\n */\nexport const a = 1;',
  ],
  ['no-star.ts', '/**\n@deprecated since 0.135, remove in 0.157\n*/\nconst a = 1;'],
  [
    'two-tags.ts',
    '/** Old.\n * @deprecated Use x.\n * @deprecated since 0.90, remove in 0.100.\n */\nconst a = 1;',
  ],
  ['patch.ts', '/** @deprecated since 0.135, remove in 0.157.2; use x. */\nconst a = 1;'],
  ['paren.ts', 'f(/** @deprecated since 0.1, remove in 0.157) */ 1);'],
  ['after-code.ts', 'const a = 1; /** @deprecated since 0.1, remove in 0.156 */\nconst b = 2;'],
  ['crlf.ts', 'const a = 1;\r\n\r\n/** @deprecated since 0.1, remove in 0.150 */\r\nconst b = 2;'],
  ['plain-block.ts', '/* @deprecated since 0.1, remove in 0.150 */\nconst a = 1;'],
  ['line-comment.ts', '// /** @deprecated since 0.1, remove in 0.150 */\nconst a = 1;'],
  ['malformed.ts', '/** @deprecated since 0.135, remove in 0.157oops */\nconst a = 1;'],
  ['backwards.ts', '/** @deprecated since 0.160, remove in 0.157 */\nconst a = 1;'],
  [
    'strings.ts',
    'const s = \'/** @deprecated since 0.0, remove in 0.1 */\';\nconst d = "/** @deprecated since 0.0, remove in 0.1 */";\n/** @deprecated since 0.1, remove in 0.157 */\nconst x = 1;',
  ],
  [
    'template.ts',
    'const t = `\n/** @deprecated since 0.0, remove in 0.1 */\n${f({ a: `/** x */` })}\n`;\n/** @deprecated since 0.1, remove in 0.150 */\nconst x = 1;',
  ],
  [
    'regex.ts',
    "const r = /\\/\\*\\*/g;\nconst q = x.replace(/[/*]/, '');\n/** @deprecated since 0.1, remove in 0.150 */\nconst y = 1;",
  ],
  [
    'division.ts',
    'const a = b / c; /** @deprecated since 0.1, remove in 0.150 */\nconst d = 2 / 3;',
  ],
  [
    'return-regex.js',
    'function f() {\n  return /\\/\\*\\*/.test(s);\n}\n/** @deprecated since 0.1, remove in 0.150 */\nconst y = 1;',
  ],
  [
    'view.tsx',
    'export function V() {\n  return <div title="a">{/** @deprecated since 0.1, remove in 0.150 */ x}</div>;\n}\n/** @deprecated since 0.1, remove in 0.157 */\nexport const y = 1;',
  ],
  [
    'module.mjs',
    'export const a = 1;\n/** @deprecated since 0.1, remove in 0.157 */\nexport const b = 2;',
  ],
];

describe('the script calls due exactly what the rule calls expired', () => {
  it.each(['0.149.0', '0.156.9', '0.157.0', '0.157.1', '0.157.2', '1.0.0'])('at %s', (version) => {
    for (const [filename, code] of FIXTURES) {
      expect({ filename, due: scriptDue(code, version) }).toEqual({
        filename,
        due: ruleDue(code, filename, version),
      });
    }
  });

  it('finds the markers at all (a vacuous pass guard)', () => {
    const total = FIXTURES.reduce((n, [, code]) => n + scriptDue(code, '1.0.0').length, 0);
    expect(total).toBeGreaterThanOrEqual(15);
  });
});

describe('judge', () => {
  const at = [0, 157, 0];
  it.each([
    [[0, 157, 0], 'due'],
    [[0, 156, 0], 'due'],
    [[0, 157, 1], 'soon'],
    [[0, 159, 0], 'soon'],
    [[0, 160, 99], 'soon'],
    [[0, 161, 0], null],
    [[1, 0, 0], null],
  ] as const)('removal %j at 0.157.0, three ahead: %s', (removal, verdict) => {
    expect(judge(at, [...removal], 3)).toBe(verdict);
  });

  it('looks ahead nothing by default', () => {
    expect(judge(at, [0, 158, 0], 0)).toBeNull();
  });
});

describe('cli', () => {
  function checkout(files: Record<string, string>): string {
    const dir = mkdtempSync(path.join(tmpdir(), 'deprecations-due-'));
    execFileSync('git', ['init', '-q', dir]);
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), text);
    }
    execFileSync('git', ['-C', dir, 'add', '-A']);
    return dir;
  }
  function run(argv: string[]) {
    const lines: string[] = [];
    const code = cli(argv, { log: (t) => lines.push(t), error: (t) => lines.push(`error: ${t}`) });
    return { code, lines };
  }

  const dir = checkout({
    'packages/a/src/old.ts': '/** @deprecated since 0.140, remove in 0.157 */\nexport const a = 1;',
    'packages/a/src/later.ts':
      'export const x = 1;\n/** @deprecated since 0.140, remove in 0.159 */\nexport const b = 1;',
    'docs/guide.md': '/** @deprecated since 0.140, remove in 0.100 */',
  });

  it('lists a due marker and exits 1', () => {
    expect(run(['--dir', dir, '--version', '0.157.0', '--ahead', '3'])).toEqual({
      code: 1,
      lines: [
        'due packages/a/src/old.ts:1 remove in 0.157',
        'soon packages/a/src/later.ts:2 remove in 0.159',
      ],
    });
  });

  it('lists only what is ahead, and exits 0, before it is due', () => {
    expect(run(['--dir', dir, '--version', '0.156.0', '--ahead', '3'])).toEqual({
      code: 0,
      lines: [
        'soon packages/a/src/later.ts:2 remove in 0.159',
        'soon packages/a/src/old.ts:1 remove in 0.157',
      ],
    });
  });

  it('exits 0 with nothing to say in a checkout with no markers', () => {
    expect(
      run(['--dir', checkout({ 'a.ts': 'export const a = 1;' }), '--version', '0.157.0'])
    ).toEqual({
      code: 0,
      lines: [],
    });
  });

  it.each([
    [['--version', '0.157.0']],
    [['--dir', dir, '--version', '0.157']],
    [['--dir', dir, '--version', '0.157.0', '--ahead', '-1']],
    [['--dir', path.join(dir, 'missing'), '--version', '0.157.0']],
  ])('exits 2 on %j', (argv) => {
    expect(run(argv).code).toBe(2);
  });
});
