/**
 * Drift guard: every local `turbo --affected` invocation must pin TURBO_SCM_BASE.
 *
 * Turbo's default diff base is the LOCAL `main` branch. On this repo's machines
 * that ref only moves when a human pulls, while every worktree branch is cut
 * straight from `origin/main` — so it trails by dozens of commits and the diff
 * sweeps in everybody else's merges. The gates then read as scoped while
 * resolving to nearly everything: measured 2026-09-02 with the local ref ten
 * commits behind, a root-files-only tree resolved to 24 packages / 57 tasks /
 * 23 suites, which is byte-for-byte what `turbo test` with no `--affected` at
 * all resolves to. Pinned to `origin/main` the same tree resolves to the `//`
 * package and zero suites.
 *
 * DOR-833 pinned the two pre-commit commands; DOR-1717 pinned the pre-push test
 * gate and the root `verify` script. This file exists because dropping the pin
 * is INVISIBLE: the commands still run, still exit 0, still print an affected
 * set. Nothing goes red — the gates just quietly go back to scoping nothing,
 * which is the failure the tickets were opened about in the first place. There
 * is no other test in the repo that would notice.
 *
 * WHY A VITEST TEST RATHER THAN A SHELL FIXTURE — the same reasoning
 * `shell-suite-parity.test.ts` beside it gives: `scripts/vitest.config.ts` globs
 * every `*.test.ts` under a `__tests__` directory, and that run is the last link
 * of `test:scripts` (what `pnpm check verify` runs) and the final `harness` step of
 * `.github/workflows/scripts-test.yml`, so this file runs in both with no
 * wiring. (Since ledger fixture-suites-by-glob a `scripts/test-*.sh` needs none
 * either; when this was written it had to be listed in both.)
 *
 * `lefthook.yml` was added to that workflow's path filters in the same change,
 * because a PR that edits ONLY `lefthook.yml` — the exact regression this guards
 * — did not previously trigger the job that runs this file.
 *
 * The invariant is deliberately stated over the whole of both files rather than
 * over four named commands: a fifth `--affected` call site added later inherits
 * the requirement instead of silently escaping it.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');

/** One shell command extracted from a config file, with a label for failures. */
interface Command {
  /** Where it came from, e.g. `lefthook.yml pre-commit.lint`. */
  label: string;
  /** The command text as the shell will receive it. */
  text: string;
}

/**
 * Every `run:` command in lefthook.yml, inline (`run: cmd`) and block
 * (`run: |`) alike, labelled with its enclosing hook and command name.
 *
 * Deliberately a small scanner rather than a YAML dependency: `scripts/` has no
 * package.json and the `scripts-test` workflow runs this file without a
 * `pnpm install`, so it may not import anything outside node's stdlib.
 */
function lefthookCommands(yaml: string): Command[] {
  const out: Command[] = [];
  const lines = yaml.split('\n');
  let hook = '?';
  let command = '?';

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;

    // `pre-commit:` / `pre-push:` at column 0.
    const hookMatch = /^([a-z-]+):\s*$/.exec(line);
    if (hookMatch) {
      hook = hookMatch[1] as string;
      continue;
    }

    // A command name is the only 4-space-indented key under `commands:`.
    const commandMatch = /^ {4}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (commandMatch) {
      command = commandMatch[1] as string;
      continue;
    }

    const runMatch = /^(\s*)run:\s*(.*)$/.exec(line);
    if (!runMatch) continue;

    const indent = (runMatch[1] as string).length;
    const rest = (runMatch[2] as string).trim();
    const label = `lefthook.yml ${hook}.${command}`;

    if (rest !== '|' && rest !== '|-' && rest !== '>' && rest !== '>-') {
      out.push({ label, text: rest });
      continue;
    }

    // Block scalar: consume every following line indented deeper than `run:`.
    const body: string[] = [];
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j] as string;
      if (next.trim() !== '' && next.length - next.trimStart().length <= indent) break;
      body.push(next);
      i = j;
    }
    out.push({ label, text: body.join('\n') });
  }

  return out;
}

/** Every script in the root package.json, labelled by script name. */
function rootScripts(json: string): Command[] {
  const pkg = JSON.parse(json) as { scripts?: Record<string, string> };
  return Object.entries(pkg.scripts ?? {}).map(([name, text]) => ({
    label: `package.json scripts.${name}`,
    text,
  }));
}

/**
 * The commands that must carry a pin: those invoking turbo with `--affected`.
 *
 * `.github/workflows/**` is out of scope on purpose — CI sets TURBO_SCM_BASE
 * from the PR's own base ref as a job-level `env:`, which this shape cannot see
 * and does not need to.
 */
function affectedCommands(commands: Command[]): Command[] {
  return commands.filter((c) => c.text.includes('--affected'));
}

/** Whether a command assigns TURBO_SCM_BASE before its first `--affected`. */
function pinsBase(text: string): boolean {
  const assignment = text.indexOf('TURBO_SCM_BASE=');
  if (assignment === -1) return false;
  return assignment < text.indexOf('--affected');
}

const lefthookText = readFileSync(path.join(repoRoot, 'lefthook.yml'), 'utf8');
const packageText = readFileSync(path.join(repoRoot, 'package.json'), 'utf8');

/** One Turbo invocation captured by the executable verify-script fixture. */
interface TurboInvocation {
  /** Arguments Turbo received from the shell. */
  args: string[];
  /** Diff base exported by the verify script. */
  base?: string;
}

/** Write a runnable command stub into the fixture's private PATH. */
function writeStub(binDir: string, name: string, body: string): void {
  const stubPath = path.join(binDir, name);
  writeFileSync(stubPath, `#!/bin/sh\n${body}\n`);
  chmodSync(stubPath, 0o755);
}

/**
 * Execute the real root `check:verify:turbo` script while replacing its external commands
 * with deterministic stubs, returning the Turbo calls that reached the runner.
 */
function captureVerifyTurboInvocations(script = 'check:verify:turbo'): TurboInvocation[] {
  const fixtureDir = mkdtempSync(path.join(tmpdir(), 'dorkos-verify-gate-'));
  const capturePath = path.join(fixtureDir, 'turbo-calls.jsonl');

  try {
    writeStub(fixtureDir, 'pnpm', 'exit 0');
    writeStub(fixtureDir, 'load-average', 'echo 0');
    writeStub(fixtureDir, 'git', "printf '%s\\n' test-origin-main");
    writeStub(
      fixtureDir,
      'turbo',
      `node -e 'const fs = require("node:fs"); fs.appendFileSync(process.env.TURBO_CAPTURE, JSON.stringify({ args: process.argv.slice(1), base: process.env.TURBO_SCM_BASE }) + "\\n")' "$@"`
    );

    const scripts = JSON.parse(packageText) as { scripts?: Record<string, string> };
    // `pnpm check verify` wraps `check:verify:turbo` to record proof; the checks are what reach Turbo.
    const verify = scripts.scripts?.[script];
    expect(verify, `root package.json has no \`${script}\` script`).toBeTypeOf('string');

    // eslint-disable-next-line no-restricted-syntax -- scripts/ has no env.ts; the fixture must preserve PATH while prepending its command stubs
    const inheritedEnv = process.env;
    const result = spawnSync('/bin/sh', ['-c', verify as string], {
      cwd: repoRoot,
      encoding: 'utf8',
      env: {
        ...inheritedEnv,
        PATH: `${fixtureDir}:${inheritedEnv.PATH ?? ''}`,
        TURBO_CAPTURE: capturePath,
        // The wrapper enters the app's queue before taking the repository lock.
        // Keep both stages private when running these command stubs.
        DORK_HOME: fixtureDir,
        DORKOS_LOAD_GATE_DIR: path.join(fixtureDir, 'line'),
        DORKOS_LOAD_GATE_LOAD: '0',
        DORKOS_HEAVY_LOCK_DIR: path.join(fixtureDir, 'locks'),
        DORKOS_HEAVY_LOADAVG_CMD: path.join(fixtureDir, 'load-average'),
      },
    });
    expect(result.status, result.stderr || result.stdout).toBe(0);

    return readFileSync(capturePath, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as TurboInvocation);
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true });
  }
}

describe('local turbo --affected gates pin their diff base', () => {
  it('finds the call sites at all', () => {
    // Without this, every assertion below passes vacuously the day someone
    // renames a hook or the scanner stops matching — the exact way a guard
    // dies quietly. TWO known sites today: `pnpm check verify` and
    // `pnpm check preopen`'s typecheck and lint step (DOR-4728). The
    // pre-commit lint left the list in DOR-5629: it lints the staged files
    // with ESLint and runs no turbo (scripts/__tests__/local-gate-shape.test.ts).
    // There were four until DOR-2160 removed the pre-push `tests` command,
    // whose measured runs either proved nothing or could not finish, and three
    // until pre-commit typecheck left the hook (ci/ledger/260919-175506-*),
    // re-checking the same change about eight times per PR while CI typechecks
    // it anyway. The site list shrinking is the expected consequence of both,
    // and this line is where a new one appearing gets noticed.
    const sites = affectedCommands([
      ...lefthookCommands(lefthookText),
      ...rootScripts(packageText),
    ]);
    expect(sites.map((s) => s.label).sort()).toEqual([
      'package.json scripts.check:preopen:turbo',
      'package.json scripts.check:verify:turbo',
    ]);
  });

  it.each([
    ['lefthook.yml', () => lefthookCommands(lefthookText)],
    ['package.json', () => rootScripts(packageText)],
  ])('every --affected command in %s pins TURBO_SCM_BASE', (_file, load) => {
    for (const command of affectedCommands(load())) {
      expect(
        pinsBase(command.text),
        `${command.label} runs turbo --affected without pinning TURBO_SCM_BASE to origin/main — see DOR-833 / DOR-1717`
      ).toBe(true);
    }
  });

  it('resolves the base to origin/main, with a fallback for a clone that has no origin', () => {
    for (const command of affectedCommands([
      ...lefthookCommands(lefthookText),
      ...rootScripts(packageText),
    ])) {
      expect(command.text, command.label).toContain(
        'TURBO_SCM_BASE="$(git rev-parse --verify --quiet origin/main || echo main)"'
      );
    }
  });

  // The three assertions above are only worth their lines if they can fail.
  // These pin the checker against the exact mutants that would otherwise slip
  // past: the pre-DOR-1717 command, a pin placed after the flag it is supposed
  // to govern, and a pin naming the local ref the whole fix exists to avoid.
  it('rejects the unpinned command shapes it exists to catch', () => {
    expect(pinsBase('VITEST_RETRY=2 pnpm exec dotenv -- turbo test --affected -- --run')).toBe(
      false
    );
    expect(pinsBase('turbo lint --affected; TURBO_SCM_BASE=origin/main')).toBe(false);
    expect(pinsBase('TURBO_SCM_BASE=origin/main pnpm exec turbo lint --affected')).toBe(true);
  });

  it('reads block scalars, not just inline commands', () => {
    // Every lefthook command is a `run: |` block — it has to be, because the
    // time-wrap occupies the first line of each one — so a scanner that only
    // handled inline `run:` values would silently drop every site in the file
    // and report that nothing needs a pin.
    const lint = lefthookCommands(lefthookText).find(
      (c) => c.label === 'lefthook.yml pre-commit.lint'
    );
    expect(lint?.text).toContain('ci_steward_time_wrap pre-commit lint');
    expect(lint?.text).toContain('scripts/staged-lint-check.mjs {staged_files}');
  });

  it('runs verify tests through Turbo with the pre-push scheduling contract', () => {
    expect(captureVerifyTurboInvocations()).toEqual([
      {
        args: ['run', 'typecheck', 'lint', '--affected', '--summarize'],
        base: 'test-origin-main',
      },
      {
        args: ['run', 'test', '--affected', '--summarize', '--concurrency=1', '--', '--run'],
        base: 'test-origin-main',
      },
    ]);
  });

  it('runs the preopen typecheck and lint through Turbo on the same pinned base', () => {
    expect(captureVerifyTurboInvocations('check:preopen:turbo')).toEqual([
      {
        args: ['run', 'typecheck', 'lint', '--affected', '--summarize'],
        base: 'test-origin-main',
      },
    ]);
  });
});
