# Claude Code Harness

This directory contains the **Claude Code Harness** — the customization framework that lets Claude Code work effectively on this project: context, commands, expertise, and automation that bridge sessions and keep multi-agent work consistent.

**Design stance:** this harness runs Opus-class models. Components state goals, constraints, project-specific facts, and verification criteria — not step-by-step micromanagement, fill-in-the-blank output templates, or question trees for decisions the model can make. AGENTS.md is the highest-leverage file in the harness; every line of always-loaded context must earn its cost.

## Harness Inventory

| Component     | Count | Location                                                                     |
| ------------- | ----- | ---------------------------------------------------------------------------- |
| Agents        | 7     | `.claude/agents/`                                                            |
| Skills        | 96    | `.claude/skills/` (38 Claude-only dirs + 58 symlinks into `.agents/skills/`) |
| Shared Skills | 58    | `.agents/skills/` (canonical, projected to other harnesses)                  |
| Rules         | 15    | `.claude/rules/`                                                             |
| Claude Hooks  | 14    | `.claude/hooks/`, wired in `.claude/settings.json`                           |
| Git Hooks     | —     | `lefthook.yml` (pre-commit/pre-push) + `.claude/git-hooks/` (post-commit)    |
| ADRs          | 594   | `decisions/` (+93 archived)                                                  |
| Guides        | 55    | `contributing/` (+ INDEX.md)                                                 |

Both Skills rows are derived, not independent: the table in [Skills (Model-Invoked)](#skills-model-invoked) lists every skill by name and is the source of truth. **Skills** = the row count of that table plus the person-invoked table under it, which you can check by counting without leaving the section. **Shared Skills** = the subset that lives in `.agents/skills/`, which the table does not mark, so that one still needs `git ls-tree HEAD .agents/skills/` to confirm. They drifted by 2 before 2026-07-28 because nothing tied them to the list at all. Marking the shared rows in the table would make the second number self-checking too, and is worth doing the next time this table is edited for another reason.

The `/flow` workflow engine (commands + stage skills) is **not** in this repo — it lives in the external marketplace plugin (`dork-labs/marketplace`, `plugins/flow/`; ADR-0297) and its commands exist only when loaded via `--plugin-dir`.

## Entry Points (User-Invoked)

Everything you type as `/name` is a skill, listed in [Skills](#skills-model-invoked) below. `.claude/commands/` is retired here: Claude Code merged commands into skills, and a command reaches Claude Code only. The last 53 hand-written commands moved to hyphen-named skills in DOR-2146 (`/adr:create` → `/adr-create`; ADR-261213-003832). Only installed plugins still project commands into `.claude/commands/` (`/flow:*`), and Harness Sync writes those. **Never add a command**: write a skill ([Adding an Entry Point](#adding-an-entry-point)).

## Agents (Tool-Invoked)

Agents run in isolated context windows via the Agent tool.

| Agent                   | Specialty                                 | When to Use                                            |
| ----------------------- | ----------------------------------------- | ------------------------------------------------------ |
| `react-tanstack-expert` | React 19, TanStack Query, data fetching   | Component architecture, query/caching work             |
| `typescript-expert`     | Type system, generics, build errors       | Complex types, build failures                          |
| `product-manager`       | Roadmap, prioritization, scope            | Strategic product decisions                            |
| `research-expert`       | Web research, information gathering       | External research (non-Claude-Code topics)             |
| `code-search`           | Finding files, patterns, functions        | Focused file lists (vs `Explore` for full answers)     |
| `context-isolator`      | Read-only aggregation in isolated context | Large reads/log analysis that would bloat main context |
| `code-reviewer`         | Code review, production readiness         | Batch-level review after major work, before merge      |

Built-in agents also available: `Explore` (comprehensive codebase answers), `claude-code-guide` (authoritative Claude Code/SDK/API documentation).

## Skills (Model-Invoked)

Skills load their description into every session (the retrieval index) and their body on demand. Shared, cross-harness skills live canonically in `.agents/skills/` and are symlinked into `.claude/skills/`; Claude-only skills live directly in `.claude/skills/`. `dorkos harness sync --check|--fix` (packages/harness) projects shared skills to other harnesses.

**Entry points and their portable twins.** Two Claude-only entry points carry DorkOS specifics over a shared method skill: `/debug-test` loads `debugging-test-failures` and `/debug-types` loads `debugging-typescript-errors`. Keep each pair consistent when editing either half. The other `/debug-*` skills stand alone; `debugging-systematically` is the general method and lists them. The pairing used to be recorded in `.agents/harness.manifest.json` `commandMappings`, a key nothing read and DOR-1858 retired. Don't make new pairs: a new entry point that would run anywhere is one shared skill.

| Skill                            | Expertise / When Applied                                                                                             |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `adding-config-fields`           | Config field lifecycle (Zod → conf migration)                                                                        |
| `adr-audit`                      | Re-audit accepted ADRs against the code; amend, supersede or deprecate the ones that no longer hold                  |
| `adr-create`                     | Write one new ADR (timestamp id, manifest entry)                                                                     |
| `adr-from-spec`                  | Extract ADRs from a spec, applying the significance rubric at extraction                                             |
| `adr-list`                       | Show every ADR in a table                                                                                            |
| `adr-review`                     | Move proposed ADRs on: accept the implemented ones, deprecate stale ones, archive trivial ones                       |
| `app-cleanup`                    | Find and remove dead code and unused dependencies                                                                    |
| `app-runtime-upgrade`            | Upgrade one runtime SDK with a changelog-driven impact review (Claude-only: context7 MCP)                            |
| `app-upgrade`                    | The dependency upgrade procedure: patch, minor and security lanes, majors by ticket (Claude-only: context7 MCP)      |
| `auditing-ui`                    | Lens-based UI/UX audits and how findings become tracked work                                                         |
| `browser-testing`                | Playwright browser-test methodology (apps/e2e); parallel/signed-in browsers → `contributing/browser-verification.md` |
| `browsertest`                    | Write, run, debug and maintain the Playwright browser suite (Claude-only: Playwright MCP)                            |
| `browsertest-maintain`           | Audit the browser suite for stale tests (Claude-only)                                                                |
| `capturing-product-media`        | Regenerate the marketing site's product stills + loops (apps/e2e/capture)                                            |
| `changelog-backfill`             | Write changelog fragments for commits since the last tag that lack one                                               |
| `chat-rooms-test`                | Self-test two agents in one room in a live browser (Claude-only)                                                     |
| `chat-self-test`                 | Self-test one chat session in a live browser (Claude-only)                                                           |
| `chat-session-switch-test`       | Self-test switching between two working sessions in a live browser (Claude-only)                                     |
| `clarifying-requirements`        | AskUserQuestion discipline for vague/ambiguous requests                                                              |
| `creating-pull-requests`         | PR flow + automated-review labels                                                                                    |
| `debug-api`                      | Trace an API or data-flow bug: component → query → route → service → store (Claude-only)                             |
| `debug-browser`                  | Inspect and fix a visual or interaction bug in the browser (Claude-only)                                             |
| `debug-data`                     | Inspect the database and state files                                                                                 |
| `debug-logs`                     | Analyze server logs for errors and unexpected behaviour                                                              |
| `debug-performance`              | Diagnose slow renders, bundle size, N+1 queries, memory leaks (Claude-only)                                          |
| `debug-test`                     | Fix failing tests; DorkOS entry points over `debugging-test-failures` (Claude-only)                                  |
| `debug-types`                    | Fix type errors; DorkOS entry points over `debugging-typescript-errors` (Claude-only)                                |
| `debugging-systematically`       | Debugging methodology + DorkOS ground-truth paths                                                                    |
| `debugging-test-failures`        | Test-failure diagnosis (portable twin of `/debug-test`)                                                              |
| `debugging-typescript-errors`    | Type-error tracing (portable twin of `/debug-types`)                                                                 |
| `deps-weekly`                    | Monday dependency upkeep from @dorkos-qa's heartbeat: `/app-upgrade` in a throwaway worktree, one PR per lane        |
| `designing-frontend`             | Calm Tech design language, UI decisions                                                                              |
| `docs-coverage`                  | Map developer guides to the code they cover and find gaps                                                            |
| `docs-reconcile`                 | Find developer-guide and docs drift against recent code                                                              |
| `docs-status`                    | Documentation health dashboard                                                                                       |
| `feedback-triage`                | Work the user-feedback queue; every reply to a reporter waits for a person                                           |
| `git-commit`                     | Stage, validate (lint + typecheck) and commit                                                                        |
| `git-push`                       | Validate (lint, typecheck, build) and push                                                                           |
| `maintaining-dependencies`       | Unattended dependency patching, advisories, red Dependabot PRs                                                       |
| `maintaining-dev-playground`     | Dev playground coverage when editing UI components                                                                   |
| `managing-specs`                 | Spec file management, timestamp ids, archive lifecycle                                                               |
| `marketplace-dev`                | Marketplace package development                                                                                      |
| `multiwindow`                    | Drive a running DorkOS through several browser windows; wraps `pnpm --filter @dorkos/e2e multi-window`               |
| `opensrc`                        | Fetching dependency source for implementation context                                                                |
| `orchestrating-parallel-work`    | Agent-tool fan-out, batching, background agents                                                                      |
| `organizing-fsd-architecture`    | FSD layer placement (defers to rules/fsd-layers.md for the import matrix)                                            |
| `pruning-tests`                  | Weekly from @dorkos-qa: delete tests that fail the keep-rubric in one package, then tighten its test budget          |
| `reading-session-transcripts`    | DorkOS session URL → JSONL resolution (claude-code runtime)                                                          |
| `receiving-code-review`          | Technical evaluation of inbound review feedback                                                                      |
| `requesting-code-review`         | Dispatching code-reviewer for batch-level verification                                                               |
| `research-curate`                | Inventory `research/` and update each file's status frontmatter                                                      |
| `runtime-watch`                  | Runtime release check from @dorkos-qa's heartbeat: pins vs npm, what changed, hands drift to DorkOS Code             |
| `spec-audit`                     | Reconcile `specs/manifest.json` against the spec folders (Claude-only: `` !`cmd` ``)                                 |
| `spec-doc-update`                | Review docs against a spec's changes                                                                                 |
| `spec-feedback`                  | Take feedback on a spec and investigate it (Claude-only: Explore subagent)                                           |
| `stewarding-ci-pipeline`         | CI change protocol: hypothesis + ledger, census, SLOs, ratchets, fence                                               |
| `styling-with-tailwind-shadcn`   | Tailwind v4 + shadcn/Radix implementation patterns                                                                   |
| `syncing-agent-skills`           | Cross-harness skill sync (`dorkos harness sync` first)                                                               |
| `system-ask`                     | How do I… — answers from the harness docs, or the `claude-code-guide` agent (Claude-only)                            |
| `system-learn`                   | Experiment, then codify what worked into the harness (Claude-only)                                                   |
| `system-release`                 | Cut a release: pre-flight checks, changelog, tag, publish, harness upkeep (Claude-only)                              |
| `system-review`                  | Audit the harness for bloat, staleness, consistency and current-model fit (Claude-only)                              |
| `system-update`                  | Add or change a harness process (Claude-only)                                                                        |
| `test-all`                       | The whole verification ladder in one report; asks before anything that spends money                                  |
| `test-driven-development`        | TDD iron law + repo test commands                                                                                    |
| `ui-audit-execute`               | Work the UI-audit items that are ready, one batch per PR                                                             |
| `ui-audit-init`                  | Write the UI-audit charter and profile for a repo                                                                    |
| `ui-audit-measure`               | Measure a rendered page for design review                                                                            |
| `ui-audit-pulse`                 | A quick UI-audit pass over what changed since the last stamp                                                         |
| `ui-audit-run`                   | A full lens-based UI audit (asks first: it is expensive)                                                             |
| `upgrading-runtime-dependencies` | Runtime SDK changelog analysis                                                                                       |
| `verification-before-completion` | Evidence before completion claims                                                                                    |
| `visual-companion`               | Browser-based visual mockups/diagrams                                                                                |
| `working-in-worktrees`           | Worktree isolation decision + mechanics                                                                              |
| `worktree-create`                | Create an isolated `gtr` worktree off `origin/main` (Claude-only: offers EnterWorktree)                              |
| `worktree-list`                  | List worktrees with their port assignments                                                                           |
| `worktree-prune`                 | Find worktrees and branches whose work has landed; `--fix` removes them                                              |
| `worktree-remove`                | Remove one worktree safely                                                                                           |
| `writing-adrs`                   | ADR quality, significance rubric, lifecycle                                                                          |
| `writing-app-copy`               | In-app copy standard: voice, the 15-word cap per block, buttons, errors, approvals (apps/client)                     |
| `writing-blog-posts`             | Non-release blog posts (release posts belong to `/system-release` 6.7)                                               |
| `writing-changelogs`             | Human-friendly changelog entries                                                                                     |
| `writing-developer-guides`       | Guide structure for AI consumption (contributing/)                                                                   |
| `writing-for-humans`             | Plain-language standard for all user-facing prose (9th-grade readability)                                            |
| `writing-to-users`               | Direct replies to one person about their own report or question                                                      |

**Person-invoked skills** (`disable-model-invocation: true`: a person types them, the model never loads them on its own). Most are thin wrappers over one engine command (`pnpm ci:<verb>`, or a script). Entry points an agent may also run, such as the `adr-*` skills, sit in the table above.

| Skill                | What it runs                                                                                                       |
| -------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `cc-ide-set`         | Set this project's VS Code colour scheme from one colour (`.vscode/settings.json` only)                            |
| `cc-ide-reset`       | Remove that colour scheme                                                                                          |
| `cc-notify-on`       | Turn on a sound when Claude finishes responding (Claude-only: edits Claude Code's settings)                        |
| `cc-notify-off`      | Turn that sound off                                                                                                |
| `cc-notify-status`   | Show whether the sound is on, per user and per project                                                             |
| `handoff-prompt`     | Write a self-deleting handoff doc to `.temp/` and print a paste-ready prompt for a fresh agent (Claude-only)       |
| `ci-status`          | `pnpm ci:status`: SLOs, the constraint, ledger verdicts and collector health from `ci-steward-data`                |
| `ci-pulse`           | `pnpm ci:pulse`: collect now into a temp directory and show the same screen; pushes nothing                        |
| `ci-quarantine`      | Put a known-flaky test into, or out of, CI Steward's quarantine lane (runs and reports, cannot fail the queue)     |
| `ci-local-export`    | `pnpm ci:local-export`, daily, as a DorkOS scheduled skill (approve it at Full autonomy)                           |
| `vision-drift-check` | Weekly DorkOS scheduled skill: `scripts/check-vision-drift.sh` plus judgment against `meta/VOICE.md`; reports only |

## Rules (Path-Triggered)

Rules inject context when Claude edits matching files (`paths:` frontmatter — a single comma-separated scalar; individually-quoted lists are invalid YAML and break loading).

| Rule                     | Applies To                                                           | Key Guidance                                                                                                             |
| ------------------------ | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `agent-storage.md`       | mesh package, manifest, agents/mesh routes                           | File-first write-through (ADR-0043)                                                                                      |
| `api.md`                 | `apps/server/src/routes/**/*.ts`                                     | Zod validation, thin routes, error shapes                                                                                |
| `app-copy.md`            | `apps/client/src/**/*.{ts,tsx}`                                      | In-app copy pointer to `writing-app-copy` + `meta/VOICE.md`: voice, words, length cap                                    |
| `ci-pipeline.md`         | workflows, lefthook, turbo, hooks, `ci/`, scripts                    | Pipeline change protocol: hypothesis, ledger, deadlock, fence                                                            |
| `components.md`          | `apps/client/src/**/*.tsx`                                           | Radix/shadcn patterns, a11y, which utilities exist                                                                       |
| `conventions.md`         | `**/*.ts, **/*.tsx`                                                  | TSDoc format, file-size thresholds, DRY/complexity                                                                       |
| `desktop.md`             | `apps/desktop/**`                                                    | Electron shell facts, packaging + native-module rebuilds                                                                 |
| `dork-home.md`           | server + packages src                                                | dorkHome parameter convention, no `os.homedir()`                                                                         |
| `fsd-layers.md`          | `apps/client/src/layers/**`                                          | FSD layer dependency rules, barrel imports                                                                               |
| `room-conduct.md`        | rooms services/UI, relay adapters, room schemas                      | Agent etiquette in shared rooms; spec over ideation                                                                      |
| `safe-defaults.md`       | config + manifest/task schemas, config-manager                       | Absence is not consent; verdict + carryover registries                                                                   |
| `server-structure.md`    | `apps/server/src/{services,routes}/**`                               | Core or mini app (the core test), no new process per feature, space side or computer side, domain placement, thin routes |
| `site-marketing-copy.md` | marketing layer + `(marketing)` routes                               | Points at `meta/VOICE.md`; site-specific voice, DorkOS-is certainty, /compare conventions                                |
| `testing.md`             | `**/__tests__/**, **/*.test.{ts,tsx}`                                | Vitest patterns, mock Transport, FakeAgentRuntime                                                                        |
| `user-facing-writing.md` | changelog, docs MDX, READMEs, package descriptions, operating skills | Pointer to `writing-for-humans` + `meta/VOICE.md` + 5 self-checks                                                        |

## Hooks (Event-Triggered)

Wired in `settings.json`, scripts in `.claude/hooks/`. Every hook command is anchored to `${CLAUDE_PROJECT_DIR}` (the project root where the session started, which Claude Code keeps fixed across `cd` and worktrees), never to the shell's current directory: the six `PreToolUse` guards run as `cd "${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel)}" && .claude/hooks/run-node-hook.sh .claude/hooks/<guard>.mjs || exit 2` so they fire whatever repo Claude is in, and every other hook runs through `.claude/hooks/in-project.sh`, which execs it inside the checkout Claude is working in only when that checkout is this project or one of its linked worktrees (same git common dir) and exits 0 silently anywhere else. Before this, a session that `cd`-ed into a sibling repo (via `permissions.additionalDirectories`) made every hook fail with "No such file or directory" and silently skipped the guards (2026-09-13). Fixtures: `scripts/test-in-project-hook.sh`.

**Every `.mjs` hook goes through `.claude/hooks/run-node-hook.sh`, and the guards fail closed.** A bare `node` is an nvm-managed PATH lookup that resolves to nothing wherever the launching environment had no nvm PATH, and a hook that cannot start exits 127, which Claude Code treats as a **non-blocking** error, so the tool call proceeds and the rule is enforced by nothing. The wrapper resolves node itself (absolute PATH entries only, then `$NVM_BIN`, the highest `~/.nvm` version, Homebrew, `/usr/local`) and refuses the call with `exit 2` and one explained line when there is none; `--warn-only` is the opt-out for a hook that guards nothing, and `check-any-changed.mjs` is its only user. The trailing `|| exit 2` covers the part before the wrapper: a stale `CLAUDE_PROJECT_DIR` makes the `cd` fail, and an unresolvable anchor makes `cd ""` succeed and the wrapper not be found: 1 and 127, both non-blocking without it (DOR-2121). Fixtures: `scripts/test-run-node-hook.sh`, which also asserts all six guards are still listed, wrapped and fail-closed.

Hooks are silent on success; failures reach the model as stderr + exit 2 with file/line diagnostics — **only exit 2 blocks**, every other non-zero code is reported and ignored.

**If a guard is broken, you are not locked out.** Failing closed means a syntax error in one of the six `.mjs` guards refuses every Bash call with that file's stack trace, which reads alarmingly. The `PreToolUse` matcher is `Bash` alone, so Read, Edit and Write are untouched: fix the guard with Edit and the next Bash call goes through. Check your work with `bash scripts/test-git-guard.sh` once Bash is usable again, or from another terminal at any time.

| Event              | Hooks                                                                                   | Behavior                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------ | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PreToolUse(Bash)` | file-guard, git-guard, process-guard, merge-guard, pr-create-guard, heavy-command-guard | file-guard blocks bash access to secrets (`.env`, keys); file-tool access is denied natively via `permissions.deny` tool-scoped rules. git-guard refuses `git stash` (except `list`/`show`), `git checkout -- <path>` and the same discard spelled `git restore`; fixtures in `scripts/test-git-guard.sh`. process-guard refuses `pkill`, `killall` and group/all-process `kill` (`kill -1`, `kill 0`); kill the one PID you own instead; fixtures in `scripts/test-process-guard.sh`. merge-guard refuses admin merges (`gh pr merge --admin`, a REST `PUT .../pulls/<n>/merge`, the `mergePullRequest` mutation) and allows `gh pr merge --auto`; fixtures in `scripts/test-merge-guard.sh`. pr-create-guard refuses opening a PR any way but `scripts/open-pr.sh` (`gh pr create` and the REST and GraphQL create calls); fixtures in `scripts/test-pr-create-guard.sh`. heavy-command-guard refuses, outside `pnpm heavy`, a whole-suite or wide vitest run (a directory, a name filter, more than three files, or `xargs`), a Playwright run, a heavy `turbo` task, `tsc`, a package's own heavy script (`--filter`, `-C`, `-r`, `cd apps/…`) and a raised Node heap, and names the `pnpm heavy <command>` line to run instead; fixtures in `scripts/test-heavy-command-guard.sh`. Sessions homed outside this repo get the same guard, in DorkOS checkouts and worktrees only, through a user-level hook running `user-level-heavy-guard.sh` (fixtures: `scripts/test-user-level-heavy-guard.sh`). The five command guards parse the command line through `.claude/hooks/lib/shell-command.mjs`, and all six run through `run-node-hook.sh` so a missing node refuses the call instead of waving it through. They match command TEXT, so a line that merely names a refused command is refused too, deliberately coarse |
| `PostToolUse(W/E)` | lint-changed, check-any-changed                                                         | Workspace-scoped eslint on the edited file; `any`-type detection. All read-only. The per-edit typecheck hook (typecheck-changed) was retired on Nov 25: on apps/server it ran out of memory at Node's default heap on every edit, outside the load gate; CI typechecks every PR, and `pnpm heavy pnpm --filter <pkg> typecheck` checks one package locally.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `PostToolUse(W)`   | spec-status-sync                                                                        | Spec manifest write-through + ADR extraction/review reminders via `additionalContext`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `Stop`             | create-checkpoint (worktrees only), check-docs-changed, format-changed                  | Checkpointing skips the shared main checkout (multi-agent race); docs reminder; prettier over the working tree's changed files, once per turn                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `SessionStart`     | session-maintenance                                                                     | ≤5-line `[Harness]` digest: ADR drift, review backlog (≥10 proposed), docs/research staleness. Silent when healthy. Its one writing step, `sync-main-checkout.sh`, fast-forwards the main checkout's `main` to `origin/main` on a fresh session start (never on resume, `/clear` or compaction) when it has no tracked changes and is behind, warns instead when it is dirty or diverged, and starts a background fetch; pause it per clone with `git config dorkos.mainSync warn` (or `off`). Fixtures: `scripts/test-sync-main-checkout.sh`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

Test running is deliberately **not** a per-edit hook — the model runs targeted tests (`pnpm vitest run <path>`); the full suites run in `pnpm check verify` and in the merge queue, not in a git hook.

**Formatting is deliberately not a per-edit hook either** (changed 2026-08-24). `format-changed.sh` used to sit on `PostToolUse(W/E)` and run prettier on the one file just written. Rewriting a file the moment the model edits it makes the model's in-context copy stale, so its next string-replace edit fails to match text prettier already changed — reproduced live in this repo twice, and researched in `research/20260824_agent_post_edit_formatting_stale_context.md` (which supersedes Layer 1 of `research/20260320_prettier_formatting_ai_agents.md`). It now runs on `Stop`, once per turn, over the tree's changed files: unstaged + staged + untracked, minus deletions, minus what `.prettierignore` covers. Nothing is lost by moving it, because formatting is enforced twice further down where no agent can skip it — lefthook `pre-commit` (`prettier --write {staged_files}`, `stage_fixed: true`) and the required CI `prettier --check .` gate in `lint.yml` (DOR-485). It fails open in every direction: no prettier, no git, no changes, or a prettier crash all exit 0 silently. `async: true` was deliberately **not** carried over — it does not fix staleness, it only makes the moment of the rewrite unpredictable. The full reasoning is in the script's header; read it before putting a formatter back on the edit path.

Git hooks: lefthook (`lefthook.yml`) runs prettier and affected-only lint at pre-commit and, at pre-push, a formatting check plus fast ratchets (changelog fragments, max-lines, own-mocks, CI ledger coverage) and a check that your last push's CI has finished (neither hook typechecks or runs tests; the PR's CI does; `pnpm check preopen` and `pnpm check verify` are optional, for debugging a failure); `.claude/git-hooks/` (post-commit changelog-fragment populator — writes a fragment to `changelog/unreleased/` per commit, never edits `CHANGELOG.md`) installs via `.claude/scripts/install-git-hooks.sh`.

## ADR Pipeline

There is no `draft` status. `/adr-from-spec` scores each candidate against the 4-criteria significance rubric at extraction: score ≥2 → written as `proposed` (or `accepted` if the spec already shipped); score ≤1 → never written (listed in the summary for auditability). `/adr-review` moves proposed ADRs to accepted/deprecated/superseded/archived once implemented; `/system-release` runs it as part of release maintenance; the session-start digest surfaces backlog ≥10. `node .claude/scripts/adr-drift-check.mjs` validates manifest ↔ files.

## Component Selection

```
Invoked by name (/name)? ────────────────► SKILL (person-only: disable-model-invocation)
Needs isolated context or specific tools? ► AGENT
Teaches reusable expertise? ─────────────► SKILL
Applies only to specific file paths? ────► RULE
Must happen deterministically at events? ► HOOK
Project-wide context, every session? ────► AGENTS.md
```

Naming: entry-point skills `area-verb` (`adr-create`, `ci-status`; ADR-261213-003832); agents `domain-expert`; expertise skills `verb-ing-noun` (gerund preferred, not required); every skill's `name` matches its directory; rules `topic.md`; hooks `action-target`.

## Core Workflows

**Feature development** runs through the `/flow` plugin (capture → triage → ideate → specify → decompose → execute → verify → done), installed from the DorkOS Marketplace and projected into `.claude/` by Harness Sync (`.claude/commands/flow/`, `.claude/skills/flow__*`). Without the plugin installed, use specs in `specs/<slug>/` + `/worktree-create` for execution isolation; there is no in-repo fallback skill.

**Debugging**: `/debug-browser|types|test|api|data|logs|performance` carry the DorkOS entry points; `debugging-systematically` is the general method, and `/debug-test` and `/debug-types` load their twin skills.

**Browsing third-party sites signed in** (as the operator, never with a password): the agent browser, `dorkos browser login|status|forget` + Playwright MCP `--isolated --storage-state`. How-to and the parallel-session trap: `contributing/browser-verification.md` § The agent browser. DorkOS agents get the same guidance from the seeded `using-the-agent-browser` operating skill.

**Harness maintenance**: `/system-ask` (how do I…), `/system-learn` (experiment, then codify), `/system-update` (add/change a process), `/system-review` (audit for bloat, staleness, consistency and current-model fit), `/system-release` (release + harness-maintenance phase).

**Parallel execution**: fan out independent work as multiple Agent calls in one message; `run_in_background: true` for long tasks (completion notifies automatically). Patterns, decision framework and the landing playbook: the `orchestrating-parallel-work` skill.

## Maintaining the Harness

### Adding an Entry Point

Anything a person or agent invokes by name (`/name`) is a skill, never a file in `.claude/commands/` (ADR-261213-003832). Follow [Adding a New Skill](#adding-a-new-skill), plus:

1. Name it `area-verb` (`adr-create`, `ci-status`), never with a colon: a colon is reserved for plugin skills such as `/flow:*`.
2. Frontmatter: `name`, `description`, and where they apply `argument-hint`, `allowed-tools` and `arguments`. `$ARGUMENTS`, `$ARGUMENTS[N]` and `$N` work in the body exactly as they did in a command.
3. Add `disable-model-invocation: true` only when a person alone should start it. Leave it off when a hook, schedule, script, brief or another skill tells an agent to run it — `adr-review` is run by agents, and so is `/system-release`.
4. Shared unless it depends on Claude Code itself (`` !`cmd` `` injection, Claude-only tools or settings); then a Claude-only directory plus a `claudeOnlySkills` entry in `.agents/harness.manifest.json`.
5. When it replaces a command, delete the command and rewrite every caller in the same commit: `git grep` the old `/ns:name` and `.claude/commands/ns/` path, and search agent homes, scheduled task prompts and lane briefs too, which live outside git.

### Adding a New Agent

1. Create `.claude/agents/[category]/[name].md`
2. Include YAML frontmatter:
   ```yaml
   ---
   name: agent-name
   description: When to use this agent (include triggers)
   tools: Tool1, Tool2
   model: sonnet
   ---
   ```
3. Document in this README under Agents.

### Adding a New Skill

1. Shared (cross-harness) → create `.agents/skills/[skill-name]/SKILL.md` + symlink at `.claude/skills/[skill-name]`; Claude-only → create directly in `.claude/skills/` and list it in `.agents/harness.manifest.json` `claudeOnlySkills` (an unlisted real directory is drift). `dorkos harness sync --check` must come back clean.
2. Gerund name preferred, matching its directory; description must state concrete trigger conditions ("Use when …") — it is the retrieval index.
3. Keep SKILL.md under 500 lines; push detail to reference files (one level deep).
4. Document in this README under Skills.

### Adding a New Rule

1. Create `.claude/rules/[topic].md` with `paths:` frontmatter — **one comma-separated scalar**:
   ```yaml
   ---
   paths: apps/server/src/**/*.ts, packages/*/src/**/*.ts
   ---
   ```
2. Globs are picomatch: a bare `(…)` parses as an extglob group and silently never matches — `**/*.test.ts(x)` matches `.tsx` but not `.ts` (DOR-1559), and Next.js route groups like `(marketing)` need escaping: `\(marketing\)`. Spell alternates as `{ts,tsx}` or separate comma-entries.
3. Verify the globs match real files. Document in this README under Rules.

### Adding a New Claude Hook

1. Create the script in `.claude/hooks/[name].{sh,mjs}`; wire it in `.claude/settings.json`.
2. **Anchoring (required):** a guard that must run in any repo: `cd "${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel)}" && … || exit 2`; anything that acts on the working tree: `"${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel)}/.claude/hooks/in-project.sh" …`. Never `cd "$(git rev-parse --show-toplevel)"` alone; `scripts/test-in-project-hook.sh` fails on it.
3. **Never a bare `node` (required for `.mjs`):** write it as `.claude/hooks/run-node-hook.sh .claude/hooks/[name].mjs`, and for a guard end the line with `|| exit 2`. `node` here is nvm-managed, so off a stripped PATH a bare `node` exits 127, and 127 does not block — the hook is simply absent. The wrapper resolves node explicitly and refuses the call when it cannot. Add `--warn-only` **only** if the hook protects nothing and blocking every tool call would be worse than skipping it (`check-any-changed.mjs` is the sole case). `scripts/test-run-node-hook.sh` fails on a bare `node ….mjs` anywhere in `settings.json`.
4. **Budget:** per-edit hooks must stay ~1s warm; anything slower belongs at Stop, pre-commit, or pre-push.
5. **Plumbing:** silent on success. Failures → diagnostics on **stderr** + exit 2 (stdout is invisible to the model on most events); **only exit 2 blocks**, so never signal a refusal with exit 1. To inject context on success, emit `hookSpecificOutput.additionalContext` JSON.
6. `chmod +x`; document in this README; add options to `.claude/hooks-config.json` if configurable.

### Adding a New Git Hook

1. Create in `.claude/git-hooks/`, register in `.claude/scripts/install-git-hooks.sh`, run it to install.

**Principle — auto-git hooks must be idempotent and replay-safe.** Any hook that silently runs `git add`, `git commit --amend`, or `git stash` will eventually fire during a concurrent commit or a replay (cherry-pick/rebase). Skip when a git operation is in flight (`index.lock`, MERGE/REBASE/CHERRY_PICK state — see `create-checkpoint.sh`), and make the effect idempotent (see `changelog-populator.py`'s dedup + lock re-entry guard). Two hooks shipped without this and corrupted commits.

### Script Directory Conventions

`.claude/hooks/` = Claude Code lifecycle automation. `.claude/git-hooks/` = git automation. `.claude/scripts/` = manual utilities (id allocation, drift checks, worktree setup).

### Review Cycle

Run `/system-review` periodically (and after multi-component changes): it checks size budgets (including the 32 KiB Codex cap on `AGENTS.md`), what an agent could discover itself, rules that belong in hooks, inventory counts, broken or phantom references, skill-spec conformance, ADR drift, and staleness against the code. Evidence: `research/20261123_harness-instruction-files-best-practices.md`.

## Troubleshooting

- **Skill or command not loading** — check `.claude/skills/<name>/SKILL.md` exists (a shared skill's symlink must resolve) and its `name` matches the directory; both load at session start. A skill beats a command of the same name.
- **Hooks not running** — validate settings.json JSON; test manually: `echo '{"tool_name":"Edit","tool_input":{"file_path":"<abs path>"}}' | .claude/hooks/<hook>`; check the script is executable.
- **Rule not triggering** — its `paths:` must be a single scalar of comma-separated globs; test patterns with `find`.
- **Agent failures** — agents run isolated; check `tools:` frontmatter covers what the agent needs.

## References

- [Claude Code Best Practices](https://code.claude.com/docs/en/best-practices)
- [Effective Context Engineering for AI Agents](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- [Effective Harnesses for Long-Running Agents](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)
- [Equipping Agents for the Real World with Agent Skills](https://www.anthropic.com/engineering/equipping-agents-for-the-real-world-with-agent-skills)
- [Writing a Good CLAUDE.md](https://www.humanlayer.dev/blog/writing-a-good-claude-md)
