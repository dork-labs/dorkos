# CI Pipeline Guide

## Overview

This guide covers everything between an agent's edit and a change on `main`: the local hooks, the GitHub Actions checks, auto-merge, the merge queue, and how the pipeline itself changes. No person approves a merge into `main`, so the pipeline is the only gate. It is written for agents first: exact commands, exact paths, and the rules that stop twenty agents from making one incident twenty times worse.

Two reference files sit beside it: [ci-steward.md](ci-steward.md) (the canary, the ledger, the daily collector, verdicts, the census, the quarantine lane) and [load-gate.md](load-gate.md) (how heavy local runs take turns inside).

## Key Files

| Concept                               | Location                                                                                                                        |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Required checks (declared intent)     | `ci/required-checks.json`, mirrored into the generated block below                                                              |
| Every gate and what it is for         | `ci/gates.yaml`                                                                                                                 |
| Steward config, SLOs, metrics         | `ci/config.yaml`, `ci/slos.yaml`, `ci/metrics.yaml`, `ci/ratchets.yaml`                                                         |
| One ledger entry per pipeline change  | `ci/ledger/<YYMMDD-HHMMSS>-<slug>.md`, made with `pnpm ci:ledger-new --slug <slug>` (never a hand-typed id)                     |
| The engine                            | `packages/ci-steward` (`node packages/ci-steward/src/cli.ts --help`)                                                            |
| Local hooks                           | `lefthook.yml` (pre-commit, pre-push), `.claude/settings.json` (Claude Code hooks)                                              |
| Opening a PR                          | `scripts/open-pr.sh`; the `creating-pull-requests` skill and its `scripts/watch-prs.sh`                                         |
| PR-side merge gates                   | `not-held.yml`, `pr-gates.yml`, `release-window.yml`; queue door `queue-repeat-guard.yml`; lost reviews `review-redispatch.yml` |
| What one gate does, and how to fix it | `<gate script> --help` (`scripts/lib/gate-help.mjs`)                                                                            |
| Admin-merge guard                     | `.claude/hooks/merge-guard.mjs`, fixtures `scripts/test-merge-guard.sh`                                                         |
| The method for changing the pipeline  | `.agents/skills/stewarding-ci-pipeline/SKILL.md`; path rule `.claude/rules/ci-pipeline.md`                                      |
| Decisions                             | ADR `260728-112203` (merge queue), ADR `260919-174348` (autonomous merges), ADR `260919-174349` (hypotheses and verdicts)       |

## When to Use What

| Situation                                                                                                                             | Do this                                                               | Why                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| You changed a workflow, `lefthook.yml`, `turbo.json`, `.claude/settings.json`, a gate script, `ci/**` or `packages/ci-steward/src/**` | Add a ledger entry with a hypothesis in the same commit               | Every pipeline change is an experiment; the coverage step checks for it |
| You want a check to become required, or to stop requiring one                                                                         | Follow "Changing the required set" below                              | A required check that never reports deadlocks the queue                 |
| Your PR is behind `main`                                                                                                              | Nothing                                                               | The queue tests the combined tree; being behind blocks nothing          |
| A PR check failed and it is yours                                                                                                     | Fix and push                                                          |                                                                         |
| A PR check failed and it is not yours (red elsewhere, infra)                                                                          | Outside maintainers: `gh run rerun <run-id> --failed`, once           | One job, not a 20-job round                                             |
| Your PR was ejected from the queue for failed checks, first time                                                                      | Nothing: `queue-reentry.yml` re-queues the head once it is green      | Most ejections re-pass unchanged                                        |
| The same check ejected it twice on the same head                                                                                      | Read the log, fix, push; `queue-repeat-guard.yml` keeps that head out | It is a regression only the queue can see                               |
| The queue itself is broken or backed up                                                                                               | Do not push, rerun or re-queue                                        | Load is the problem                                                     |
| A run sits in `queued`                                                                                                                | Leave it. Never cancel a queued run and re-run it                     | Queued means waiting for a runner; a re-run goes to the back            |
| You are tempted to merge with admin rights                                                                                            | Don't                                                                 | Admin merges skip every required check                                  |

Dork Labs team agents: the team's `landing-prs` skill says who acts on a PR and when.

## How a change reaches `main`

```
EDIT     Claude Code hooks (.claude/settings.json): PreToolUse guards on every Bash call; eslint and an any-ban warning on every edit
TURN END prettier --write on changed files (Stop hook)
COMMIT   lefthook pre-commit: prettier, drizzle generate, dir-size, ESLint on the staged files. No typecheck
PUSH     lefthook pre-push: fast deterministic checks that each front-run a CI check (formatting, fragments, `pnpm ratchet --pre-push`, ledger coverage, CI still running on the last push). No tests
PR       about 14-20 Actions jobs; the required checks below must pass ON THE PR before it may enter the queue
AUTO     open-pr.sh turns on auto-merge at open; GitHub queues the PR once every required check (pr-gates: Security) is green
DOOR     queue-repeat-guard takes out a head that failed the same check twice
QUEUE    merge_group: the required checks re-run on main + everything ahead, building up to 5 PRs at a time and merging up to 10 per group (browser: the scoped @smoke shards)
MAIN     squash merge; then the full `test` sweep and the full browser suite (rolling runs), db-check, CLI smoke, scripts-test, desktop smoke
```

## Required checks

Ruleset 19893973 is the **only** protection on `main`. Every context is pinned to the GitHub Actions app (integration id 15368), so nothing else can post a status that satisfies it. No human approval is required.

<!-- The block below is generated from ci/required-checks.json and checked byte for byte
     by the CI Steward census; prettier would add blank lines inside it, hence the ignore. -->
<!-- prettier-ignore-start -->
<!-- ci-steward:required-checks:start -->
- `typecheck`
- `policy`
- `fragment-present`
- `no-fragment-under-skip-label`
- `version-outranks-base`
- `test`
- `browser-test`
- `lint`
- `credential-free-build`
- `db-check`
- `openapi-fresh`
- `fixtures`
- `not-held`
- `release-window`
- `pr-gates`
- `codex-sandbox-macos`
- `harness`
- Required workflow: dork-labs/dorkos, `.github/workflows/docs-openapi-check.yml` from `refs/heads/main` (organization rule; no bypass actors).
<!-- ci-steward:required-checks:end -->
<!-- prettier-ignore-end -->

`codex-sandbox-macos` and `harness` report on every PR and queue build but run their suites only when a scope script read from the base commit says the change can reach them (`scripts/codex-macos-scope.sh`, `scripts/scripts-test-scope.sh`). In the queue each skips when it already passed on the PR head, and each runs again on `main` after a merge in scope, where `ci-after-merge-alert.yml` reports a red to the author.

To ask the live repo which checks are required:

```bash
gh api repos/{owner}/{repo}/rules/branches/main \
  --jq '[.[] | select(.type=="required_status_checks") | .parameters.required_status_checks[].context]'
```

Queue settings: squash, `ALLGREEN`, build up to 5 at a time, merge at least 3 (after a 5-minute wait) and at most 10 per group, check timeout 120 minutes, strict status checks off. The ruleset has no bypass actors: nobody, admins included, pushes to `main` or skips the queue.

**Required workflows from main.** A named status check alone lets a PR replace its own workflow, so `pr-gates`, `not-held`, `release-window` and `docs-openapi-check.yml` are also required through organization "Require workflows to pass" rules sourced from `dork-labs/dorkos` at `refs/heads/main`. `ci/required-checks.json` lists them apart from named contexts; `pnpm ci:census --live` checks the live rules. GitHub runs a ruleset's copy of the workflow under another workflow id (`.github/scripts/required-workflow-runs.jq`), so find its runs by id, never by file.

**Security's merge gate is `pr-gates`, run from main.** It passes on Security's signed review marker, the cloud Security lens's passing `security-verdict` status, or Security's pre-open read where the cloud review cannot run. How the verdict's poster can move to a dedicated App: [The verdict App](../ci/security-verdict-app.md). `scripts/ci/gate-start-alarm.sh` names, each hour, any run that failed to start, any run stuck in the queue for an hour, and any gate that never ran on a fresh PR head (ledger `261208-120500`). When the head the previous hour flagged has since been replaced by one whose gates started, it says `healed:` instead, and exits 3 when heals are all it found (ledger `261212-190000`). A gate counts as run if any run of it exists on the head in any status but `startup_failure`, or, when the runs list lacks it, a GitHub Actions check-run does; a PR whose mergeability GitHub has not worked out yet is read again before it is judged. A head that seems to miss a gate is read again first, and a cut-off runs list exits 2 (ledgers `261222-150000`, `261222-170000`). It judges four PRs at a time with a 20 s deadline on each GitHub call (ledger `261223-050000`).

## Two gates: local and Actions

**The local hooks are a smell test. The queue is the guarantee.**

| when      | what                                                                                                                        |
| --------- | --------------------------------------------------------------------------------------------------------------------------- |
| at commit | prettier on staged files, Drizzle migrations, a directory-size check, and ESLint on the staged files                        |
| at push   | fast, deterministic checks only: the `pre-push:` block of `lefthook.yml` lists them, each gate's `--help` says what it does |
| at merge  | everything, on the real merged tree                                                                                         |

**Nothing at push claims to have tested anything.** Tests left `pre-push` (ledger `260919-175505`) and typecheck left `pre-commit` (ledger `260919-175506`) because the queue runs them on the real tree and the local runs either tested nothing or could not finish. The formatting, fragment and mid-run checks stay at push because each is fast, certain and front-runs a required check. The mid-run check refuses a push that would cancel `test` or `browser-test` still running on the previous head; `node scripts/pre-push-midrun-check.mjs --help` says how to push anyway.

**Local checks are optional debugging tools, never a step before opening a PR.** When the work is done, open the PR with `scripts/open-pr.sh` and let CI judge. `pnpm check` prints every rung a change climbs and what it runs (`scripts/check/cli.ts`). `pnpm check preopen` runs the affected typecheck and lint, the scripts suites your change can reach, ESLint on changed files, and the repo-wide checks a first CI run fails on most: `typecheck:scripts`, the vocab, NUL-byte and dead-doc-path gates, and the server's tool census tests when the change reaches the tool registry (`scripts/verify-proof/preopen.ts`). `pnpm check verify` adds the affected tests. Each records a proof for the exact commit (`node scripts/verify-proof/cli.ts check <sha>`); neither proof is a merge gate. To typecheck one package: `pnpm --filter <pkg> typecheck`.

**Heavy local runs: there is one line for heavy jobs on this computer, DorkOS's load gate** (DOR-4209). Every agent's heavy shell command waits in it, and so do the repo's own heavy scripts. Briefs do not restate these rules; this section is the source, and [load-gate.md](load-gate.md) has the internals.

- **What counts as heavy:** a build, a typecheck, a test run of more than one file, a lint of the whole repo, an install, Playwright and Docker builds. The full list is the classifier, `apps/server/src/services/core/load-gate/heavy-classifier.ts`. One test file (`pnpm vitest run <file>`), one package's `typecheck` or `lint`, `gh` and every `git` command are light, `git commit` and `git push` included: run them bare, never through `pnpm heavy`.
- **In a DorkOS chat:** nothing to do. The server holds a heavy command until its turn and says the place in line every minute.
- **In a terminal or a bare `claude` session:** the root scripts (`pnpm build`, `pnpm test`, `pnpm typecheck`, `pnpm check verify`, `pnpm test:browser`) join the gate themselves. Put anything else heavy behind `pnpm heavy <command>`, for example `pnpm heavy pnpm turbo build --filter='@dorkos/server^...'`. In Claude Code, `.claude/hooks/heavy-command-guard.mjs` refuses a heavy command outside `pnpm heavy` and names the line to use instead.
- **Exit 75 means "try again later", not a failure.** Nothing ran. Wait and rerun the same command.
- **What a person can do:** the app shows the waiting jobs, and a person can let one through now, mark it urgent, or move it to the front. `DORKOS_LOAD_GATE_LINE=0` skips the gate for one run; `DORKOS_HEAVY_LOCK=0` skips every cap. Both are recorded.

**The disk floor is 25 GB free** on a shared Mac (`local.heavy_disk_floor_gb`). `pnpm heavy` and every other heavy job enforce it: under 25 GB a job runs nothing and exits 75, and under 30 GB (`local.heavy_disk_alert_gb`) it runs after a warning. Both print the top five growers, by path and owner (`scripts/lib/heavy-disk.sh`). The commit gate is never refused. Never install a worktree with `pnpm install --force`: it pulls every platform's binaries, about 3.5 GB. To repair an install, delete `node_modules` and run `pnpm install --frozen-lockfile`. After a Docker build, `docker buildx rm` any container builder you made; its cache sits in a volume `docker builder prune` never clears. Under the floor, start no heavy run and no new worktree install, and free space first: remove merged worktrees (`scripts/worktree-janitor.sh`), then, only when no other worktree is building, `pnpm store prune`. A second heavy run beside the first needs 50 GB (`local.heavy_second_disk_min_gb` in `ci/config.yaml`). Briefs, heartbeats and skills cite this number and never set their own.

## What runs where

- **`test` on a PR** runs the suites the change can reach: those whose turbo task hash it moved (`scripts/pr-test-plan.sh`), or every suite when it touches how tests are chosen or run (`turbo.json`, any `package.json`, the lockfile, `.github/`, `scripts/`, `ci/`). Not `--affected`, which ignores declared `inputs`, so a test that reads a file outside its package must name it in `turbo.json`. Two shards, or ten when the change reaches `apps/server` or `packages/shared`.
- **`test` in the queue** runs the same plan, computed from the entry's own change (`HEAD^1..HEAD`) on the combined tree, on ten or two shards (ten when it reaches `apps/server` or `packages/shared`). `assert-tests-executed.sh` and `assert-shard-union.sh` prove the planned set really ran (turbo replays a full cache hit in under a second while printing "successful"; never weaken those steps without reading their headers).
- **`browser-test`** on a PR and in the queue runs the Playwright specs tagged `@smoke`, scoped to the change (`scripts/browser-smoke-scope.sh`). Every failure blocks.
- **On `main` after each merge (rolling):** the full ten-shard `test` sweep, the binary suites, `community-pg`, and the full browser suite with `first-run`. One run is in flight and only the newest `main` waits. A red run blocks no merge: `ci-after-merge-alert.yml` names the merges in its range, `ci-rolling-bisect.yml` finds and reverts the first bad one, and the daily release ships only a green commit. Nothing is reverted on an old pass: the commit before the suspect must pass again after the failure, here and in `ci-auto-revert.yml`, which covers the workflows that run once per merge. A new rolling workflow joins `ROLLING_WORKFLOWS` in `scripts/auto-revert.sh` and ci-rolling-bisect's `workflows:` in the same PR (`scripts/test-auto-revert.sh` enforces it).
- **Read a red `test` off the shard**, not off `test`: `test` is only the fan-in. Only `test` is a required context; never make a shard one.
- **Real-CLI suites** (`*.binary.test.ts`) run beside the shards: `codex-sandbox` for Codex, `test-binary` for the rest. `test` requires both, and the union check requires every binary suite by name. A new binary suite needs no workflow edit.
- **`lint`** is the full monorepo `turbo lint` plus `pnpm lint:root` (`eslint .` at the root, for `scripts/`, `.claude/`, `.agents/` and `templates/`). Its first step is `pnpm format:check`, so a red `lint` is often prettier.
- **`site-build`** compiles the marketing site. It is advisory, path-filtered on PRs, and not required; making it required needs the `paths:` filter removed first.
- **Other checks:** `fragment-present` and `no-fragment-under-skip-label` (changelog); `scripts-test` (its `fixtures` job is required; `harness` is scoped by `scripts/scripts-test-scope.sh`); the repo-wide `scripts/` suites also run in `typecheck` (`scripts/repo-wide-suites.ts`); CLI smoke and integration tests on push to `main` and on PRs touching what they package. Advisory checks (`site-build`, `harness-windows`, the Claude `review`) never block the queue.
- **Adding a shell fixture suite** is adding the file: `scripts/run-scripts-suites.sh` finds every `scripts/test-*.sh` and `.agents/skills/*/scripts/test-*.sh`. A suite runs in the required `fixtures` job unless its first 15 lines say `# scripts-suite-lane: harness`.
- **Capacity.** The org has 60 concurrent jobs. One push to a PR starts about 14 to 20 jobs plus four browser shards; twenty agents pushing once fill the pool several times over. That is why no remedy here is "push an empty commit".

## Stalled checkouts

About 1 checkout in 120 used to hang for 3 to 10 minutes inside `git fetch`, long enough to push a short job past its time limit (Dec 26 2026). The workflows behind the required checks therefore set `GIT_HTTP_LOW_SPEED_LIMIT: '500000'` and `GIT_HTTP_LOW_SPEED_TIME: '60'` in their top-level `env:`. git drops a download that stays under 500 KB/s for 60 seconds, and `actions/checkout` tries a failed fetch again on its own, three times in all. A healthy checkout takes 14 to 30 seconds. The settings reach every `git` command over HTTPS in those jobs, not only checkout. `packages/ci-steward/src/__tests__/checkout-stall.test.ts` lists the workflows and fails if one loses them.

## Telemetry in test runs

**Every test, QA and CI run of DorkOS sets `DO_NOT_TRACK=1`.** It is the kill switch in `packages/shared/src/telemetry-consent.ts`, and it turns every outbound channel off whatever the config says.

- **What sends by default.** Only a build stamped by an official release workflow: the published npm package (and Homebrew, which installs it), the signed desktop app, and the official Docker image. It sends only on an install nobody has answered for, only outside the regions that need a choice (there it waits for a yes), and only after the first-run notice or card has been shown. A source build, a local pack, a local image and a local desktop package carry no stamp and send nothing (`resolveChannelDefault`).
- **So the runs that need the switch** are the ones that start a published or packaged build: a QA cold boot of `npx dorkos`, release checks, upgrade tests, and packaged probes in CI. A fresh home from them looks like a real install in analytics.
- **Workflows.** Each file in `.github/workflows/` sets `DO_NOT_TRACK: '1'` in its top-level `env:`, once, so no step can forget. `pnpm check:ci-do-not-track` fails the required `typecheck` job on a workflow without it (job-level and step-level `env:` do not count). A new workflow starts with the line. The one exemption is `claude-code-review.yml`, which only runs the review action and never DorkOS code (`EXEMPT_WORKFLOWS` in `scripts/ci/do-not-track.ts`).
- **Harnesses started by hand.** The e2e server helper (`apps/e2e/throwaway-home.ts`), the two-desktop launcher, the desktop proof scripts and the shell smoke scripts set it themselves, so a local run is covered too. A new harness that starts a packaged or published build sets it in the child's environment. A unit test that needs telemetry on clears the switch itself with `vi.stubEnv('DO_NOT_TRACK', '')`, because CI runs with it set.

## Ratchets

A ratchet is a count held in a committed baseline file that may only fall: files over 500 lines, mocks of our own modules, each package's test budget, imports across the server's walls, design-token misses, API lint findings, unused code. `scripts/ratchets/registry.ts` is the one list of them; `pnpm ratchet --help` says how to run and fix them.

- **`pnpm ratchet`** runs every ratchet at once (about 20 s, no build) and fails when one that is not advisory fails. knip is advisory.
- **Pre-push** runs `pnpm ratchet --pre-push`. The required `typecheck` job runs all of them in its `Ratchets (DOR-4948)` step.
- **`pnpm ratchet --update`** only lowers. It refuses to run under CI.
- A new baseline file under `scripts/` or `apps/server/eslint-rules/` must be listed in the registry; `scripts/__tests__/ratchets.test.ts` fails until it is.

## The merge queue

`main` merges through a merge queue (ADR `260728-112203`). GitHub builds your PR on top of `main` plus everything ahead of it, runs the required checks against that combined tree, and merges only if they pass. Being behind `main` blocks nothing, so never update a branch to satisfy a gate.

- **Every required check must report on `merge_group`.** A required check that fires only on `pull_request` blocks the queue forever. The census enforces it.
- **Some checks stay PR-only on purpose.** Fragment _coverage_ needs the PR's labels, which the `merge_group` payload lacks; fragment _validity_ re-runs in the queue.
- **A skipped job satisfies a required context.** Never "fix" a required check by making it skip.
- **An ejection is usually not your fault.** Most failed-checks ejections re-pass with no change, and the queue re-enters them (next bullet). Green PR checks are not proof: the queue tests your change on top of everything ahead of it. **If the same check fails again on the same head, it is real:** read the log and push a fix. `queue-repeat-guard.yml` takes such a head back out on entry; the `requeue-ok` label lets it through when the failures were `main`'s and `main` is fixed.
- **The queue re-enters what it took out.** `queue-reentry.yml` turns auto-merge back on once the head is green and mergeable, at most twice per head and never after a person's dequeue, a `hold` or a repeat failure. `queue-ejection.yml` starts it: when a queue build fails in any workflow that holds a required check, it waits until GitHub has really taken the PR out. A new workflow with a required check joins its `workflows:` list (`scripts/test-queue-ejection-wait.sh` enforces it). It also enqueues, once per head, a PR that GitHub left out although auto-merge was on for 30 minutes and every required check was green. When such a PR's required check reads "expected" because the newest run of its workflow was cancelled over a green one, it re-runs that cancelled run once instead. And it turns auto-merge on, once per head, for a same-repository Dependabot PR that is not a draft, not held, mergeable and was never queued or disarmed by a person.
- **A conflicting PR runs nothing.** GitHub runs no checks, review or Security verdict on a PR that conflicts with `main` (adding `re-review` does nothing). Merge `main` into the branch (a merge, not a rebase) and push; everything resumes.
- **A jump is not free.** `jump: true` puts a PR ahead of every waiting PR and rebuilds every entry already testing.
- **Dependent PRs stack; everything else branches from `origin/main`.** One topic, one PR. If an open PR must land first, stack on it with `gh stack` and merge the stack with `gh stack merge` from its top. **Never turn on auto-merge for a layer whose base is not `main`:** it would merge into the branch below and skip the queue.

## Release branches

Releases ship from short-lived `release/v<X.Y.Z>` branches cut from a main commit the gate passed (DOR-4636); QA checks that commit after the cut. Main keeps merging meanwhile. A change reaches a release branch only by pull request, and only as one of two things: the release commit, or a cherry-pick of a commit already on main. **Fix on main first, then cherry-pick.** There is no merge queue on `release/*`, so the pull request itself runs the full gate, and it merges rebase-only.

Release Publish (`release-publish.yml`) proves the branch, then runs main's `scripts/release-gate.sh` for the release point P right before npm, and publishes only on its exact answer `SHIP`. The gate also refuses without QA's GO, however small the release (DOR-5689): a comment on a `release-ok` issue that carries QA's agent provenance line and names this version and P's full SHA (the line format is in `/system-release`), or a green `release-qa.yml` run for this version, P and release-branch tip. It checks that every merge since the previous release passed `pr-gates` at its merged head, read run by run, since an admin or hand merge skips the queue, and that Security read each one (a passing `security-verdict` or Security's signed review on each merged head, and Security's CHECKED marker where a `security-conditions` status was ever set), and checks each cherry-pick through its source on main. Security's signed RELEASE-OK for a version and P stands in for the merges, never for the picks. Every signed marker verifies against main's `ci/security/allowed_signers`. The daily release's tag step asks the same gate, with the branch tip, and tags only that tip once the answer is `SHIP`; while it waits for QA's GO alone, the run opens (or finds) a `release-ok` issue titled `QA GO needed: vX.Y.Z at <P>` and links it from its summary. QA posts the GO there and closes it. **Who says go** (PM, Dec 29): a daily release ships on QA's GO plus the gate's `SHIP`. A green `release-qa.yml` run counts as QA's GO by itself, and QA doesn't hold it for the PM. The PM's GO is a comment on the pull request, naming its merged head ("The PM's GO" below); it counts for the release too, unless it says otherwise, and there is no separate PM GO naming P. It is needed for a permission, trust or auth change, a migration that changes, moves or deletes stored data (one that only adds tables, columns or indexes needs none), a breaking change or removed feature, a changed default, and a public claim. No code checks this: the release lead looks through the range before each cut, and holds the cut if one of those merges has no PM GO. The daily cut picks P itself, so the lead looks again right after it, at every merge since the first look up to P. If one has no PM GO, the lead turns `DAILY_RELEASE_LIVE` off at once, which stops the tag and the publish, and then tells the PM (`/system-release` 6.1 has the steps). After publish, `release-watch.yml` checks the release where people install it, hourly for 24 hours, and opens a `release-watch` issue per failing check group. `release-postpub.yml` runs QA's post-publish check (`scripts/release-qa/postpub.sh`) on GitHub's latest release once it is published and as each publish workflow finishes, and comments one PASS, or one FAIL per distinct set of failing rows, on that version's `QA GO needed` issue.

**Rollback rolls forward:** `gh workflow run daily-release.yml -f action=rollback -f bad_version=X.Y.Z` (newest npm version only) cuts `release/vX.Y.(Z+1)` at the previous release's commit and opens a `release-hold` issue that holds new daily cuts until someone closes it once the fix is on main. The rollback needs no new GO when it goes back to a commit that already shipped: the GO that version got for that same commit still counts. A rollback built at a new commit waits for a fresh GO.

**What each required check does on a PR into `release/*`:**

| Check                                       | On a release PR                                                                                                                   |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `test`                                      | Full sweep on ten shards, every suite, `community-pg`, retry budget, quarantine lane, union proof. No shard plan.                 |
| `browser-test`                              | Full `browser-shard` matrix and `first-run`; the smoke leg is skipped.                                                            |
| `openapi-fresh`                             | Regenerates unconditionally.                                                                                                      |
| `fragment-present`                          | Validity as always. Coverage is replaced by main's `release-branch-contents` rule (each pick passed coverage on its own main PR). |
| `no-fragment-under-skip-label`              | Skips.                                                                                                                            |
| `release-branch-contents`                   | Refuses any commit that is neither a cherry-pick of main nor the release commit.                                                  |
| `typecheck`, `lint`, `db-check`, `fixtures` | Unchanged.                                                                                                                        |
| `credential-free-build`                     | Affected-only against the PR's base SHA.                                                                                          |
| `version-outranks-base`                     | Compares the skill-pack version with the release branch's tip.                                                                    |

In workflow conditions, "a release PR" is a `pull_request` whose `github.base_ref` starts with `release/`. Step bodies see it as `EVENT=release_pull_request`.

**The rule is one rule:** `packages/cli/scripts/release-branch/check-picks.ts`, the same function the publish runs. The `release-branch-contents` workflow runs **main's** copy of it through **main's** `scripts/ci/release-branch-contents.sh`, so a PR cannot edit the rule that grades it. Every commit in `base..head` must be:

- **A cherry-pick of main**, made with `git cherry-pick -x`, carrying exactly one `(cherry picked from commit <sha>)` line that names a commit on `origin/main` the branch does not already hold and main has not reverted, with a byte-exact matching patch.
- **Or the release commit**: subject exactly `chore(release): v<X.Y.Z>`, setting `VERSION`, touching only release metadata (`VERSION`, the changelogs, the five `package.json` versions, fragment deletions, and the rolling changelog archive). The blog post and the product media archive are not release files: they ship afterwards in the notes PR. Runnable code, config migrations included, lands on main by a normal PR before the cut. Its PR comes from the head branch `release-commit/vX.Y.Z`.

**A conflict-resolved cherry-pick is refused, with no waiver in the check.** Land a preparatory commit on main and pick it first, or land the backport itself on main. When neither works, it is a Security decision (a ruleset bypass recorded on the PR), never an edit to the rule. Fixtures: `scripts/test-release-branch-contents.sh`.

## The daily release, end to end

A daily release runs on GitHub from the first check to the post-publish verdict. No person's Mac is in the path. `daily-release.yml` is a state machine: every run reads GitHub's state fresh (`scripts/daily-release.sh facts`) and takes at most one step, so it resumes after any failure. Rollback dispatch and the manual cut are the only steps a person starts.

**The steps.** `due` asks one question: may a new cut happen now? `plan` runs on every trusted wake, reads the facts, and `decide` names the next step. The `cut` and `advance` jobs do it.

| Step        | What happens                                                                                                                                                               |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cut`       | Pick P, check deprecations and the fallback Chromium at P, write the release commit, cut `release/vX.Y.Z`, open the release PR.                                            |
| `qa`        | Release PR merged and only QA's GO is missing: dispatch `release-qa.yml` and open the `QA GO needed` issue.                                                                |
| `tag`       | The gate says `SHIP` for P and the branch tip: tag that tip and start the native artifact.                                                                                 |
| `publish`   | Artifact green, not on npm yet: dispatch Release Publish once. A second dispatch never happens for one version.                                                            |
| `surfaces`  | On npm: create the draft GitHub release, then dispatch Desktop Release and Publish Docker Image.                                                                           |
| `homebrew`  | Release published with its `.dmg`: dispatch Update Homebrew Formula.                                                                                                       |
| `backmerge` | Pick the tagged release commit onto main and open its PR with auto-merge. A conflicting back-merge PR is closed and rebuilt (`rebackmerge`) twice, then it opens an issue. |

**What wakes it.** The 12:07 UTC cron, a net at :17, :37 and :57 every hour, and `workflow_run` on the workflows that matter: CLI Smoke Test, Browser Native Release Artifact, Release Publish, Desktop Release, Publish Docker Image, Update Homebrew Formula and release-qa. Four more scheduled workflows are wakes too, because they run on their own clock and never once per pull request: red-budget, release-watch, review-redispatch and ci-steward. So is `release-slot.yml`: a push to `main` or a schedule from 06:20 UTC starts it, and it ends just past 12:07 UTC, so the cut starts on a day with no merge after the slot. And `release-wake.yml`, below. A wake while a sub-workflow still runs dispatches nothing. A failed Release Publish is refused, never re-dispatched.

**Trust rule.** A wake is only a wake. `due` goes on only for a finished run that a `schedule`, `workflow_dispatch`, `workflow_run` or `push` started, from this repository, on `main` or an exact `vX.Y.Z` tag. A pull request's, comment's, issue's or fork's run never reaches `plan`. Nothing else of the waking run is read. The CI fixtures in `scripts/test-daily-release.sh` fail if a workflow in the wake list can start from anything else.

**The gate and QA's GO.** `scripts/release-gate.sh` needs Security's sign on the merges, and QA's GO for the exact version, P and branch tip. QA's GO is either of two things:

- **A green `release-qa.yml` run.** `daily-release` dispatches it on `main`. The run title is `release-qa v<X.Y.Z> <P> <tip>`, and the gate checks every field of the run, not the title alone (path, `main`, `workflow_dispatch`, this repository, completed, success). It is bound to the release branch tip it tested: a pick that lands later moves the tip, the old run no longer counts, and the `qa` step dispatches the new tip.
- **QA's comment** on the `release-ok` issue, with the GO line and QA's agent provenance line. Every provenance line in the comment must be QA's, so QA posts the GO as its own comment.

A run still going waits. **A failed `release-qa` run means REFUSE.** It is never dispatched again on its own: a person fixes the cause or acts on the issue. The gate does not read a PM GO, and a green `release-qa` run counts as QA's GO, so a release can ship without one. The `QA GO needed` issue only names the kinds of change that need a PM GO.

**The dispatch token.** The merge-tail app's token with `actions: write` is used only on the dispatch lines, so a dispatched run's finish starts a `workflow_run` (a `GITHUB_TOKEN` dispatch starts none). Until the app has Actions: write, the mint step warns and dispatches with the workflow token, and `release-wake.yml` does the waking. Each dispatch is confirmed by run id, never by the run list: the run `gh workflow run` prints must read back with the dispatched workflow's path, event `workflow_dispatch` and the ref named (`vX.Y.Z` for the native artifact, `main` for the rest), within 90 seconds. A mismatch fails the step, and the next wake reads the state again.

**The wake after each step.** For each run it confirmed, `advance` also dispatches `release-wake.yml`, with the workflow token. That run waits until the step's run has finished, whatever its conclusion, and after a successful Release Publish until npm shows the version (10 to 20 minutes later) and its caches have had five minutes to agree. Then it dispatches `daily-release.yml` with `action=advance`, which never starts a new cut. It waits its turn while another `daily-release` run is pending, so it does not replace the day's cut or a rollback. A wait that runs out ends the `release-wake` run red. If the wake cannot start, the step stays green with a warning, and the cron net is the backup.

**The wake after the cut.** The release PR merges into `release/vX.Y.Z`, not `main`, so its merge wakes nothing. After a cut opened it, the `cut-wake` job starts `release-wake.yml` with `wait_pr`: that run waits up to three hours for the PR to merge, then dispatches `action=advance` the same way, and QA starts. A PR that has not merged by then ends the `release-wake` run red.

**After publish.**

- `publish-community.yml` builds on the `vX.Y.Z` tag push. Its `attach-to-release` job runs apart from the build and waits up to two hours (120 checks, a minute apart) for the draft release that `surfaces` creates, then attaches the signed manifest. It never creates a release.
- `release-postpub.yml` runs QA's `scripts/release-qa/postpub.sh` when the release is published, when each of the five publish workflows finishes, and on an hourly net at :43. The daily release dispatches the publish workflows with `GITHUB_TOKEN`, so their finish starts no `workflow_run` there, and the net drops ticks. So on each live wake `daily-release` asks `release-postpub.sh wake` and dispatches `release-postpub.yml` on `main` itself: only while a check is due, Homebrew has been dispatched, no publish run is going, and no `release-postpub` run started since the last publish run finished. It comments one PASS, or one FAIL per distinct set of failing rows, on the `QA GO needed` issue. A release with no verdict 24 hours after publish turns the next run red.
- `release-watch.yml` still checks the release where people install it, hourly for 24 hours.

**Known limits.**

- **GitHub drops scheduled ticks.** On 2026-12-20 and 21 the release's own crons fired 7 times in 26 hours. The extra scheduled wakes make a late start less likely; they do not rule it out. Whether an outside timer should start the cut is an open question.
- **Deprecations due.** `plan` runs `scripts/release-checks/deprecations-due.ts` on P at the planned version. A `@deprecated ... remove in 0.y` marker due at that version is exit 7: no cut, and the summary names the first five `file:line`. A check that could not read the markers is exit 8 and never passes. A marker due within the next three minors is a warning. The check sees P, not main, so a marker added to main after P can still red the back-merge.
- **One pending run per concurrency group.** A rollback dispatched while an advance runs can be replaced by the next wake. After a rollback dispatch, check that it started.

### What still runs on this Mac

Nothing in the release path. The cut, the Chromium check, QA's rows, the tag, every publish, the back-merge, the post-publish check and the 24-hour watch all run on GitHub, and a release needs no one's computer on. What stays local is outside the path:

- **QA's real-data upgrade run on a merged change.** `scripts/qa-real-data.sh` names the PRs that touch config, migration or upgrade-floor paths. QA's `qa-real-data` label on them is a note, not a merge gate: `pr-gates` prints it, and QA checks those PRs in its daily sweep of merges.
- **Hand dispatches** (`gh workflow run daily-release.yml ...`) for a rollback or a manual cut. A person can start them from anywhere.
- **The release lead's human parts**: the notes, the blog post and the feedback sweep (`/system-release`).

If you find a step that needs a Mac, that is a bug in this section: file it.

## Late and dropped schedules

**Never trust a `schedule:` trigger to run on time, or at all.** GitHub queues scheduled runs behind everyone else's and drops some when it is busy. What we measured (`gh run list`, 2026-12-17):

- `daily-release.yml`'s cron started 2 to 22 hours after its slot, about 10 hours in the middle case.
- The 2026-12-02 slot got no run at all (the run created that day was the 12-01 slot, 22 hours late). The 2026-12-07 slot ran 13 hours late.
- `review-redispatch.yml`'s 10-minute cron fired 14 times out of 1,008 in 7 days.

Others see the same: [GitHub community discussion #201738](https://github.com/orgs/community/discussions/201738) reports a daily cron starting 8 to 14 hours late, with a day dropped.

So a once-a-day workflow here does these things (ledger `261124-161126`, `261217-220709`):

1. **Its cron sits off minute 0**, the busiest minute: `daily-release.yml` at 12:07 UTC (06:07 Chicago in winter, 07:07 in summer), `review-daily-sweep.yml` at 17:13 UTC. The release slot is early so a late start usually still leaves the working day to tag and publish.
2. **Backstops** run the same file after every `CLI Smoke Test` on `main`, after the release's own workflows, and after four other scheduled workflows (see "The daily release, end to end"), so any one of them starts the day's slot when the cron did not.
3. **A waiting run**, for the release only: `release-slot.yml` starts on a merge in the hours before the slot and ends just past it, which wakes `daily-release.yml` (ledger `261229-124500`).
4. **A `due` job** (`scripts/timed-slot.sh`) lets a run go on only once today's slot has passed and no run has done it yet. So the cron and the backstop never do the slot twice.
5. **A hand dispatch** still works at any time. A dispatched cut takes the day's slot. The day is the UTC day, so a cut by hand after 00:00 UTC (18:00 Chicago in winter) uses up the next day's slot.

## Merging: auto-merge at open, the PR-side gates, and the door

**`scripts/open-pr.sh` turns on auto-merge when a PR opens** (DOR-5124). GitHub queues the PR as soon as every required check is green. To turn auto-merge on by hand (the merge guard allows it): `gh pr merge --auto --match-head-commit <sha> <n>`. `<sha>` is the full head SHA you just read and checked, never a branch name, so GitHub refuses it if the head moved; `pr-gates` still decides. Outside contributors cannot turn on auto-merge; a maintainer does it for them.

Dork Labs team agents: the team's `landing-prs` skill says who acts on a PR and when.

**The PR-side gates.** Each runs on `pull_request` and `merge_group` with no path filter, and checks out main's copy of its script. Each script's `--help` says what to do about a red:

| Check            | Fails while                                                                                                                                                                                 | Decision                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `not-held`       | the PR carries `hold`                                                                                                                                                                       | `scripts/not-held-check.sh`       |
| `pr-gates`       | Security has not signed off at the head: a passing cloud `security-verdict`, or a PR comment whose signature verifies against main's `ci/security/allowed_signers` for this head (DOR-5119) | `scripts/pr-gates-check.sh`       |
| `release-window` | `MERGE_FREEZE` names another PR; or a PR changes `VERSION` without being the proven release back-merge; or such a release is not alone in the queue                                         | `scripts/release-window-check.sh` |

**Security's gate.** The cloud Security lens runs inside the Claude review on every push; `security-verdict.yml` posts its verdict and re-runs `pr-gates`. That is the gate.

**Where Security signs by hand.** Only where the lens cannot settle a PR: Dependabot and fork PRs, outside PRs changing workflows, scripts, manifests or lockfiles (`OUTSIDE_REVIEW_PATHS` in `scripts/pr-gates-check.sh`), edits to the review's own workflow, lens outages, and a lens false alarm Security confirms. Those PRs wait for Security's signed review. A Dependabot PR has auto-merge turned on by `queue-reentry.yml` soon after it opens, so it merges by itself once Security signs its head. Only Security's `label-pr.sh` adds or removes `security-*` labels and posts the signed marker; a label alone is never a sign-off. `pr-gates` prints QA's `qa-real-data` and the designer's `design-ok` as notes only.

**The PM's GO** (DOR-5741, PM ruling Dec 23). A PR that changes PM-owned text needs the PM's GO for its merged head. The cases a path can show are in `ci/pm-go-paths.json`: the privacy and telemetry notices and Settings › Privacy, `meta/ROADMAP.md` (the whole file, for its demo-claim gate), the public pricing page, and a change to the tools agents can call over MCP with no agent instruction file changed beside it: a tool added, removed or given another tier, or one that joins or leaves an MCP server's list (read from `capability-pin-census.json`). The other changes that need the PM's GO ("Who says go" above), such as a permission change or a migration that changes stored data, get no label: the release lead finds them by hand before each cut. `queue-pm-go-label.yml` runs main's `scripts/ci/pm-go-paths.sh` on each push and adds the `pm-go-needed` label when a case applies. The label is a note: it blocks no merge, adds no hold, is not a required check and decides nothing about a release, and the workflow never takes it off. The GO is a PR comment from an OWNER, MEMBER or COLLABORATOR with a line that is exactly

```
dorkos-pm-go v1 repo=<owner/name> pr=<n> head=<full 40-character head sha>
```

and, on a line of its own, the PM agent's provenance line (`agent` `dork:agent:01M57KGE3B5S52KHV32HQJK6R8`, built with `scripts/provenance/provenance-line.ts`), like QA's GO line. A GO names one head: a push after it needs a new one. Like QA's, it is not signed, so it catches a process mistake, not a forgery.

**The PM reads some PRs before they open.** A PR that changes what a key or an agent may do, a privacy, telemetry or pricing page, or `meta/ROADMAP.md`, isn't opened until the PM has read its head. The PM posts the GO once it's open.

**Holds.** `hold` is a maintainer's brake. `not-held` is required, so the label stops auto-merge and fails a queue entry by itself. A hold carries a comment starting `hold:` saying why, who lifts it, and by when (`scripts/open-pr.sh --hold "<reason>"` posts it); the advisory `queue-hold-reason` workflow flags a held PR with no `hold:` comment. Turning auto-merge on never clears a hold (`not-held` keeps failing a held PR).

**Releases never hold main** (ledger `261206-013548`). What ships is the tagged commit P, which the ship gate re-proves. Only one PR changes `VERSION` on main, alone in the queue: the proven release back-merge (the hand release path is gone, DOR-5612). **`MERGE_FREEZE` is an emergency brake for incidents only.** Whoever sets or lifts it (`gh variable set MERGE_FREEZE --body "<pr> <reason>"`, or `"- <reason>"` for everything; `gh variable delete MERGE_FREEZE`) adds a line to the freeze log in `ci/ledger/261206-013548-release-window-no-freeze.md`. After a lift, `gh workflow run release-window-refresh.yml` re-runs the PRs it held.

**A second credential for the cloud review** (decision `261130-131206`). When the review's first run ends on a usage limit, `claude-code-review.yml` runs it once more on `CLAUDE_CODE_OAUTH_TOKEN_FALLBACK` or, if unset, `CLAUDE_REVIEW_API_KEY` (never `ANTHROPIC_API_KEY`). `scripts/classify-review-failure.sh` decides. When both are out, the check stays red and the PR comment names when the limit resets.

**The door.** `queue-repeat-guard.yml` takes out a queue entry whose head already failed the same required check in two queue builds. It fails open.

**Lost reviews are re-requested.** `review-redispatch.yml` runs after each `CLI Smoke Test` on `main` (with a cron backstop) and re-applies the `re-review` label, as the `dorkos-merge-tail` app, on any open PR whose `review` check is red: at most three retries per head, holding off while a usage limit is plausibly still in force. It skips `skip-review` PRs and PRs that edit `claude-code-review.yml`, and removes a `re-review` label stranded on a conflicting PR. The decision is `scripts/should-redispatch-review.sh`. `gh workflow run claude-code-review.yml -f pr=N` runs beside an automatic review, so dispatch only when there is no run.

**Known flakes are re-run once.** When a PR's `test` run fails, `queue-flake-rerun.yml` runs from `main` and re-runs the failed shards, once per head, only when every failed job is a `test-shard` job, a `codex-sandbox` job failed at its binary-suite step, or the `test` fan-in, every failing test file in the shard logs is on `main`'s `ci/known-flakes.txt`, and each failed `codex-sandbox` log contains a line `main`'s `ci/known-job-flakes.txt` lists for it (a fixed string, such as the `/tmp/.git` race). It also re-runs, under the same once-per-head limit, a single `test-shard` job GitHub ended at its time limit when its checkout step took 180 seconds or more; a shard that timed out after a normal checkout stays red. Any other failure, a fork, a second attempt or a log it cannot read leaves the PR red for its author. A sweep, whenever a push to `main` changes either list and every 30 minutes (a backstop: GitHub throttles schedules here), applies the same verdict to open PRs no event will wake, such as one already red before the workflow existed: not a draft, a fork or held, judged on the newest `test` run at the current head, at most 5 re-runs per sweep, lowest number first, and still once per head across both paths. The decision is `scripts/flake-rerun.sh`; `gh workflow run queue-flake-rerun.yml -f run_id=<id>` prints its verdict, and with no `run_id` the sweep's (a dry run by default). Each entry in either list names an owner and a ticket; the PR that fixes the test or the race removes its line.

**Opening.** Open every PR with `scripts/open-pr.sh` (fixtures: `scripts/test-open-pr.sh`), never a bare `gh pr create`; `.claude/hooks/pr-create-guard.mjs` refuses the others. It runs the open-PR cap, sets `review:light`/`review:deep`, `skip-changelog` and `needs-design` from the diff, adds the public provenance line (AGENTS.md, "Signing outward writes") and applies every label at creation.

Only the required checks and the door bind. The Claude review's findings do not, except its Security lens through `pr-gates`, so a PR can merge with non-Security findings open. Fix forward.

## Admin merges and credentials

**No admin merges.** Every agent here runs as the operator's GitHub account, which holds the admin role. `gh pr merge --admin`, a REST `PUT .../pulls/<n>/merge` and the GraphQL `mergePullRequest` mutation all skip the queue's checks; `.claude/hooks/merge-guard.mjs` refuses all three in Claude Code. The guard reads command text only, so it is the paved road, not a fence. No agent has a sanctioned admin merge (the break-glass path, `/ci-break-glass`, is not built).

**No admin credential exists in GitHub Actions**, so no automated change can un-require a check. Workflows that write use a short-lived token for the `dorkos-merge-tail` GitHub App, which has no Administration or actions permission.

### Secrets and environments

A secret that can sign, publish or write lives in one GitHub environment that deploys from `main` only, never at repository level, where any job of any workflow can read it (DOR-4030):

| Environment       | Secrets                                                                   | Read by                                                                          |
| ----------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `release`         | `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` | `desktop-release.yml` (signed runs)                                              |
| `release-mirrors` | `DOCKERHUB_USERNAME`, `DOCKERHUB_TOKEN`, `HOMEBREW_TAP_TOKEN`             | `publish-docker.yml`, `update-homebrew.yml`                                      |
| `automation`      | `MERGE_TAIL_APP_CLIENT_ID`, `MERGE_TAIL_APP_PRIVATE_KEY`, `NEON_API_KEY`  | the merge-tail App's workflows, `daily-release.yml`, `ci-neon-preview-sweep.yml` |

The list lives in `ci/config.yaml` (`secret_environments`), and three checks read it:

- **The CI Steward census** (in `typecheck`) fails when a job reads one of these secrets without naming its environment, when a workflow-level `env:` reads one, or when any job uses `secrets: inherit`, `toJSON(secrets)` or a computed `secrets[...]` name (`packages/ci-steward/src/environment-jobs.ts`).
- **The daily collector** turns the day red when an environment is gone, lets admins bypass it, or deploys a ref it should not. Its token may not list secrets, so it leaves the rest to Security.
- **`bash scripts/secrets-scope-check.sh`** is that rest. Run with a token that may list secrets, it exits 0 only when each environment holds its secrets and no copy is left at repository, organization or Dependabot level. It reads names and settings only.

Moving a secret is the owner's step in the repository's settings. Add it to the environment first, then delete the repository copy, or the jobs that read it lose it. Then rotate it: moving a secret does not replace the value.

## CI Steward: how the pipeline itself changes

Every pipeline change is an experiment: a ledger entry with a metric, a baseline, a target and a date, and code later computes whether it worked. The reference is [ci-steward.md](ci-steward.md); the method is the `stewarding-ci-pipeline` skill.

- **Ledger coverage.** A PR that touches a gate source, a script a gate invokes, `turbo.json`, `lefthook.yml`, `.claude/settings.json`, a `ci/` hand file, `packages/ci-steward/src/**` or the `creating-pull-requests` skill must add a ledger entry (`pnpm ci:ledger-new --slug <slug>`), or add its PR number to an existing entry's `prs:`. Dependabot PRs are exempt.
- **The census** (`pnpm ci:census`, a step of the required `typecheck` job) fails when YAML and `ci/gates.yaml` disagree, a job has no `timeout-minutes`, a generated block drifted (`pnpm ci:census --fix`), a workflow breaks the naming rules (below), or a required check can deadlock: a context with no job of that name, a workflow without both `pull_request` and `merge_group`, a `paths:` filter, or an `if:` or `continue-on-error` that can skip or hide it.
- **An allowlist expiry is a deadline for a person, never a switch.** When a `ci/census-allowlist.yaml` entry expires, the census fails on every PR until a PR removes it. A behaviour change on a date goes in `ci/config.yaml` for the tool to read.

### Changing the required set

The ruleset is edited by hand with the operator's admin session; nothing in Actions can edit it.

1. **PR:** the ledger entry (with `field-changes`), the `ci/required-checks.json` change, the regenerated blocks, and, when adding a check, the job itself reporting on both `pull_request` and `merge_group`.
2. **Ruleset edit**, after that PR is on `main`.
3. **When removing a check,** a later PR deletes the job, once the ruleset no longer requires it.

### Naming workflows

The census checks three rules (`packages/ci-steward/src/naming.ts`):

1. **`name:` is the file stem**, in kebab-case: `name: ci-red-budget` in `ci-red-budget.yml`. Then `workflow_run` lists, `gh run list --workflow`, the Actions sidebar and issue titles all use one word. `run-name:` stays free text.
2. **The stem starts with a group prefix:** `ci-` (pipeline upkeep and main's health), `check-` (a check that is not required), `queue-` (merge queue and PR flow), `release-`, `security-`, `review-` (automated code review) or `desktop-`. Two kinds of file keep a plain name:
   - **Required checks.** A workflow with a job that reports a required context keeps the word people see on every PR (`typecheck`, `lint`, `test` and the rest). This is worked out from `ci/required-checks.json`, not listed.
   - **Pinned paths.** `ci/workflow-names.yaml` lists under `pinned`, each with its reason, the files that keep their path: mostly because something outside the repo depends on it (the org ruleset, npm trusted publishing, shipped CLIs).
3. **Every `workflow_run: workflows:` entry names a workflow that exists.** GitHub matches the `name:`, and a name that matches nothing fails silently: the listener never fires. Renaming a `name:` means changing its listeners in the same PR.

Files that broke a rule when the rules landed are listed under `pending` in `ci/workflow-names.yaml`. That list may only shrink: each rename PR removes its own row, and the census fails on a row that now conforms, names no file, or was added later. A rename also rewrites the file's `wf.<stem>.*` gate ids and the live ledger entries that name them, and starts a fresh run history.

**Report copy is terse by rule.** The steward's report strings are deterministic code: shortest words that keep the meaning, lead with the number, never drop a number, unit, name or caveat. The full rule is in [ci-steward.md](ci-steward.md), `packages/ci-steward/templates/report.html` and the `stewarding-ci-pipeline` skill.

## Anti-Patterns

```bash
# ❌ Re-roll CI with an empty commit: a 20-job round and a flake scored as a real catch
git commit --allow-empty -m "retrigger" && git push
# ✅ Not yours (outside maintainers; team agents: landing-prs): re-run the one failed job, once
gh run rerun <run-id> --failed

# ❌ Update a branch to "keep it current" (nothing requires it)
gh pr update-branch <n>
# ✅ Nothing. The queue builds on main for you.

# ❌ Merge around the queue
gh pr merge <n> --admin
# ✅ Open with scripts/open-pr.sh, which turns on auto-merge; the required checks gate it
gh pr merge --auto --match-head-commit <sha> <n>   # by hand, only when auto-merge is off; pinned to the head you checked

# ❌ Ask classic protection which checks are required (retired)
gh api repos/{owner}/{repo}/branches/main/protection
# ✅ Ask the ruleset
gh api repos/{owner}/{repo}/rules/branches/main
```

- ❌ A required check whose workflow has a `paths:` filter, or lacks `merge_group:`. ✅ Decide scope inside the job and always report.
- ❌ A job-level `if:` that skips a required check. ✅ Run and pass explicitly.
- ❌ Editing the ruleset, then writing the ledger. ✅ Ledger and `ci/required-checks.json` first.
- ❌ A pipeline change with "should be faster" as its reason. ✅ One catalogue metric, a baseline, a target, a date.

## Troubleshooting

### A required check sits "Expected: waiting for status to be reported"

**Cause:** the workflow did not run for this event: a `paths:` filter, a missing `merge_group:` trigger, or a conflicting PR. **Fix:** merge `main` into the branch if it conflicts (a merge, not a rebase); otherwise fix the workflow with a ledger entry.

### "CI Steward census" is red in `typecheck`

**Cause:** YAML and the `ci/` hand files disagree. **Fix:** the step log names the gate. `pnpm ci:census --fix` regenerates the blocks; gates and timeouts are hand edits.

### "Ratchets (DOR-4948)" is red in `typecheck`

**Cause:** a ratchet's count grew, a drop was not locked in with `--update`, or its baseline was raised against the base. **Fix:** the step's summary names each failing ratchet; `node <its script> --help` has the fixes. The file-size ratchet: a file over 500 lines grew or a new one passed 500. The API lint ratchet: rules in [api-reference.md](api-reference.md#the-api-lint-gate).

**In the merge queue a lowered API lint count only prints** (`--queue`): two queued PRs that each fix one finding in a group merge into a tree one under its baseline, and failing that would eject the second for a fix. The file-size ratchet has the same race and does not yet make this exception.

### "the repo › keeps every package within its test budget" is red in `typecheck`

**Cause:** a package added tests faster than source (`scripts/test-ratio/baseline.json`). **Fix:** `node scripts/test-ratio/check-test-ratio.ts --help`. Two PRs that each pass alone can sum past a budget once both land; the fix is the same.

### "CI Steward ledger coverage" is red

**Cause:** the PR touches a pipeline path and adds no `ci/ledger/` entry. **Fix:** `pnpm ci:ledger-new --slug <what-changed>`, fill in the hypothesis, amend it into the commit.

### `fragment-present` red on a `skip-changelog` PR

**Cause:** the label raced the `opened` event, whose payload the step reads; a re-run replays it. **Fix:** reword a non-user-facing commit to `chore(`/`ci(` and force-push, or drop the label and add a fragment.

### The ci-steward workflow is red

**Cause:** the collector's own health failed; it is never a PR's problem. **Fix:** read the job summary or `/ci-status`; each failure names its fix ([ci-steward.md](ci-steward.md)).

### The queue holds many PRs and nothing merges

**Cause:** usually a flaky required job ejecting groups, runner starvation, or a GitHub Actions outage (githubstatus.com). **Fix:** do not push, rerun or re-queue. Name the failing job and the evidence where the operator will see it.
