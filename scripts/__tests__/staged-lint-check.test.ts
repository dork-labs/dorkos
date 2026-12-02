/**
 * The pre-commit lint's planner (DOR-5629): which ESLint runs a set of staged
 * paths turns into, and the command line each one gets.
 *
 * `scripts/staged-lint-check.mjs` replaced `turbo lint --affected` in the
 * commit hook. Its whole value is that it lints the staged files and nothing
 * else, from the right package with that package's config, with a cache; each
 * of those can regress silently (a dropped `--cache` is only slower, a wrong
 * working directory lints against the root config, which ignores apps/** and
 * packages/**, and reports success). The fixture repo below pins each one.
 *
 * Repo-wide (scripts/repo-wide-suites.ts): the last block reads every real
 * package's `lint` script.
 */
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eslintCommand, eslintTargets, planStagedLint } from '../staged-lint-check.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');
const SCRIPT = path.join(repoRoot, 'scripts', 'staged-lint-check.mjs');

let fixture = '';

/** Write a file in the fixture repo, creating its directories. */
function put(rel: string, text = '') {
  const abs = path.join(fixture, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, text);
}

const pkg = (scripts: Record<string, string>) => JSON.stringify({ name: 'x', scripts });

beforeAll(() => {
  fixture = realpathSync(mkdtempSync(path.join(tmpdir(), 'staged-lint-')));
  put('package.json', pkg({ lint: 'turbo lint', 'lint:root': 'eslint .' }));
  put('scripts/r.mjs');
  put('README.md');
  put('apps/a/package.json', pkg({ lint: 'eslint .' }));
  put('apps/a/src/x.ts');
  put('apps/a/y.mjs');
  put('packages/s/package.json', pkg({ lint: 'eslint src/' }));
  put('packages/s/src/i.ts');
  put('packages/s/vitest.config.ts');
  put('packages/n/package.json', pkg({ build: 'tsc' }));
  put('packages/n/i.ts');
  put('packages/f/package.json', pkg({ lint: 'eslint . --max-warnings 0' }));
  put('packages/f/a.ts');
});

afterAll(() => {
  rmSync(fixture, { recursive: true, force: true });
});

describe('planStagedLint', () => {
  const staged = [
    'apps/a/src/x.ts',
    'apps/a/y.mjs',
    'apps/a/src/x.ts',
    'packages/s/src/i.ts',
    'packages/s/vitest.config.ts',
    'packages/n/i.ts',
    'packages/f/a.ts',
    'scripts/r.mjs',
    'README.md',
    'apps/a/src/deleted.ts',
  ];

  it('runs each package once, from its own directory, on its staged files only', () => {
    const { runs } = planStagedLint(staged, { repoRoot: fixture });
    expect(runs).toEqual([
      { dir: 'apps/a', mode: 'files', files: ['src/x.ts', 'y.mjs'] },
      { dir: 'packages/s', mode: 'files', files: ['src/i.ts'] },
      { dir: 'packages/f', mode: 'package', files: [] },
      { dir: '.', mode: 'files', files: ['scripts/r.mjs'] },
    ]);
  });

  it('skips deleted files, files outside the lint targets, unlinted packages and non-code', () => {
    const { skipped } = planStagedLint(staged, { repoRoot: fixture });
    const reasons = Object.fromEntries(skipped.map((s) => [s.file, s.reason]));
    expect(Object.keys(reasons).sort()).toEqual([
      'README.md',
      'apps/a/src/deleted.ts',
      'packages/n/i.ts',
      'packages/s/vitest.config.ts',
    ]);
    expect(reasons['apps/a/src/deleted.ts']).toMatch(/not on disk/);
    expect(reasons['packages/s/vitest.config.ts']).toMatch(/lint targets/);
    expect(reasons['packages/n/i.ts']).toMatch(/no `lint` script/);
  });

  it('plans nothing when nothing lintable is staged', () => {
    expect(planStagedLint(['README.md', 'gone.ts'], { repoRoot: fixture }).runs).toEqual([]);
  });

  it('resolves paths from the caller directory', () => {
    const { runs } = planStagedLint(['src/x.ts'], {
      repoRoot: fixture,
      cwd: path.join(fixture, 'apps/a'),
    });
    expect(runs).toEqual([{ dir: 'apps/a', mode: 'files', files: ['src/x.ts'] }]);
  });
});

describe('eslintCommand', () => {
  const run = { dir: 'apps/a', mode: 'files' as const, files: ['src/x.ts'] };
  const cmd = () => eslintCommand(run, fixture);

  it('runs ESLint itself, not turbo, from the package directory', () => {
    expect(path.basename(cmd().bin)).toBe('eslint');
    expect(cmd().cwd).toBe(path.join(fixture, 'apps/a'));
    expect(cmd().args.join(' ')).not.toMatch(/turbo|--affected/);
  });

  it('caches by content inside the worktree, one cache file per package', () => {
    const { args } = cmd();
    expect(args).toContain('--cache');
    expect(
      args.slice(args.indexOf('--cache-strategy'), args.indexOf('--cache-strategy') + 2)
    ).toEqual(['--cache-strategy', 'content']);
    const location = args[args.indexOf('--cache-location') + 1];
    expect(location).toBe(`${path.join(fixture, 'node_modules', '.cache', 'eslint')}${path.sep}`);
  });

  it('passes the staged files last, quiet on ignored ones, and no --max-warnings', () => {
    const { args } = cmd();
    expect(args.at(-1)).toBe('src/x.ts');
    expect(args).toContain('--no-warn-ignored');
    expect(args.join(' ')).not.toContain('--max-warnings');
  });

  it("hands an unreadable lint script to the package's own `pnpm run lint`", () => {
    expect(eslintCommand({ dir: 'packages/f', mode: 'package', files: [] }, fixture)).toEqual({
      cwd: path.join(fixture, 'packages/f'),
      bin: 'pnpm',
      args: ['run', 'lint'],
    });
  });
});

describe('eslintTargets', () => {
  it.each([
    ['eslint .', ['.']],
    ['eslint src/', ['src']],
    ['eslint src scripts/', ['src', 'scripts']],
  ])('reads `%s`', (script, targets) => {
    expect(eslintTargets(script)).toEqual(targets);
  });

  it.each(['eslint', 'eslint . --max-warnings 0', 'eslint . && tsc', 'turbo lint', 'next lint'])(
    'refuses `%s`',
    (script) => {
      expect(eslintTargets(script)).toBeNull();
    }
  );
});

describe('the script as the hook runs it', () => {
  it('--plan prints the runs and runs nothing', () => {
    const out = spawnSync(
      process.execPath,
      [SCRIPT, '--plan', 'apps/client/src/env.ts', 'nope/gone.ts'],
      {
        cwd: repoRoot,
        encoding: 'utf8',
      }
    );
    expect(out.status, out.stderr).toBe(0);
    const plan = JSON.parse(out.stdout) as { runs: Array<{ dir: string; args: string[] }> };
    expect(plan.runs.map((r) => r.dir)).toEqual(['apps/client']);
    expect(plan.runs[0]?.args).toContain('--cache');
  });

  it('exits 0 with nothing to lint', () => {
    const out = spawnSync(process.execPath, [SCRIPT, 'README.md'], {
      cwd: repoRoot,
      encoding: 'utf8',
    });
    expect(out.status, out.stderr).toBe(0);
  });
});

describe("every real package's lint script reads as `eslint <paths>`", () => {
  // A package whose script stops reading that way still lints, but in full
  // (`pnpm run lint`), which brings back the slow commit this replaced.
  const scripts = ['apps', 'packages'].flatMap((top) =>
    readdirSync(path.join(repoRoot, top)).flatMap((name) => {
      try {
        const json = JSON.parse(
          readFileSync(path.join(repoRoot, top, name, 'package.json'), 'utf8')
        );
        const lint = (json as { scripts?: Record<string, string> }).scripts?.lint;
        return lint === undefined ? [] : [[`${top}/${name}`, lint] as const];
      } catch {
        return [];
      }
    })
  );

  it('finds the packages at all', () => {
    expect(scripts.map(([dir]) => dir)).toEqual(
      expect.arrayContaining(['apps/client', 'apps/server'])
    );
  });

  it.each(scripts)('%s', (_dir, lint) => {
    expect(eslintTargets(lint)).not.toBeNull();
  });

  it('the root `lint:root` too', () => {
    const root = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(eslintTargets(root.scripts['lint:root'])).toEqual(['.']);
  });
});
