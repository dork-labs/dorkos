#!/usr/bin/env node
// Pre-commit lint: ESLint on the staged files only, with each package's own
// config (DOR-5629).
//
// --help
// Purpose: lint the staged .ts/.tsx/.js/.mjs/.cjs files with ESLint, each
//          from its own package directory with that package's config and
//          lint targets, with a content cache. Dependents are not linted here:
//          the required `lint` check lints every package in the cloud.
// Runs in: pre-commit (`lint`), under scripts/heavy-run-lock.sh.
// To fix:  fix the errors printed above and commit again. Run one package's
//          full lint with `pnpm --filter <pkg> lint`.
// Usage:   node scripts/staged-lint-check.mjs <file>...   (--plan prints the
//          ESLint runs as JSON and runs nothing)
// --help end
//
// HOW A FILE FINDS ITS CONFIG. ESLint 9 reads the flat config from its working
// directory. The root eslint.config.js ignores apps/** and packages/**, and
// every package lints itself with `eslint .` (or `eslint src/`) from its own
// directory, which is what `turbo lint` and the `lint` check run. So this
// script groups the files by package and runs that package's ESLint binary
// once per package, from the package directory, on that package's files:
//
//   * apps/<x>/... and packages/<x>/...  -> run in that package, if its
//     package.json has a `lint` script. A file outside the script's targets
//     (packages/skills lints `src/` only) is left out, as `turbo lint` leaves
//     it out. A package with no `lint` script is not linted anywhere, so its
//     files are skipped.
//   * every other path -> run from the repo root, against the root config,
//     which is what `pnpm lint:root` runs in the `lint` check.
//   * a lint script this cannot read as `eslint <paths>` -> that package's
//     own `pnpm run lint`, in full: slower, never wrong.
//
// A path that is not on disk (deleted, or renamed away) is skipped. Files the
// config ignores are skipped quietly (`--no-warn-ignored`), as `eslint .`
// would never visit them. No `--max-warnings`: no package lint script and not
// the `lint` check passes one, so warnings print and do not fail.
//
// THE CACHE lives in <repo>/node_modules/.cache/eslint/, one file per package
// directory (ESLint names it from the working directory when the location
// ends in a slash). `--cache-strategy content` because a worktree checkout or
// a branch switch rewrites mtimes without changing files.
//
// The packages run one after another, never in parallel: one ESLint process
// at a time is the point (the commit hook ran turbo across every dependent at
// 1-3.6 GB a process). Every package runs even after one fails, so a commit
// shows all of its errors at once.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exitOnHelp } from './lib/gate-help.mjs';

/** The extensions ESLint lints in this repo, the same list as `.claude/hooks/lint-changed.sh`. */
const LINTABLE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

/** A package-relative path: `apps/<name>/...` or `packages/<name>/...`. */
const IN_PACKAGE = /^((?:apps|packages)\/[^/]+)\/(.+)$/;

/**
 * The paths a lint script lints, when it is `eslint` followed by paths only.
 *
 * @param {string | undefined} script - A package.json script.
 * @returns {string[] | null} Normalized targets (`.` or `src`), or null when
 *   the script is anything else (a flag, a second command, another tool).
 */
export function eslintTargets(script) {
  if (typeof script !== 'string') return null;
  const words = script.trim().split(/\s+/);
  if (words[0] !== 'eslint' || words.length < 2) return null;
  const targets = words.slice(1);
  if (targets.some((t) => !/^[\w./-]+$/.test(t) || t.startsWith('-'))) return null;
  return targets.map((t) => path.posix.normalize(t).replace(/\/$/, '') || '.');
}

/** Whether a path relative to the lint directory sits inside one of the targets. */
function inTargets(rel, targets) {
  return targets.some((t) => t === '.' || rel === t || rel.startsWith(`${t}/`));
}

/** One package's `scripts` block, or null when it has no readable package.json. */
function scriptsOf(dir) {
  try {
    const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
    return pkg.scripts ?? {};
  } catch {
    return null;
  }
}

/**
 * Decide which ESLint runs a set of staged paths needs.
 *
 * @param {string[]} files - Staged paths, relative to `cwd` or absolute.
 * @param {{ repoRoot: string, cwd?: string }} options
 * @returns {{ runs: Array<{ dir: string, mode: 'files' | 'package', files: string[] }>,
 *   skipped: Array<{ file: string, reason: string }> }} `dir` and `files` are
 *   relative to the repo root and to `dir`; `mode: 'package'` means the
 *   package's own `pnpm run lint`.
 */
export function planStagedLint(files, { repoRoot, cwd = repoRoot }) {
  const root = realpathSync(repoRoot);
  /** @type {Map<string, { dir: string, mode: 'files' | 'package', files: string[] }>} */
  const runs = new Map();
  const skipped = [];
  const scriptsCache = new Map();

  for (const file of files) {
    const abs = path.resolve(cwd, file);
    if (!LINTABLE.test(abs)) {
      skipped.push({ file, reason: 'not a lintable extension' });
      continue;
    }
    if (!existsSync(abs)) {
      skipped.push({ file, reason: 'not on disk (deleted or renamed away)' });
      continue;
    }
    const rel = path.relative(root, path.join(realpathSync(path.dirname(abs)), path.basename(abs)));
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      skipped.push({ file, reason: 'outside the repo' });
      continue;
    }
    const posixRel = rel.split(path.sep).join('/');

    const pkgMatch = IN_PACKAGE.exec(posixRel);
    const dir = pkgMatch ? pkgMatch[1] : '.';
    const inDir = pkgMatch ? pkgMatch[2] : posixRel;
    if (!scriptsCache.has(dir)) scriptsCache.set(dir, scriptsOf(path.join(root, dir)));
    const scripts = scriptsCache.get(dir);
    const scriptName = pkgMatch ? 'lint' : 'lint:root';
    const script = scripts?.[scriptName];
    if (typeof script !== 'string') {
      skipped.push({ file, reason: `${dir} has no \`${scriptName}\` script, so nothing lints it` });
      continue;
    }

    const targets = eslintTargets(script);
    if (targets === null) {
      runs.set(dir, { dir, mode: 'package', files: [] });
      continue;
    }
    if (!inTargets(inDir, targets)) {
      skipped.push({ file, reason: `outside ${dir}'s lint targets (${script})` });
      continue;
    }
    const run = runs.get(dir) ?? { dir, mode: 'files', files: [] };
    if (run.mode === 'files' && !run.files.includes(inDir)) run.files.push(inDir);
    runs.set(dir, run);
  }

  return { runs: [...runs.values()], skipped };
}

/**
 * The command line for one run: the package's own ESLint on its staged files,
 * or the package's own lint script when its shape could not be read.
 *
 * @param {{ dir: string, mode: 'files' | 'package', files: string[] }} run
 * @param {string} repoRoot
 * @returns {{ cwd: string, bin: string, args: string[] }}
 */
export function eslintCommand(run, repoRoot) {
  const cwd = path.join(repoRoot, run.dir);
  if (run.mode === 'package') return { cwd, bin: 'pnpm', args: ['run', 'lint'] };
  const local = path.join(cwd, 'node_modules', '.bin', 'eslint');
  const bin = existsSync(local) ? local : path.join(repoRoot, 'node_modules', '.bin', 'eslint');
  const cacheDir = `${path.join(repoRoot, 'node_modules', '.cache', 'eslint')}${path.sep}`;
  return {
    cwd,
    bin,
    args: [
      '--cache',
      '--cache-strategy',
      'content',
      '--cache-location',
      cacheDir,
      '--no-warn-ignored',
      ...run.files,
    ],
  };
}

function main(argv) {
  const planOnly = argv[0] === '--plan';
  const files = planOnly ? argv.slice(1) : argv;
  const repoRoot = realpathSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
  const { runs, skipped } = planStagedLint(files, { repoRoot, cwd: process.cwd() });

  if (planOnly) {
    const commands = runs.map((run) => ({ ...run, ...eslintCommand(run, repoRoot) }));
    process.stdout.write(`${JSON.stringify({ runs: commands, skipped }, null, 2)}\n`);
    return 0;
  }

  let status = 0;
  for (const run of runs) {
    const { cwd, bin, args } = eslintCommand(run, repoRoot);
    const what = run.mode === 'package' ? 'pnpm run lint' : `${run.files.length} file(s)`;
    process.stderr.write(`eslint ${run.dir}: ${what}\n`);
    const result = spawnSync(bin, args, { cwd, stdio: 'inherit' });
    if (result.error) {
      process.stderr.write(`could not start ${bin}: ${result.error.message}\n`);
      status = 1;
    } else if (result.status !== 0) {
      status = result.status ?? 1;
    }
  }
  return status;
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  exitOnHelp(import.meta.url);
  process.exit(main(process.argv.slice(2)));
}
