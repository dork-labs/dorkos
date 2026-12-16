#!/usr/bin/env node
/**
 * `known-failures`: write main's known-failures list for one merge-queue build.
 *
 *   node packages/ci-steward/src/known-failures-cli.ts --workflow test.yml --runner vitest \
 *     --repo <owner/name> --event merge_group --ref <merge group head ref> --out <file> [--root <dir>]
 *
 * Also reachable as `ci-steward known-failures`. The planner job runs this file
 * directly from main's copy (S3): `--root` is that copy, so main's Security path
 * list, never-excuse list and `queue-repeat-guard.sh` are what decide, whatever
 * the queue entry changed. The change itself is read from the working
 * directory's `HEAD^1..HEAD`.
 *
 * ALWAYS exits 0 once its arguments parse, and always writes `--out`: an error
 * writes an empty list with its reason, and an empty list excuses nothing.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { computeKnown, type KnownDeps, type KnownList } from './known-failures.ts';
import { RUNNERS, testId, type Runner } from './test-id.ts';

const run = (cmd: string, args: readonly string[], opts: { cwd?: string; input?: string } = {}) =>
  execFileSync(cmd, [...args], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
    ...opts,
  });

/**
 * The real world: `gh` for GitHub, and main's own files under `root`.
 *
 * The Security path list is matched by a child Node process that imports
 * main's `.github/scripts/security-gate.mjs` and calls its own reader and
 * matcher, so this never keeps a second copy of either.
 *
 * @param root - Main's copy of the repository.
 * @param repo - `owner/name`.
 * @param cwd - The checkout whose `HEAD^1..HEAD` is this entry's change.
 * @internal Exported for testing.
 */
export function realDeps(root: string, repo: string, cwd: string): KnownDeps {
  return {
    api: (p) => JSON.parse(run('gh', ['api', p])) as unknown,
    download: (id, pattern, dir) => {
      run('gh', ['run', 'download', String(id), '-R', repo, '-p', pattern, '-D', dir]);
    },
    prFromRef: (ref) => {
      try {
        return run('bash', [
          path.join(root, 'scripts/queue-repeat-guard.sh'),
          'pr-from-ref',
          ref,
        ]).trim();
      } catch {
        return null;
      }
    },
    securityMatches: (files) => {
      const gate = pathToFileURL(path.join(root, '.github/scripts/security-gate.mjs')).href;
      const script = [
        `import { readFileSync } from 'node:fs';`,
        `import { securityPathPattern, touchesSecurity } from ${JSON.stringify(gate)};`,
        `const pattern = securityPathPattern();`,
        `const files = JSON.parse(readFileSync(0, 'utf8'));`,
        `process.stdout.write(JSON.stringify(files.map((f) => touchesSecurity([{ filename: f }], pattern))));`,
      ].join('\n');
      const out = run(process.execPath, ['--input-type=module', '-e', script], {
        input: JSON.stringify(files),
      });
      return JSON.parse(out) as boolean[];
    },
    neverExcuseText: () => readFileSync(path.join(root, 'ci/security/never-excuse.txt'), 'utf8'),
    changedFiles: () =>
      run(
        'git',
        ['-c', 'core.quotePath=false', 'diff', '--no-renames', '--name-only', 'HEAD^1', 'HEAD'],
        {
          cwd,
        }
      )
        .split('\n')
        .filter(Boolean),
  };
}

/** The Markdown the planner prints, naming every listed test. */
function renderKnownList(list: KnownList): string {
  const out = [`### Main's known failures (${list.workflow})`, ''];
  if (list.entries.length === 0) out.push('None: every failure blocks as normal.');
  else {
    out.push(
      `${list.entries.length} test(s) fail on main and may be excused in this build when they fail the same way here. Main's run: ${list.run_url}; issue #${list.issue}; red since ${list.red_since}; honoured until ${list.expires_at}.`,
      '',
      ...list.entries.map((e) => `- \`${testId(e)}\``)
    );
  }
  out.push('', ...list.notes.map((n) => `- ${n}`));
  return out.join('\n');
}

/** Where the command writes. */
interface KnownIo {
  out: (s: string) => void;
  err: (s: string) => void;
}

/**
 * Parse the arguments, compute and write the list.
 *
 * @param argv - Arguments after the command name.
 * @param io - Where it prints.
 * @param ctx - The working directory, the default root, the clock, the step
 *   summary, and the deps (tests inject them).
 */
export function knownFailuresMain(
  argv: readonly string[],
  io: KnownIo,
  ctx: { cwd: string; root?: string; now?: Date; stepSummary?: string; deps?: KnownDeps }
): number {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      strict: true,
      options: {
        workflow: { type: 'string' },
        runner: { type: 'string' },
        repo: { type: 'string' },
        event: { type: 'string' },
        ref: { type: 'string' },
        out: { type: 'string' },
        root: { type: 'string' },
        now: { type: 'string' },
      },
    }));
  } catch (e) {
    io.err(`known-failures: ${e instanceof Error ? e.message : String(e)}\n`);
    return 2;
  }
  const { workflow, runner, repo, event, out } = values;
  if (
    !workflow ||
    !runner ||
    !repo ||
    !event ||
    !out ||
    !(RUNNERS as readonly string[]).includes(runner)
  ) {
    io.err(
      `known-failures needs --workflow <file> --runner ${RUNNERS.join('|')} --repo <owner/name> --event <name> --out <file> [--ref <ref>] [--root <dir>].\n`
    );
    return 2;
  }
  const now = values.now ? new Date(values.now) : (ctx.now ?? new Date());
  if (Number.isNaN(now.getTime())) {
    io.err(`known-failures: --now ${values.now} is not a date.\n`);
    return 2;
  }
  const root = path.resolve(values.root ?? ctx.root ?? ctx.cwd);
  const list = computeKnown(
    { workflow, runner: runner as Runner, repo, event, ref: values.ref ?? '', now },
    ctx.deps ?? realDeps(root, repo, ctx.cwd)
  );
  mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  writeFileSync(out, `${JSON.stringify(list)}\n`);
  for (const n of list.notes) io.out(`known-failures: ${n}\n`);
  io.out(`known-failures: ${list.entries.length} test(s) listed.\n`);
  for (const e of list.entries) io.out(`known-failures:   ${testId(e)}\n`);
  if (ctx.stepSummary) appendFileSync(ctx.stepSummary, `${renderKnownList(list)}\n`);
  return 0;
}

const invokedDirectly =
  process.argv[1] !== undefined && realpathSync(process.argv[1]) === import.meta.filename;
if (invokedDirectly) {
  // eslint-disable-next-line no-restricted-syntax -- this entry is its own env boundary, like cli.ts
  const { GITHUB_STEP_SUMMARY } = process.env;
  process.exitCode = knownFailuresMain(
    process.argv.slice(2),
    { out: (s) => process.stdout.write(s), err: (s) => process.stderr.write(s) },
    { cwd: process.cwd(), stepSummary: GITHUB_STEP_SUMMARY }
  );
}
