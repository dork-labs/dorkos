/**
 * Drift guard: what the local hooks are allowed to be (DOR-2160).
 *
 * This replaces `pre-push-gate-bounded.test.ts`, which guarded a pre-push test
 * sweep and the watchdog that bounded it. Both are gone, and the decision that
 * removed them is the thing now worth guarding, because it is the kind of
 * decision a later session undoes in one well-meaning line.
 *
 * WHAT WAS MEASURED, so the guard carries its own reason. 49 pre-push runs on
 * the operator machine over 2026-09-19/20, from the time-wrap's own records:
 *
 *   58 `tests` command runs finished in under 50 seconds — pushes whose
 *      affected set was empty or trivial, where the gate proved nothing.
 *   10 ran over 579 seconds, the worst 2604, and 2 were killed outright.
 *   NOTHING IN BETWEEN. Not one run landed between 50 s and 579 s.
 *
 * A cliff, not a slope. Any budget you put on that gate lands in the empty
 * middle: it returns no verdict on a single push that had real work to do,
 * while charging the budget to every one of them. So the gate left the push
 * path. Push runs formatting, fragment validity, file-size and ledger coverage
 * checks. These catch deterministic CI failures locally without running suites.
 * The merge queue is the test gate.
 *
 * FOUR REGRESSIONS, all silent:
 *
 *   * A test command comes back to `pre-push`. Everything still passes, just
 *     slower, and the machine goes back to load 500. `ci/**` and `lefthook.yml`
 *     are both ledger-covered paths, so restoring it legitimately means writing
 *     an entry that argues against the numbers above; this test is what makes
 *     that argument happen instead of being skipped.
 *
 *   * Typecheck comes back to `pre-commit`. It left on 2026-09-24
 *     (ci/ledger/260919-175506-*): in the week before, 838 runs cost 12.9
 *     hours, p90 139 s, re-checking the same change about eight times per PR,
 *     while the required `typecheck` check already refuses every type error
 *     on the PR and in the queue. Bringing it back needs an entry that argues
 *     against those numbers, the same as the push gate.
 *
 *   * The heavy-run cap stops wrapping the commit gate. `bash lock.sh; node
 *     lint` looks almost exactly like `bash lock.sh node lint` and caps
 *     nothing at all, and nothing anywhere goes red for the difference.
 *
 *   * The commit lint widens past the staged files again (DOR-5629). It ran
 *     `turbo lint --affected` until Dec 2026: every changed package and its
 *     dependents, a p90 of 96-203 s and ESLint processes of 1-3.6 GB, on
 *     about 300 commits a day. The required `lint` check lints every package.
 *
 * WHY A VITEST TEST RATHER THAN A SHELL FIXTURE — the same reasoning its
 * neighbours give: `scripts/vitest.config.ts` globs every `*.test.ts` under a
 * `__tests__` directory, and that run is the last link of `test:scripts` (what
 * `pnpm check verify` runs) and the final `harness` step of `scripts-test.yml`, so
 * this file registers itself in both with no wiring. `lefthook.yml` is already
 * inside that workflow's path filters.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');
const lefthookText = readFileSync(path.join(repoRoot, 'lefthook.yml'), 'utf8');

/** The machine-wide cap the heavy commit gate runs under. */
const LOCK_REL = 'scripts/heavy-run-lock.sh';

/** The commit lint (DOR-5629): ESLint on the staged files, per package. */
const LINT_REL = 'scripts/staged-lint-check.mjs';

/** The lint, as an argument of the lock on one command line. */
const NESTED_LINT = new RegExp(
  `bash ${LOCK_REL}[^\\n;&|]*\\bnode ${LINT_REL.replace('.', '\\.')}\\b`
);

/**
 * One top-level hook's body, from its key to the next one at column 0.
 *
 * A small scanner rather than a YAML dependency, for the reason its neighbours
 * give: `scripts/` has no package.json and the `fixtures` job runs without a
 * `pnpm install`, so nothing here may import outside node's stdlib.
 */
function hookBlock(yaml: string, hook: string): string {
  const lines = yaml.split('\n');
  const start = lines.findIndex((l) => l === `${hook}:`);
  if (start === -1) return '';
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^[A-Za-z]/.test(lines[i] as string)) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
}

/**
 * A hook's block with its comment lines removed.
 *
 * Every assertion about what a hook RUNS has to read this rather than the raw
 * block. The comments in `lefthook.yml` quote the commands they are explaining
 * — the `pre-push` block argues at length about the `turbo test` command it no
 * longer has — so a search over the raw text finds the prose and answers a
 * question about behaviour with a fact about paragraphs. That is not
 * hypothetical: it is how the previous version of this guard went vacuous.
 */
const codeOf = (block: string) =>
  block
    .split('\n')
    .filter((l) => !/^\s*#/.test(l))
    .join('\n');

const prePush = codeOf(hookBlock(lefthookText, 'pre-push'));
const preCommit = codeOf(hookBlock(lefthookText, 'pre-commit'));

describe('a push runs two fast checks and nothing else', () => {
  it('finds both hooks at all', () => {
    // Without this, every assertion below passes vacuously the day a hook is
    // renamed or the scanner stops matching.
    expect(prePush).not.toBe('');
    expect(preCommit).not.toBe('');
    expect(prePush).toContain('scripts/pre-push-format-check.sh');
  });

  it('runs the changelog fragment check, from a script that is there', () => {
    // It front-runs the required `fragment-present` check. A path typo would
    // fail every push with a message about fragments it never checked.
    const rel = 'scripts/pre-push-fragment-check.sh';
    expect(prePush).toContain(rel);
    expect(existsSync(path.join(repoRoot, rel))).toBe(true);
  });

  it('runs no test suite at push time', () => {
    for (const forbidden of ['turbo test', 'vitest', 'pnpm test']) {
      expect(
        prePush.includes(forbidden),
        `lefthook.yml's pre-push hook runs \`${forbidden}\` again. On this machine that ` +
          'command either proved nothing (58 of 68 runs finished under 50s, with an empty ' +
          'affected set) or could not finish (10 runs over 579s, worst 2604s, 2 killed) — ' +
          'there was nothing in between, so no budget on it returns a verdict. The merge ' +
          'queue is the test gate. Restoring this needs a ledger entry that argues against ' +
          'those numbers (DOR-2160, ci/ledger/260919-175505-*).'
      ).toBe(false);
    }
  });

  it('leaves no reference to the watchdog it no longer needs', () => {
    // The watchdog bounded the test sweep and was deleted with it. A lefthook
    // command naming a script that is not there fails every push with a
    // message about tests that never ran.
    expect(prePush).not.toContain('pre-push-watchdog');
    expect(existsSync(path.join(repoRoot, 'scripts/pre-push-watchdog.sh'))).toBe(false);
  });
});

describe('a commit does not typecheck', () => {
  it('runs no typecheck at commit time', () => {
    // Read from the comment-stripped block: the header explains why typecheck
    // left, and prose naming the command must not count as running it.
    expect(
      /\btypecheck\b/.test(preCommit),
      "lefthook.yml's pre-commit hook runs typecheck again. It left on 2026-09-24: " +
        '838 runs in a week cost 12.9 hours (p90 139 s) and re-checked the same change ' +
        'about eight times per PR, while the required `typecheck` check refuses every ' +
        'type error on the PR and in the queue. Restoring it needs a ledger entry that ' +
        'argues against those numbers (ci/ledger/260919-175506-*).'
    ).toBe(false);
  });
});

describe('the heavy commit gate runs under the machine-wide cap', () => {
  it('names a lock script that is actually there', () => {
    // A path typo fails closed in the worst way: `bash` exits non-zero on a
    // missing script, so every commit would be refused with a message about
    // lint that never ran.
    expect(existsSync(path.join(repoRoot, LOCK_REL))).toBe(true);
  });

  it('wraps the staged lint rather than running it beside the lock', () => {
    // ONE REGEX OVER ONE CONTINUED COMMAND LINE, deliberately. Separate
    // `indexOf` comparisons would be satisfied by `bash lock.sh; node lint` —
    // the lock running, exiting, and the lint running afterwards with no slot
    // held at all — which is the precise mutation that caps nothing while
    // looking right. `[^\n;&|]*` is what refuses it: the lint has to be
    // reachable from the lock invocation without a command separator.
    expect(
      NESTED_LINT.test(preCommit),
      `lefthook.yml's pre-commit \`lint\` command no longer runs ${LINT_REL} AS AN ARGUMENT to ` +
        `${LOCK_REL}. On Dec 2 two commit hooks running beside the heavy job grew swap by 4 GB.`
    ).toBe(true);
  });

  it('rejects the un-nested command shapes it exists to catch', () => {
    // The assertion above is only worth its lines if it can fail. These are the
    // exact mutants that would otherwise slip past: every one of them leaves a
    // lefthook.yml that mentions the lock, runs the gate, exits 0 and caps
    // nothing at all.
    const cmd = `node ${LINT_REL} {staged_files}`;
    expect(NESTED_LINT.test(`bash ${LOCK_REL} ${cmd}`)).toBe(true);
    expect(NESTED_LINT.test(`bash ${LOCK_REL}; ${cmd}`)).toBe(false);
    expect(NESTED_LINT.test(`bash ${LOCK_REL} && ${cmd}`)).toBe(false);
    expect(NESTED_LINT.test(`bash ${LOCK_REL} | ${cmd}`)).toBe(false);
    expect(NESTED_LINT.test(`bash ${LOCK_REL} true\n${cmd}`)).toBe(false);
    expect(NESTED_LINT.test(cmd)).toBe(false);
  });

  it('never kills by name or by process group (Hard Rule 7)', () => {
    // The lock removes directories and asks whether pids exist. Signalling a
    // process GROUP or a name would reach processes it never started — on this
    // machine, other agents' servers and the operator's own dev stack.
    const lockText = readFileSync(path.join(repoRoot, LOCK_REL), 'utf8');
    expect(lockText).not.toMatch(/\b(pkill|killall)\b/);
    expect(lockText).not.toMatch(/kill\s+(-\w+\s+)?--?\s*-\d/);
    expect(lockText).not.toMatch(/kill\s+(-\w+\s+)?"?-\$/);
  });
});

/**
 * One command's lines under a hook's `commands:`, from its 4-space key to the
 * next one, comments removed.
 */
function commandBlock(hookCode: string, name: string): string {
  const lines = hookCode.split('\n');
  const start = lines.findIndex((l) => l === `    ${name}:`);
  if (start === -1) return '';
  const end = lines.findIndex((l, i) => i > start && /^ {0,4}[A-Za-z]/.test(l));
  return lines.slice(start, end === -1 ? undefined : end).join('\n');
}

/** What a commit lint that reaches past the staged files would contain. */
const WIDENED = /\bturbo\b|--affected|\{all_files\}|\{files\}|\{push_files\}/;

describe('a commit lints the staged files and nothing else (DOR-5629)', () => {
  const lint = commandBlock(preCommit, 'lint');

  it('finds the command and a script that is there', () => {
    expect(lint).toContain('ci_steward_time_wrap pre-commit lint');
    expect(existsSync(path.join(repoRoot, LINT_REL))).toBe(true);
  });

  it("hands the script lefthook's staged files, filtered to lintable code", () => {
    expect(lint).toMatch(
      new RegExp(`node ${LINT_REL.replace('.', '\\.')} \\{staged_files\\}\\s*$`, 'm')
    );
    expect(lint).toContain("glob: '*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'");
  });

  it('runs no turbo and no affected sweep', () => {
    // The dependents are the cloud `lint` check's job, which lints every
    // package in full. A commit hook that walks them again is the 1-3.6 GB,
    // p90 96-203 s command this replaced.
    expect(
      WIDENED.test(lint),
      `lefthook.yml's pre-commit lint reaches past the staged files again:\n${lint}`
    ).toBe(false);
  });

  it('rejects the command shapes it exists to catch', () => {
    const widened = [
      'bash scripts/heavy-run-lock.sh pnpm exec turbo lint --affected',
      'bash scripts/heavy-run-lock.sh node scripts/staged-lint-check.mjs {all_files}',
    ];
    for (const text of widened) {
      expect(WIDENED.test(text)).toBe(true);
    }
  });
});

describe('the root heavy scripts take a host-wide slot (DOR-3274)', () => {
  const scripts = (
    JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    }
  ).scripts;
  // The same nesting rule as the lint gate: turbo must be an ARGUMENT of the
  // lock, with no command separator in between, or the slot is released before
  // the job starts.
  // `--tests` is a `--job` with a lower load bar (DOR-4646); the test sweeps use it.
  const wraps = (cmd: string, task: string) =>
    new RegExp(`bash ${LOCK_REL} --(job|tests)[^;&|]*\\bturbo (run )?${task}\\b`).test(cmd);

  it.each(['build', 'typecheck', 'test'])('`pnpm %s` runs turbo under the lock', (name) => {
    expect(
      wraps(scripts[name] ?? '', name),
      `package.json's \`${name}\` no longer runs turbo as an argument to ${LOCK_REL} --job (or --tests). ` +
        'Parallel full builds and typechecks from several agents panicked this host on 2026-10-24.'
    ).toBe(true);
  });

  it('`pnpm check verify` runs both of its turbo sweeps under the lock', () => {
    expect(wraps(scripts['check:verify:turbo'] ?? '', 'typecheck')).toBe(true);
    expect(wraps(scripts['check:verify:turbo'] ?? '', 'test')).toBe(true);
    expect(scripts['check:verify:turbo']).not.toMatch(/&& turbo run/);
  });

  it('`pnpm check preopen` runs its typecheck and lint sweep under the lock, and no test sweep', () => {
    const preopen = scripts['check:preopen:turbo'] ?? '';
    expect(wraps(preopen, 'typecheck')).toBe(true);
    expect(preopen).not.toMatch(/&& turbo run/);
    // The package tests are CI's at this level (DOR-4728); a test sweep here would be
    // the full gate under a lighter name.
    expect(preopen).not.toMatch(/\bturbo (run )?test\b/);
  });

  it('`pnpm heavy` is the lock in job mode, for anything else heavy', () => {
    expect(scripts.heavy).toBe(`bash ${LOCK_REL} --job`);
  });

  it('rejects a lock that runs beside turbo rather than around it', () => {
    expect(wraps(`bash ${LOCK_REL} --job dotenv -- turbo build`, 'build')).toBe(true);
    expect(wraps(`bash ${LOCK_REL} --job true && turbo build`, 'build')).toBe(false);
    expect(wraps(`bash ${LOCK_REL} dotenv -- turbo build`, 'build')).toBe(false);
    expect(wraps('dotenv -- turbo build', 'build')).toBe(false);
  });
});
