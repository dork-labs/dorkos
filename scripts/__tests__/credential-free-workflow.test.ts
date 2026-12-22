/**
 * Drift guard for `.github/workflows/credential-free-build.yml` (DOR-2081).
 *
 * That workflow is the only proof this repo has that it clones, builds, tests
 * and runs with no hosted-side credentials — the promise the open-source app
 * makes and the one the hosted-side programme is gated on. Two ways of breaking
 * it are completely silent, and neither is caught by anything else in CI:
 *
 *  1. **Losing a trigger.** A required status check whose workflow has no
 *     `merge_group:` trigger never reports inside the merge queue, so every
 *     pull request waits for it until `check_response_timeout_minutes` expires
 *     — the queue stalls rather than going red. Losing `pull_request:` is the
 *     mirror image: GitHub refuses to enqueue a PR whose required check never
 *     succeeded on the PR itself (measured on PR #1246, which sat armed, green
 *     and unqueueable for 15 hours). Either edit leaves a perfectly valid
 *     workflow file that keeps passing on the event it still has.
 *
 *  2. **Running a command outside the scrub.** The job's whole content is
 *     "these commands, in an environment with the hosted-side variables
 *     removed". Drop the `scripts/run-credential-free.sh` prefix from one step
 *     and that step runs in the ambient environment: nothing fails, the check
 *     stays green, and it silently stops being a credential-free build. On a
 *     runner with no secrets wired in, the two are indistinguishable from the
 *     log — which is exactly why it has to be asserted from the file.
 *
 *  3. **Letting the ceiling drift past the queue's own window.** A ceiling
 *     above the queue's `check_response_timeout_minutes` stalls every PR for
 *     the whole window instead of going red. It is a one-character edit that
 *     changes no output until the day a run hangs, so it is pinned below.
 *
 *  4. **Losing the ground the unit suites stand on.** This job no longer runs
 *     the unit suites (ledger 260919-175501): test.yml runs them, on runners
 *     where no hosted-side variable is set. That is true only while test.yml
 *     sets none and reads no secret, so that is pinned too. If it ever has to
 *     change, the unit suites belong back under the scrub, here or there.
 *
 * Same shape of guard, for the same reason, as `vitest-flake-reporter.test.ts`
 * beside it: a flag or a trigger whose absence changes no output has to be
 * pinned by a test, because nothing else will ever notice. It reads the
 * workflow as text rather than parsing YAML — this directory has no YAML
 * dependency, the assertions are about the presence of specific lines, and a
 * parser would add a dependency to check less.
 *
 * `.github/workflows/credential-free-build.yml` is in the scope list that
 * starts scripts-test.yml's `harness` job (scripts/scripts-test-scope.sh), so
 * the one PR shape these regressions take — an edit to that workflow alone —
 * triggers the job that runs this file.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');
const WORKFLOW_REL = '.github/workflows/credential-free-build.yml';
const SCRUB_REL = 'scripts/run-credential-free.sh';

const TEST_WORKFLOW_REL = '.github/workflows/test.yml';
const BROWSER_WORKFLOW_REL = '.github/workflows/browser-test.yml';
const APP_FRAME_WORKFLOW_REL = '.github/workflows/check-app-frame-browser.yml';
const HARNESS_WINDOWS_WORKFLOW_REL = '.github/workflows/check-harness-windows.yml';
const WORKFLOWS_DIR_REL = '.github/workflows';

const workflowFile = readFileSync(path.join(repoRoot, WORKFLOW_REL), 'utf8');
// The pins below are about the build job. Since DOR-5130 the file also holds a
// small `attest` job for the merge queue, which needs a GitHub token to read the
// PR's check runs and so must NOT run through the scrub; it is pinned by
// scripts/test-attest-pr-check.sh and the census. Triggers are read from the
// whole file (`onBlock` below), everything else from the build job only.
const BUILD_JOB_START = workflowFile.indexOf('\n  credential-free-build:\n');
const workflow = BUILD_JOB_START === -1 ? workflowFile : workflowFile.slice(BUILD_JOB_START);

/**
 * The scrub's variable-name patterns, read from `CLOUD_ENV_PATTERNS` in
 * scripts/run-credential-free.sh and turned into anchored regexes (`*` is the
 * only glob character the list uses).
 */
function scrubPatterns(): RegExp[] {
  const script = readFileSync(path.join(repoRoot, SCRUB_REL), 'utf8');
  const block = script.match(/^CLOUD_ENV_PATTERNS=\(\n([\s\S]*?)^\)/m)?.[1] ?? '';
  return [...block.matchAll(/'([^']+)'/g)].map(
    (m) => new RegExp(`^${(m[1] as string).replace(/\*/g, '.*')}$`)
  );
}

/**
 * Every `run:` command in the workflow, as single-line strings.
 *
 * Deliberately naive: each `run:` here is a one-liner, and the assertion below
 * is that they all start with the scrub. A multi-line `run: |` block would read
 * as a single entry whose first line is `|`, which fails this test rather than
 * passing it by accident — the safe direction, and a prompt to think about
 * whether a block script belongs in scripts/ with fixtures of its own.
 */
function runCommands(): string[] {
  return [...workflow.matchAll(/^\s*run:\s*(.+)$/gm)].map((m) => (m[1] as string).trim());
}

describe('credential-free-build workflow', () => {
  it('declares both the pull_request and merge_group triggers', () => {
    // Matched against the `on:` block specifically, so a `merge_group` word
    // appearing in the header prose cannot satisfy this.
    const onBlock = workflowFile.match(/^on:\n((?:[ \t]+.*\n|\n)*)/m)?.[1] ?? '';
    expect(
      onBlock,
      `${WORKFLOW_REL} has no parseable \`on:\` block — this guard cannot check its triggers.`
    ).not.toBe('');
    expect(
      /^\s+pull_request:/m.test(onBlock),
      `${WORKFLOW_REL} lost its \`pull_request:\` trigger. A required check that never ` +
        `succeeds ON the pull request keeps that PR out of the merge queue entirely (PR #1246).`
    ).toBe(true);
    expect(
      /^\s+merge_group:/m.test(onBlock),
      `${WORKFLOW_REL} lost its \`merge_group:\` trigger. A required check that never reports ` +
        `INSIDE the queue stalls the queue for an hour on every entry (contributing/ci.md).`
    ).toBe(true);
    // Having both triggers is not enough, and this is the half a "did it
    // declare merge_group?" check misses: a workflow SKIPPED by a path filter
    // reports NOTHING — not success — so the required context never arrives and
    // the queue waits it out, which is the same stall by another route. The
    // scope decision belongs inside the job, as a step `if:`, where a skipped
    // step still leaves the context reported (check-site-build.yml's header).
    expect(
      /^\s+paths(-ignore)?:/m.test(onBlock),
      `${WORKFLOW_REL} gained a workflow-level \`paths:\` filter. A path-filtered workflow ` +
        `reports nothing at all rather than success, so the check never arrives and the merge ` +
        `queue waits for it. Scope inside the job with a step \`if:\` instead.`
    ).toBe(false);
  });

  it('runs every command through the credential-free scrub', () => {
    const commands = runCommands();
    // An exact count, not a lower bound: the number is knowable, and a bound
    // would let three scrubbed steps be deleted while this assertion stayed
    // green. Change it deliberately when you add or remove a step.
    expect(
      commands.length,
      `${WORKFLOW_REL} has ${commands.length} \`run:\` steps, expected 10. If you added or ` +
        `removed one on purpose, update this number; if you did not, a step went missing.`
    ).toBe(10);
    const unscrubbed = commands.filter((c) => !c.startsWith(`bash ${SCRUB_REL}`));
    expect(
      unscrubbed,
      `${unscrubbed.length} step(s) in ${WORKFLOW_REL} do not run through \`bash ${SCRUB_REL}\`: ` +
        `${unscrubbed.join(' | ')}. Each one runs in the ambient environment, so the check ` +
        `keeps passing while it silently stops proving anything about an unset variable.`
    ).toEqual([]);
  });

  it('runs the build step at most two tasks at a time (DOR-4813)', () => {
    // Four of this repo's biggest compilers at once outgrew the runner's 16 GB
    // and killed it mid-build (ledger 261123-005727 has the measurements). A
    // bump back to 4 is a one-character edit that stays green until the day an
    // affected set reaches the server, the CLI and desktop together.
    const build = runCommands().find((c) => /\bturbo build typecheck lint\b/.test(c));
    expect(build, `${WORKFLOW_REL} has no turbo build/typecheck/lint step`).toBeDefined();
    const concurrency = Number(build?.match(/--concurrency=(\d+)/)?.[1] ?? NaN);
    expect(
      concurrency,
      `the build step in ${WORKFLOW_REL} runs --concurrency=${concurrency}. Above 2, the server, ` +
        `CLI and desktop compilers can run at once and exhaust the runner's memory. Raise it only ` +
        `with the memory watch's peaks in hand, and update ledger 261123-005727.`
    ).toBeLessThanOrEqual(2);
  });

  it('reports the runner memory last, on every run, red or green (DOR-4813)', () => {
    // The memory watch is the proof of what killed a run, so it has to run when
    // the build fails (`always()`), and after everything else, so its peak covers
    // the whole job. Its start must come before the build step it measures.
    const commands = runCommands();
    const start = commands.findIndex((c) => /ci-memory-watch\.sh start$/.test(c));
    const build = commands.findIndex((c) => /\bturbo build typecheck lint\b/.test(c));
    expect(start, `${WORKFLOW_REL} never starts scripts/ci-memory-watch.sh`).toBeGreaterThan(-1);
    expect(start, 'the memory watch starts after the build step it measures').toBeLessThan(build);
    expect(commands.at(-1), `the last step of ${WORKFLOW_REL} must be the memory report`).toMatch(
      /ci-memory-watch\.sh report$/
    );
    const reportStep = workflow.match(
      /^\s+- name: [^\n]*\n\s+if: ([^\n]*)\n\s+run: .*ci-memory-watch\.sh report$/m
    );
    expect(
      reportStep?.[1]?.trim(),
      `the memory report in ${WORKFLOW_REL} must run with \`if: always()\`, or a killed build ` +
        `leaves no proof behind`
    ).toBe('always()');
  });

  // Both probes are this job's unique coverage: nothing else in CI starts the
  // server without credentials (credential-free-smoke.sh), or runs the built
  // CLI's `config set` and checks its import for crypto.getHashes()
  // (cli-bundle-smoke.mjs, DOR-5735). A future cost trim that gates either to
  // `merge_group` would leave the pull-request leg without it. A step is
  // identified by the script it runs; its `if:` would sit on the line above it,
  // so an unconditional step is one whose preceding line is its own `name:`.
  it.each([
    ['boot probe', 'credential-free-smoke\\.sh'],
    ['built-CLI probe', 'cli-bundle-smoke\\.mjs'],
  ])('runs the %s on both events, not only in the queue', (probe, script) => {
    const probeStep = workflow.match(
      new RegExp(`^\\s+- name: [^\\n]*\\n(?:\\s+if: [^\\n]*\\n)?\\s+run: .*${script}.*$`, 'm')
    );
    expect(probeStep, `${WORKFLOW_REL} no longer runs the ${probe} (${script}).`).not.toBeNull();
    expect(
      /\n\s+if: /.test(probeStep?.[0] ?? ''),
      `the ${probe} step in ${WORKFLOW_REL} gained an \`if:\` condition. It must run on both ` +
        `\`pull_request\` and \`merge_group\`, or the author's own PR loses that signal.`
    ).toBe(false);
  });

  // A queue run that can be cancelled by a newer one is the stall this whole
  // workflow's header argues against, wearing a different hat: the context
  // never arrives, so the queue waits out `check_response_timeout_minutes`
  // instead of going red. Today two queue runs cannot share the group at all
  // (the `gh-readonly-queue/main/pr-<n>-<sha>` ref is unique per batch), but
  // that is a property of GitHub's ref naming, not of this file, and the line
  // that makes it safe HERE is the event-conditional `cancel-in-progress`.
  // Flatten that to a bare `true` — the obvious "simplification" — and every
  // one of those properties goes at once, silently, on a workflow that still
  // passes.
  it('keeps a job ceiling that is under the merge queue`s own check window', () => {
    // The queue's `check_response_timeout_minutes` is 120, read off the live
    // branch ruleset. A job permitted to outlive it does not go red — it holds
    // every PR behind it for the full window, which is strictly worse than
    // failing. The lower bound keeps a cold, whole-monorepo build+typecheck+lint
    // (estimated near 16 minutes on a runner, plus the CLI build and the boot
    // probe) well inside the ceiling, so a hang goes red and a slow run does not.
    // There is exactly one uncommented `timeout-minutes:` in this workflow and
    // it is the job's. Asserting the count keeps that true: a step-level
    // timeout added above the job key would otherwise silently retarget this.
    const all = [...workflow.matchAll(/^\s*timeout-minutes:\s*(\d+)\s*$/gm)];
    expect(
      all.length,
      `${WORKFLOW_REL} declares ${all.length} \`timeout-minutes\` keys; this pin assumes exactly one, the job's.`
    ).toBe(1);
    const declared = all[0]?.[1];

    expect(
      declared,
      `${WORKFLOW_REL} declares no job-level \`timeout-minutes\` — an untimed job can stall the queue.`
    ).toBeDefined();
    // The floor is about twice that estimate; the roof is the queue's window.
    expect(Number(declared)).toBeGreaterThanOrEqual(30);
    expect(Number(declared)).toBeLessThan(120);
  });

  it('does not re-run the unit suites, and test.yml runs them with no hosted variable', () => {
    // The unit suites run in test.yml's `test-shard`, which in the queue
    // retries once, names every retried test and applies the quarantine lane.
    // A second, unprotected copy here only re-ran the same suites in the same
    // environment and ejected queue builds on flakes the shards had absorbed
    // (ledger 260919-175501). This keeps it from coming back by accident.
    const testSteps = runCommands().filter((c) => /\bturbo\b.*\btest\b/.test(c));
    expect(
      testSteps,
      `${WORKFLOW_REL} runs the unit suites again (${testSteps.join(' | ')}). test.yml ` +
        `already runs them; see "WHY THE UNIT SUITES ARE NOT RUN HERE" in its header.`
    ).toEqual([]);

    // What makes that safe: test.yml's runners have no hosted-side variable,
    // because the workflow sets none and reads no secret. A `secrets.` or
    // `vars.` line, or an `env:` key from the scrub's list, would let a unit
    // test pass only because a hosted credential was present, and nothing
    // would say so. The patterns come from the scrub script itself, so the
    // two lists cannot drift apart.
    const testWorkflow = readFileSync(path.join(repoRoot, TEST_WORKFLOW_REL), 'utf8');
    // The one exemption: the queue-only runner label (ledger 261031-090000).
    // It picks a machine and never reaches a step's environment, and
    // merge-group-runner-label.test.ts pins its exact form.
    const QUEUE_ONLY_RUNS_ON =
      /^\s+runs-on: \$\{\{ github\.event_name == 'merge_group' && vars\.RUNNER_LABEL \|\| 'ubuntu-latest' \}\}\s*$/;
    const code = testWorkflow
      .split('\n')
      .filter((line) => !/^\s*#/.test(line) && !QUEUE_ONLY_RUNS_ON.test(line))
      .join('\n');
    const secretRefs = [...code.matchAll(/\b(?:secrets|vars)\.[A-Za-z0-9_]+/g)].map((m) => m[0]);
    expect(
      secretRefs,
      `${TEST_WORKFLOW_REL} now reads ${secretRefs.join(', ')}. The unit suites no longer run ` +
        `under the credential-free scrub, so they are credential-free only while test.yml ` +
        `reads no secret. Put the suites back under scripts/run-credential-free.sh first.`
    ).toEqual([]);
    const patterns = scrubPatterns();
    expect(patterns.length, `could not read the scrub patterns from ${SCRUB_REL}.`).toBeGreaterThan(
      5
    );
    const envKeys = [...code.matchAll(/^\s+([A-Z][A-Z0-9_]*):/gm)].map((m) => m[1] as string);
    const hosted = envKeys.filter((name) => patterns.some((re) => re.test(name)));
    expect(
      hosted,
      `${TEST_WORKFLOW_REL} sets hosted-side variable(s) ${hosted.join(', ')}. The unit suites ` +
        `run there without the credential-free scrub, so this would let a test depend on one.`
    ).toEqual([]);
  });

  it('never cancels a merge-group run in progress', () => {
    const block = workflowFile.match(/^concurrency:\n((?:[ \t]+.*\n)+)/m)?.[1] ?? '';
    expect(
      block,
      `${WORKFLOW_REL} has no parseable \`concurrency:\` block — this guard cannot check it.`
    ).not.toBe('');
    const cancel = block.match(/^\s+cancel-in-progress:\s*(.+)$/m)?.[1]?.trim() ?? '';
    expect(
      cancel.replace(/\s+/g, ' '),
      `${WORKFLOW_REL} set \`cancel-in-progress: ${cancel}\`. It must stay conditional on the ` +
        `event: a cancelled merge-group run never reports \`credential-free-build\` inside the ` +
        `queue, and an unreported check is a stall rather than a red.`
    ).toBe("${{ github.event_name == 'pull_request' }}");
  });

  // This job keeps NO cross-run turbo cache (ledger 261117-141554). It used
  // to save `.turbo/cache` on `pull_request` only, under the PR's merge ref:
  // a scope only that PR's later pushes can read, since the workflow has no
  // run on `main` to save one every ref could restore. At about 14:20Z on
  // 2026-11-17, 13 of those entries across 10 PRs held 4.3 GB of the 10 GB
  // budget and helped evict main's `turbo-test-builds-*` entry, which every
  // queue shard reads. Putting the save back leaves a green workflow and an
  // evicted build cache, so it is pinned here, whatever the key or the path's
  // spelling: any turbo-path save must be main-only.
  it('saves no turbo cache of its own except on refs/heads/main', () => {
    // Comments name the removed key on purpose; only code lines count.
    const code = workflow
      .split('\n')
      .filter((line) => !/^\s*#/.test(line))
      .join('\n');
    // A save is `actions/cache/save`, or the combined `actions/cache`, which
    // saves in its post step. A turbo one is any step naming `.turbo` (in a
    // path of any spelling, one line or a `|` block) or a `turbo` key.
    const turboSaves = code
      .split(/\n(?= {6}- )/)
      .filter((step) => /uses: actions\/cache(?:\/save)?@/.test(step))
      .filter((step) => /\.turbo\b/.test(step) || /^\s+key:\s*['"]?turbo/m.test(step));
    for (const step of turboSaves) {
      // The step's own `if:`, folded continuation lines included.
      const condition = step.match(/^ {8}if:(.*(?:\n {10,}.*)*)/m)?.[1] ?? '';
      expect(
        condition.includes("github.ref == 'refs/heads/main'") && !condition.includes('||'),
        `${WORKFLOW_REL} saves a turbo cache in a step that is not limited to ` +
          `\`refs/heads/main\` (its \`if:\` is ${JSON.stringify(condition.trim())}). Saved on ` +
          `any other ref, it lands where no other ref can read it.\n${step}`
      ).toBe(true);
    }
  });

  // setup-node's `cache: pnpm` shares one store per lockfile across every Linux
  // job, whatever image built it. node-pty compiles at install on linux-x64, so
  // a store saved on ubuntu-26.04 kills the boot probe on a 24.04 runner
  // (2026-10-30, ledger 261031-012000). test.yml's server suite and the
  // browser suite load node-pty the same way, so they carry the same store.
  // test.yml installs in three jobs that key it: community-pg, test-shard and
  // test-binary (DOR-4190).
  // browser-test.yml installs in three jobs: browser-smoke, browser-shard and
  // first-run (copy-spec-drift moved into typecheck, DOR-4937). check-app-frame-browser.yml and the Windows
  // check-harness-windows.yml install in one each, and so does every job that used
  // setup-node's `cache: pnpm` on a pull request or merge group until ledger
  // 261117-141554 (check-evals.yml has two).
  //
  // The image is read in a step, never as `${{ env.ImageOS }}`: the `env`
  // context only holds variables a workflow sets, not the runner's own, so that
  // form was always empty and the key read `pnpm-store-Linux--X64-…` on every
  // image (ledger 261031-071000).
  //
  // Each install restores the store and only `refs/heads/main` saves it
  // (DOR-4537, ledger 261116-114104): a plain `actions/cache` saved a 735 MB
  // copy under every queue ref and PR merge ref, scopes nothing else can read,
  // and that pushed the repo past its 10 GB cache budget. So the key appears
  // once in each install's restore and once in each save. A workflow that
  // never runs on `main` by itself (site-build, docs-openapi-check,
  // desktop-renderer) restores only: a save there could never run. A save in
  // a job whose install is itself conditional carries that condition first,
  // joined by `&&`, so it can only narrow the main-only rule.
  it('keys the pnpm store on the runner image, in every workflow that installs', () => {
    const STORE_KEY =
      "key: pnpm-store-${{ runner.os }}-${{ steps.pnpm-store.outputs.image }}-${{ runner.arch }}-${{ hashFiles('pnpm-lock.yaml') }}";
    const READ_IMAGE =
      'echo "image=${ImageOS:?ImageOS is not set on this runner}" >> "$GITHUB_OUTPUT"';
    // An optional `<condition> && ` prefix with no `||` in it, then the
    // main-only rule as the last two terms.
    const SAVE_IF =
      /^ {8}if: \$\{\{ (?:[^|\n]+ && )?github\.ref == 'refs\/heads\/main' && steps\.pnpm-store-restore\.outputs\.cache-hit != 'true' \}\}$/m;
    // [workflow, installs (each with one restore), main-only saves]
    for (const [rel, installs, saveCount] of [
      [WORKFLOW_REL, 1, 1],
      [TEST_WORKFLOW_REL, 3, 3],
      [BROWSER_WORKFLOW_REL, 3, 3],
      [APP_FRAME_WORKFLOW_REL, 1, 1],
      [HARNESS_WINDOWS_WORKFLOW_REL, 1, 1],
      ['.github/workflows/cli-smoke-test.yml', 1, 1],
      ['.github/workflows/db-check.yml', 1, 1],
      ['.github/workflows/desktop-renderer.yml', 1, 0],
      ['.github/workflows/desktop-smoke.yml', 1, 1],
      ['.github/workflows/docs-openapi-check.yml', 1, 0],
      ['.github/workflows/check-evals.yml', 2, 2],
      ['.github/workflows/lint.yml', 1, 1],
      ['.github/workflows/scripts-test.yml', 1, 1],
      ['.github/workflows/check-site-build.yml', 1, 0],
      ['.github/workflows/typecheck.yml', 2, 1],
    ] as const) {
      const text = readFileSync(path.join(repoRoot, rel), 'utf8');
      expect(
        /^\s+cache:\s*pnpm\s*$/m.test(text),
        `${rel} uses setup-node's \`cache: pnpm\` again. That store is shared across ` +
          `runner images, and node-pty's compiled pty.node does not load across them.`
      ).toBe(false);
      // Comments name the bad form on purpose; only code lines count.
      const code = text
        .split('\n')
        .filter((line) => !/^\s*#/.test(line))
        .join('\n');
      expect(
        /\$\{\{\s*env\.ImageOS\s*\}\}/.test(code),
        `${rel} reads \`\${{ env.ImageOS }}\`, which is always empty: the \`env\` context ` +
          `never sees the runner's own variables. Read \`$ImageOS\` in a step instead.`
      ).toBe(false);
      expect(
        text.split(STORE_KEY).length - 1,
        `${rel} should key its pnpm store on the image its \`pnpm-store\` step read, in ` +
          `its ${installs} restore(s) and ${saveCount} save(s).`
      ).toBe(installs + saveCount);
      // Every step carrying the store key is a restore or a main-only save;
      // a plain `actions/cache` would save under queue and PR refs again.
      const storeSteps = code.split(/\n(?= {6}- )/).filter((step) => step.includes(STORE_KEY));
      const restores = storeSteps.filter((s) => /uses: actions\/cache\/restore@/.test(s));
      const saves = storeSteps.filter((s) => /uses: actions\/cache\/save@/.test(s));
      expect(
        [restores.length, saves.length, storeSteps.length],
        `${rel} should restore its pnpm store with actions/cache/restore once per install ` +
          `(${installs}) and save it with actions/cache/save ${saveCount} time(s), and nothing ` +
          `else may carry the key.`
      ).toEqual([installs, saveCount, installs + saveCount]);
      for (const step of saves) {
        expect(
          step,
          `a pnpm store save in ${rel} must run only on refs/heads/main: a queue ref's or a ` +
            `PR merge ref's cache scope is unreadable by any other ref (DOR-4537).`
        ).toMatch(SAVE_IF);
      }
      expect(
        text.split(READ_IMAGE).length - 1,
        `${rel} should read \`$ImageOS\` in each of its ${installs} \`pnpm-store\` step(s), ` +
          `and fail when it is unset rather than key on an empty string.`
      ).toBe(installs);
    }
  });

  // setup-node's `cache: pnpm` saves the store in a post step on ANY ref whose
  // restore missed, PR merge refs included, and only that PR can read it back
  // (ledger 261117-141554). So no workflow a pull request or the merge queue
  // runs may use it, including one added later; a schedule- or dispatch-only
  // workflow runs on `main` and may.
  it('uses no setup-node `cache: pnpm` in a workflow pull requests or the queue run', () => {
    const offenders = readdirSync(path.join(repoRoot, WORKFLOWS_DIR_REL))
      .filter((name) => /\.ya?ml$/.test(name))
      .filter((name) => {
        const text = readFileSync(path.join(repoRoot, WORKFLOWS_DIR_REL, name), 'utf8');
        const code = text
          .split('\n')
          .filter((line) => !/^\s*#/.test(line))
          .join('\n');
        const on = code.match(/^on:(.*\n(?:[ \t]+.*\n|\n)*)/m)?.[1] ?? '';
        const prOrQueue = /\b(?:pull_request|merge_group)\b/.test(on);
        return prOrQueue && /^\s+cache:\s*pnpm\s*$/m.test(code);
      });
    expect(
      offenders,
      `these workflows run on pull_request or merge_group and use setup-node's ` +
        `\`cache: pnpm\`, which saves a store under PR refs nothing else can read: ` +
        `${offenders.join(', ')}. Restore with actions/cache/restore and save only on ` +
        `refs/heads/main, as test.yml's test-shard does (DOR-4537).`
    ).toEqual([]);
  });
});
