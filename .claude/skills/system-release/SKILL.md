---
name: system-release
description: Ship a DorkOS release through the daily release workflow — check and curate what goes in, cut (or let the 12:07 UTC cut run), get QA's GO, move the release step by step to npm and every surface, then the notes, blog post and feedback sweep
argument-hint: '[patch|minor|major|X.Y.Z] [--dry-run]'
allowed-tools: Bash, Read, Write, Edit, Glob, AskUserQuestion, Agent
---

# System Release

Every DorkOS release ships through one path: the `daily-release.yml` workflow on GitHub. There is no release from a laptop. This skill is how a release lead checks what goes in, starts or watches the cut, gets the sign-offs, moves the release along, and does the human parts the workflow can't (the notes, the blog post, the feedback sweep).

## How a release ships

1. **Cut.** `daily-release.yml` picks the release point **P**, a commit on `main`. It writes the release commit (version bump, compiled changelog) on top of P, cuts `release/vX.Y.Z` at P, and opens the release PR into that branch with auto-merge on. It runs by itself at 12:07 UTC, or by hand (6.2).
2. **Tag.** Once the release PR has merged and the ship gate says `SHIP` for P (QA's GO included), the workflow tags the branch tip `vX.Y.Z` and starts the native artifact build.
3. **Publish.** Once that artifact is green, `release-publish.yml` publishes all three npm packages with npm's Trusted Publisher. No token exists: tokens are turned off on `dorkos`, `@dork-labs/cloud-api` and `@dork-labs/connector-providers`. It also writes the public release record.
4. **Surfaces.** The draft GitHub Release (notes from the tag's changelog section), then the desktop apps and the Docker images. Then Homebrew.
5. **Back-merge.** The merge-tail app opens `release-backmerge/vX.Y.Z` into `main`. It is the only PR that may change `VERSION` on main (`release-window` rule 2). The next cut waits until it lands.

Each workflow run takes at most one step, then stops. Main never freezes for a release: other PRs keep merging, and the gate proves P itself.

**Never:**

- Run `pnpm publish:cli`, `pnpm run publish:cloud-api` or `pnpm run publish:connector-providers`, or `npm publish`, from a Mac. The Mac has no npm login, and npm refuses tokens on all three packages.
- Open a PR on `main` that changes `VERSION`. `release-window` refuses every one except the proven back-merge.
- Tag by hand, or push a `v*` tag.
- Set `MERGE_FREEZE` for a release. It is the incident brake only.
- Dispatch `release-publish.yml` with a bare `gh workflow run`. The daily release starts it.

**The switches** (repository variables and issues):

| Switch                          | What it does                                                                                                         |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `DAILY_RELEASE_LIVE=on`         | The workflow writes. Off, every run is a dry run that only writes its plan to the run summary.                       |
| `DAILY_RELEASE_HOLD` (any text) | No new cut, daily or dispatched. A release already in flight still advances. Setting or lifting it is the PM's call. |
| An open `release-hold` issue    | Same as the hold. A rollback opens one; close it once the fix is on main.                                            |

Read them with `gh variable get DAILY_RELEASE_LIVE -R dork-labs/dorkos` and `gh variable get DAILY_RELEASE_HOLD -R dork-labs/dorkos`.

## Arguments

- `$ARGUMENTS` — optional bump type or version, plus optional flags:
  - _(no argument)_ — **auto-detect** the bump from the fragments and commits
  - `patch` / `minor` / `major` — that bump
  - `X.Y.Z` — that exact version (it must be above npm's latest and the highest tag)
  - `--dry-run` — plan only: run Phases 2-4 and a rehearsal (6.2), write nothing

## Semantic Versioning

| Bump Type | When to Use                                  | Example        |
| --------- | -------------------------------------------- | -------------- |
| **MAJOR** | Breaking changes to user config or workflows | 0.1.0 -> 1.0.0 |
| **MINOR** | New features, backward compatible            | 0.1.0 -> 0.2.0 |
| **PATCH** | Bug fixes, documentation updates             | 0.1.0 -> 0.1.1 |

`scripts/release/release-commit.ts` picks the version on a cut. It raises it to the newest `CONFIG_MIGRATIONS` key above the last release, and refuses one that is neither the next patch nor the next minor. A major needs `confirm=true` on the dispatch.

---

## Phase 1: Parse Arguments

Work out the **bump type** (`patch`, `minor`, `major`, an exact version, or **auto**, the default) and whether `--dry-run` is set.

---

## Phase 2: Pre-flight Checks

Everything here reads `origin/main`. Fixes land as ordinary PRs on `main` **before** the cut, because the cut compiles whatever `main` holds at P. Work in your own worktree, never the shared checkout.

```bash
git -C <repo> fetch origin main
git -C <repo> rev-parse origin/main            # pin this SHA; paste it literally below
git -C <repo> show origin/main:VERSION         # the last released version
npm view dorkos version                        # must match VERSION; if not, a release is in flight
```

### Check 4: Is a release already in flight?

```bash
gh run list -R dork-labs/dorkos --workflow daily-release.yml -L 5
git -C <repo> ls-remote origin 'refs/heads/release/v*' 'refs/heads/release-backmerge/v*'
```

Read the newest run's `plan` log for its `Decision:` line. What it means:

- `CUT`: nothing in flight; the next cut can run.
- `WAIT DAILY_RELEASE_HOLD is set` or `WAIT the release-hold issue … is open`: nothing in flight, and no cut until the hold goes.
- `NONE` (on an `advance`): nothing in flight.
- `REFUSE …`: the run read something it will not act on; the line says what.
- Any other `WAIT`, or `TAG`, `PUBLISH`, `SURFACES`, `HOMEBREW`, `BACKMERGE`, `REBACKMERGE`, `RESUME`, `ROLLBACK`: a release is still moving. Finish it first (6.3).

A new cut waits until main's `VERSION` matches npm.

### Check 5: Changelog completeness

Compare the commits since the last tag against the **fragments in `changelog/unreleased/`** on `main` (one file per change; see `changelog/README.md`). Categorize missing commits by conventional commit type: `feat:` → Added, `fix:` → Fixed, `refactor:`/`perf:` → Changed, `BREAKING CHANGE` or `!` → Breaking; `docs:`/`style:`/`test:`/`build:`/`ci:`/`chore:` are skipped (not user-facing by default — hand-author a fragment if one genuinely is). This is a **backstop, not the primary gate**: the `changelog-fragment-check` PR workflow already fails any user-facing PR that lacks a fragment (unless labeled `skip-changelog`), so anything surfacing here is a `skip-changelog` opt-out that turned out user-facing, or an infra-scoped commit (e.g. `fix(ci):`) the analyzer flags by type but that is correctly fragment-less. Judge each on whether it changes something a user can see or do.

```bash
git -C <repo> log v<last version>..origin/main --oneline
git -C <repo> ls-tree --name-only origin/main changelog/unreleased/
```

**If missing entries exist**, report which commits are unrepresented (grouped by category, with short SHAs) and ask via AskUserQuestion:

```
header: "Backfill"
question: "Add missing entries to changelog before releasing?"
options:
  - label: "Yes, add all missing entries (Recommended)"
    description: "Lands the missing fragments in a PR on main before the cut"
  - label: "No, release with current fragments"
    description: "Use only the fragments already in changelog/unreleased/"
  - label: "Cancel and edit manually"
    description: "Exit so you can add fragments yourself"
```

If backfilling: write one fragment per missing change under `changelog/unreleased/` (`/changelog-backfill --apply` does this), rewritten to be user-friendly per the `writing-changelogs` skill (focus on what users can DO, imperative verbs, benefits over mechanisms), and land them in a PR before the cut.

**If both `changelog/unreleased/` and the commit history are empty** since the last release, **STOP** — there is nothing to release.

### Check 6: Config schema migration drift

Verify that any changes to the user-config schema since the last release have a paired `conf` migration. Missing migrations silently break upgrades for existing users, so catch it here before the cut.

Two parts of this are code (DOR-5123), so this check is a second look rather than the only one: every PR runs `scripts/config-migration/check-config-migration.ts` in the required `typecheck` job, and `release-commit.ts` raises the version to the newest `CONFIG_MIGRATIONS` key above the last release. A config migration that changes, moves or deletes stored data also needs the PM's GO on its pull request (6.1).

**Do this check inline in the main context (no subagent).** The diff is small (usually <500 lines) and the judgment calls ("is this an added field with a default? a rename? a type change?") benefit from full project knowledge.

**Ordering with auto-detect mode:** Steps 1 and 2 below (detect drift, classify changes) can run here regardless of bump mode. Steps 3 and 4 (check for a matching migration at the target version, present findings, scaffold) require `NEXT_VERSION` — computed in Phase 1 for explicit bumps, in Phase 3 for auto-detect. **If auto-detect is in play, run Steps 1-2 here and defer Steps 3-4 until immediately after Phase 3, before Phase 4.**

#### Step 1: Detect drift

```bash
git -C <repo> diff v<last version>..origin/main -- \
  packages/shared/src/config-schema.ts \
  apps/server/src/services/core/config-manager.ts \
  apps/server/src/services/core/config-migrations/
```

If the diff is empty → skip the rest of this check.

#### Step 2: Analyze the diff

Read `apps/server/src/services/core/config-migrations/index.ts` and extract the current `CONFIG_MIGRATIONS` keys (semver strings; the newest is the last entry in the table). `projectVersion` is set in `apps/server/src/services/core/config-manager.ts` from `SERVER_VERSION`.

Classify each hunk of the diff:

- **Added field with a `.default(...)`** — `conf`'s defaults-merge handles this automatically on next instantiation. Usually no migration needed.
- **Added field without a default** — will crash `USER_CONFIG_DEFAULTS` import. Block the release and tell the user to add a default.
- **Removed field** — migration needed (clean up stale user data).
- **Renamed field** (paired add + remove with similar name/type) — migration needed (move user's value from old key to new key).
- **Type change** (e.g., `z.number()` → `z.string()`) — migration needed (transform stored values).
- **Default value change** — **sometimes** needs a migration. If users can have set an explicit value, leave theirs alone. If the default was never user-settable, no migration needed.
- **TSDoc-only / comment-only changes** — no migration needed.

#### Step 3: Check for existing migration at the target version

Check the `migrations` block for an entry keyed to `NEXT_VERSION`. If present, display its body verbatim so the user can confirm it's correct.

#### Step 4: Present findings

Report: files changed, per-hunk classifications with reasons, whether a migration is required, and whether one already exists for `NEXT_VERSION`. Then follow one of three flows.

#### Flow A — migration needed, none exists

Draft a scaffolded migration based on the detected changes. Keep it idempotent (always guard with `store.has()`). Example shape:

```typescript
// Proposed migration (append to CONFIG_MIGRATIONS in apps/server/src/services/core/config-migrations/index.ts)
'[next_version]': (store) => {
  // Auto-scaffolded during /system-release for v[next_version]
  // Review carefully before accepting.
  if (store.has('mesh.legacyMode')) {
    store.delete('mesh.legacyMode');
  }
  // `server.timeout` added with a default — conf's defaults merge handles
  // the new-key case automatically; no explicit migration needed for it.
},
```

Use AskUserQuestion:

```
header: "Config Migration"
question: "Schema changes detected without a matching migration. What would you like to do?"
options:
  - label: "Yes, add the scaffolded migration (Recommended)"
    description: "Appends to CONFIG_MIGRATIONS in config-migrations/index.ts and lands it in a PR on main before the cut"
  - label: "Let me write it myself"
    description: "Pauses the release so you can edit config-migrations/ manually, then re-run"
  - label: "No migration needed (I know what I'm doing)"
    description: "Skip. Use only for type-only or no-op schema changes"
  - label: "Cancel release"
    description: "Abort without making changes"
```

**On "Yes, add the scaffolded migration":**

1. Append the migration entry to the bottom of the `CONFIG_MIGRATIONS` table in `apps/server/src/services/core/config-migrations/index.ts`, keyed to `[next_version]`. A named helper it calls goes at the bottom of `config-migrations/v0-90-onward.ts`, imported into `index.ts`. Do NOT touch `projectVersion` — it's sourced from `SERVER_VERSION` (see `lib/version.ts`) and moves when the release commit bumps `VERSION`.
2. **Pin the new key.** A new migration is unpinned until it is listed in `apps/server/src/services/core/__tests__/merged-migration-hashes.ts`, and CI fails while it is (DOR-1222 — a merged body is frozen, so it is recorded the moment it exists). Run `pnpm vitest run apps/server/src/services/core/__tests__/config-manager.test.ts -t 'hashes to what it was pinned at'`; the failure prints the exact `'[next_version]': '<hash>'` line to add. Add it, then re-run until green.
3. Land `apps/server/src/services/core/config-migrations/` and `apps/server/src/services/core/__tests__/merged-migration-hashes.ts` in a PR on main (`chore(release): config migration for vX.Y.Z`, through `scripts/open-pr.sh` like any PR) and wait for it to merge before the cut. A key ahead of main's `VERSION` stays dormant until the release commit bumps `VERSION`.
4. Log the scaffold action for the final report: `✓ Auto-scaffolded config migration for v[next_version]`.

**On "Let me write it myself":** exit cleanly, telling the user to add a migration entry keyed to `'[next_version]'` in `CONFIG_MIGRATIONS` and its pin in `__tests__/merged-migration-hashes.ts` (no need to touch `projectVersion`; see `.claude/skills/adding-config-fields/SKILL.md`), then re-run `/system-release`.

**On "No migration needed":** log the acknowledgment and continue. Include in the final report: `⚠ Config schema changed but user declined migration (acknowledged)`.

**On "Cancel release":** exit with no changes.

#### Flow B — migration needed, matching entry exists

Show a one-line confirmation that the migration for `v[next_version]` already exists (with a brief summary of its body) and continue. No user interaction needed.

#### Flow C — changes are safe (no migration needed)

Applies when all detected changes are "added field with default" / TSDoc-only / comment-only. Show the classifications, then ask a single confirmation ("Proceed without a migration?" / "No, I want to add one manually") in case the user's intent differs from the classifier's reading.

#### Known limitations

- **Cross-file renames** (a field moved from one nested object to another) surface as paired add + remove with different paths. The classifier may miss the connection. Use "Let me write it myself" if you spot this.
- **Schemas imported from outside the watch list** won't show up in the diff. Today all DorkOS user-config sub-schemas (e.g., `LoggingConfigSchema`, `OnboardingStateSchema`) live inline in `packages/shared/src/config-schema.ts`, so this is theoretical. If a future refactor moves a sub-schema into a separate file, add that file to Step 1's `git diff` path list.

### Check 7: DB schema and committed migrations agree

```bash
bash scripts/assert-migrations-current.sh
```

Belt-and-braces, seconds, deterministic. CI's `db-check` workflow (a required check) already gates this on every PR and merge group, but the release ships whatever `main` holds at P — an admin merge or a gap in protection could still land a schema change whose Drizzle migration was never committed, and users would boot a server whose code disagrees with their database. The script regenerates migrations and fails when the committed `packages/db/drizzle/` doesn't match `packages/db/src/schema/`.

**If it fails, STOP**: run `pnpm --filter @dorkos/db db:generate` on a real terminal (a column rename needs an interactive answer drizzle-kit refuses to guess), review and land the migration through a PR, then re-run the release. Nothing here is release-versioned — Drizzle migrations are numbered and apply at server boot — so there is no per-version key to verify and nothing to scaffold; the migration just has to exist on `main`.

### Check 8: The Agent browser's fallback Chromium is within 30 days of stable

The cut runs this check itself on P's pin and refuses on a failure, so a local run only tells you early:

```bash
pnpm check:chromium-age
```

When a person has no Google Chrome, the Agent browser and its plain sign-in window run the Chromium build pinned in `apps/server/src/services/session/local-browser/playwright-backend.ts` (`LOCAL_MANAGED_CHROMIUM_VERSION`), and a person may type a password there. That pin moves only when a release bumps Playwright. The check counts the days since the next Chromium milestone first reached stable (Chromium Dash's schedule) and fails past 30: Security's condition for the sign-in window hiding Chromium's "only for automated testing" bar (DOR-3876).

**If it fails (exit 1)**: land a Playwright bump that moves the pin, then cut. **Exit 2** means it could not read the pin or Chromium Dash; re-run it, and never treat a check that could not measure as a pass.

---

## Phase 3: Version Analysis

### If explicit bump type provided (patch/minor/major/X.Y.Z)

Calculate the next version directly from the last released version and proceed to Phase 4.

### If auto-detect needed (no bump type)

**Dispatch a `context-isolator` agent** (model: haiku) to analyze changes and recommend the bump. This keeps changelog parsing and commit analysis out of the main context.

Agent prompt — instruct it to:

1. Read every fragment in `changelog/unreleased/` (each file holds one or more `### Category` sections with bullets, optionally preceded by `covers:` frontmatter that is PR-check metadata, never changelog content), noting which categories have content across all fragments.
2. Run `git log v[last version]..origin/main --oneline`; count commits by conventional type; look for `BREAKING CHANGE` / `!` markers.
3. Apply detection rules — **MAJOR**: changelog contains "Breaking" or `### Removed` has content, or commits have breaking markers. **MINOR**: `### Added` has content or `feat:` commits exist. **PATCH**: only fixes/chores/docs.
4. Rewrite each changelog entry to be user-friendly (what users can DO, imperative verbs, benefits — e.g. "Open project folders without manual setup", not "Add workspace_manager.py for auto workspace setup").
5. Return in this exact structured format so the orchestrator can parse it:

```
RECOMMENDED_BUMP: [MAJOR|MINOR|PATCH]
NEXT_VERSION: [X.Y.Z]

CHANGELOG_SIGNALS:
- Added/Changed/Fixed/Removed counts, Breaking: yes/no

COMMIT_SIGNALS:
- Total commits, counts by type, breaking markers: yes/no

REASONING:
[1-2 sentences]

CHANGELOG_CONTENT_RAW:
[The raw fragment bullets, grouped by category]

CHANGELOG_CONTENT_IMPROVED:
[User-friendly rewritten entries]

RELEASE_THEME:
[1 sentence — the focus of this release]

RELEASE_HIGHLIGHTS:
[2-3 most significant changes with benefit explanations]
```

Include the last released version and its tag in the prompt. Parse the response for the recommendation, signals, reasoning, changelog content, theme, and highlights.

---

## Phase 4: Curate, Present, and Confirm Only on a Major

### Curation: audience and intra-release fixes

The cut compiles every fragment on `main` at P as it stands. So curation happens **before the cut**, as one PR on `main` that edits or deletes fragments. Two classes of bullet slip past the PR gate and must be caught here. Classify every bullet across the fragments in two passes:

**Pass 1 — audience.** The changelog's reader operates DorkOS. A bullet describing work only a DorkOS _builder_ notices — test coverage, CI/build tooling, harness or contributor-doc changes, internal code moves — is **dropped** whatever its category, even when curation has dressed it in user language (the `writing-changelogs` skill's "audience test"). The tell: nothing an operator sees or does changed. These exist because the `fragment-present` gate keys on commit type, so builder-only `feat:`/`fix:` work that skipped the `skip-changelog` label minted a fragment anyway.

**Pass 2 — fixes to unreleased changes.** A `### Fixed` bullet belongs in the notes only if a user could have hit the bug:

- **Fixes pre-existing behavior** — the buggy behavior existed at the last tag → **keep**.
- **Fixes behavior introduced this cycle** — the change that introduced the bug is itself in this release; typically its `### Added`/`### Changed` entry sits in the same fragment set, and `git log v[last version] -- <path>` settles ambiguous cases → **drop**. If the fix changed what a user should _know_ about the feature (a limitation lifted, behavior that settled differently than the feature's entry says), **fold** that substance into the feature's entry instead of keeping a separate Fixed line.

**Unsure in either pass → keep.** Over-including is harmless; wrongly dropping a real entry is not.

With a large fragment set (~30+ fragments), delegate classification to a `context-isolator` agent: give it the last tag and `changelog/unreleased/`, and have it return a keep/drop/fold verdict per bullet with a one-line reason each, labeling audience drops and intra-release-fix drops distinctly. Judgment stays here — spot-check any drop that names a surface you know predates the last tag, and any audience drop naming a surface operators do touch.

Land the verdicts as a `docs(changelog): curate fragments for vX.Y.Z` PR (delete a dropped fragment, edit a folded one). The 12:07 UTC cut does not wait for it, so land it before the slot, or cut by hand once it merges.

### Present the plan

Present the release plan compactly: current → new version, bump type and reasoning, the changelog/commit signals, the changes to be released, the curation outcome (kept/dropped/folded counts **plus the dropped bullets themselves**, so a wrong drop is visible before it happens), any migration or other item that needs the PM's GO (6.1), and the steps ahead (curation PR → cut → QA's GO → tag → npm → surfaces → back-merge → notes PR → links gate → sweep).

If `--dry-run`, run a rehearsal (6.2) and **STOP** there.

**Otherwise, branch on the resolved bump type:**

- **PATCH or MINOR** — proceed; do **not** prompt. The plan is shown for visibility, not approval. (To override a bump you disagree with, cancel and re-run with an explicit `patch` / `minor` / `major` argument.)
- **MAJOR** — a major release is breaking, so confirm before proceeding. Use AskUserQuestion:

  ```
  header: "Confirm Major"
  question: "This is heading out as a MAJOR release (vX.Y.Z). Ship it as major?"
  options:
    - label: "Yes, MAJOR is correct (Recommended)"
    - label: "No, make it MINOR"
    - label: "No, make it PATCH"
    - label: "Cancel"
  ```

  If the user downgrades the bump type, recalculate the version (and re-run Check 6 Steps 3-4 if the target version changed), then proceed. A major needs the PM's GO (it breaks something) and `confirm=true` on the cut.

---

## Phase 5: Harness Maintenance (before the cut)

A release is the natural checkpoint for the decision/docs/research records. Land these on `main` before the cut so the release carries a curated record:

1. **ADR lifecycle** — run `/adr-review` scoped to specs implemented since the last tag (or `--all` if the proposed backlog is small). Accept implemented proposed ADRs, deprecate stale ones.
2. **Docs reconciliation** — run `/docs-reconcile --since "<last tag date>"` to catch developer-guide and external-doc drift from the changes going into this release. Apply high-priority updates now; note deferred items in the final report.
3. **Stamp maintenance markers** with the current date so the SessionStart nags reset:

   ```bash
   date -u +"%Y-%m-%dT%H:%M:%SZ" > docs/.last-reviewed
   date -u +"%Y-%m-%dT%H:%M:%SZ" > research/.last-curated
   ```

---

## Phase 6: Execute Release

### 6.1: Who says go

**Who says go for a daily release (PM, Dec 29).** A daily release ships on QA's
GO at the exact P plus the gate's SHIP. A green `release-qa.yml` run counts as
QA's GO by itself, and QA doesn't hold it for the PM.

**The PM's GO** is a comment on the pull request, naming its merged head, from an
account with OWNER, MEMBER or COLLABORATOR standing and carrying the PM agent's
provenance line (`contributing/ci.md`, "The PM's GO"). It counts for the release too, unless it
says otherwise. There is no separate PM GO naming P. It is needed for:

- a permission, trust or auth change;
- a migration that changes, moves or deletes stored data (one that only adds
  tables, columns or indexes needs none);
- a breaking change or removed feature;
- a changed default;
- a public claim (pricing, sharing, privacy).

No code checks this. The release lead looks through the range before each cut,
and holds the cut if one of those merges has no PM GO.

**The second look, right after the cut.** The daily cut picks P itself, so a merge
can land between the first look and P. Look at every merge since the first look, up
to P. If one needs the PM's GO and has none:

1. **Stop the tag at once**, before you ask anyone:
   `gh variable set DAILY_RELEASE_LIVE -R dork-labs/dorkos --body off`.
   `DAILY_RELEASE_HOLD` doesn't help here: it stops only new cuts.
2. **Let any `daily-release` run in progress finish, then check for the tag.** A run
   reads the switch while it plans, so one already past its plan can still tag.
   With the tag made, the switch still stops npm: the publish starts in a later run.
   It doesn't stop the Community image, which builds as soon as the tag is pushed,
   or a Release Publish run that has already started.
3. **Tell the PM.** The PM answers with a GO on the pull request, or with what has
   to change first.
4. **Only after that answer allows it**, turn the switch back on (`--body on`) and
   run `action=advance` once (6.3).

While the switch is off, never dispatch `release-publish.yml` by hand: it doesn't
read the switch. This is the only case where the release lead turns the switch off
without asking the PM first.

**Every release needs QA and Security to have passed P itself** (DOR-5689).
However few commits the release holds, the gate refuses without both:

- **QA's GO, always, one of two ways.** Either a green `release-qa.yml` run for
  this version, P and release-branch tip (a pick that lands later moves the
  tip, and the old run stops counting), or a comment from the repo's owner, a
  member or a collaborator, carrying QA's agent provenance line, with this line
  on a line of its own:
  `dorkos-qa-go v1 repo=dork-labs/dorkos version=X.Y.Z p=<full 40-hex P>`
- **Security, one of two ways.** Either Security's signed marker
  `dorkos-security-release-ok v1 repo=dork-labs/dorkos version=X.Y.Z p=<full 40-hex P>`,
  or the gate's own read of every merge since the previous release: each has a
  passing `pr-gates` at its merged head (read run by run, so a hand or admin
  merge that skipped the queue is caught and named), a passing
  `security-verdict` or Security's signed review there, and Security's CHECKED
  marker where it set conditions. A range too long for the gate to read needs
  the RELEASE-OK.

The GO and the RELEASE-OK go on any of the 10 newest issues labelled
`release-ok`, open or closed; one issue per release keeps them together. One for
another commit, another version or a short SHA does not count, with one
exception: a rollback to a commit that already shipped reuses the GO that
version got for that same commit, if it is still on one of those issues. Ask
Security for a RELEASE-OK only when the gate says the range needs it. When the
gate refuses, it names what is missing and the P it wanted.

**A GO posted by hand, exactly as the gate reads it.** QA gets this same text. A
green `release-qa.yml` run needs none of it.

1. **Where:** a new comment on an issue labelled `release-ok`, one of the 10
   newest, open or closed. The `QA GO needed: vX.Y.Z at <P>` issue is the
   one to use. Not the issue body, not a PR, not a room.
2. **Who:** an account with OWNER, MEMBER or COLLABORATOR standing on the
   repo, and the comment must also carry DorkOS QA's agent provenance line on a
   line of its own: `<!-- agent:provenance {...} -->` (or the older
   `flow:provenance` name) whose `"agent"` is
   `dork:agent:01M57RQ2F88MFMBCEQF1CF70DH`. Every agent posts through the same
   GitHub login, so that line says which agent posted it. Build it with
   `pnpm exec tsx scripts/provenance/provenance-line.ts --visibility public`.
3. **The line:** on a line of its own (spaces around it are fine), exactly
   `dorkos-qa-go v1 repo=dork-labs/dorkos version=<X.Y.Z> p=<P>`, with
   `<X.Y.Z>` the version with no `v`, and `<P>` all 40 lowercase hex
   characters of the commit QA checked. Other lines in the same comment are
   fine.
4. **What does not count:** a short SHA, another version, another repo, any
   other words or backticks on the same line, or a comment over 16,384
   characters. A line of its own inside a code block does count, so never
   quote the line when asking for a GO.
5. **When the release moves off it:** a GO names one commit. If a manual cut
   ends up at another P (main moved after QA checked, as #5538 did after
   0.151.0's P), the gate refuses, names the commit QA checked and every PR
   that merged after it, and asks QA to check the new P. Main never freezes
   for a release; this is how the gate holds the line.
6. **After posting:** close the `QA GO needed` issue. The release tags on its
   next run.

### 6.2: The cut

**The daily cut** runs at 12:07 UTC (a backstop run after CLI Smoke Test catches a late or dropped cron). It picks P itself: the newest `main` commit of the last 48 hours whose full browser run on main is green and that `scripts/release-gate.sh` can cut (on main, not reverted, every required check green in the merge queue, Security's checks passed; QA's GO comes after the cut). Nothing to do but watch it and check its plan.

**A manual cut**, for a chosen version or P, on the PM's go:

```bash
gh workflow run daily-release.yml -R dork-labs/dorkos --ref main -f action=cut -f version=X.Y.Z -f p=<full 40-hex P>
```

- `version` and `p` are each optional; left out, the workflow picks them. `p` must be one the gate can cut.
- Add `-f confirm=true` only for a new major.
- A manual cut takes the day's slot, so no daily cut follows it that day. The day is the UTC day: a cut started by hand after 18:00 Chicago time (00:00 UTC) uses up the next day's 12:07 UTC slot. 0.154.0, cut by hand at 00:56 UTC on Dec 16, meant no daily cut ran that day.
- It is refused while anything is in flight, or while the hold is set. Lifting the hold is the PM's call; only the PM lifts it.

**A rehearsal** writes nothing and shows the next cut's plan, then replays the steps after npm for the newest version on npm:

```bash
gh workflow run daily-release.yml -R dork-labs/dorkos --ref main -f action=cut -f rehearse=true
```

**What the cut writes** (`scripts/release/daily-release-cut.sh`, with the merge-tail app's token):

1. The release commit on `release-commit/vX.Y.Z`, one parent P, built by `scripts/release/release-commit.ts`: the version in `VERSION` and the five `package.json` files, the openapi `info.version`, the compiled `CHANGELOG.md` and `docs/changelog.mdx` sections, the archive roll past the 10-version cap, and the fragment deletions.
2. `release/vX.Y.Z` at P.
3. The release PR `release-commit/vX.Y.Z` → `release/vX.Y.Z`, with auto-merge on at exactly that commit.

A run that stops part way is safe: the next run resumes it (`RESUME`, or `ROLLBACK` again for a rollback). A resumed cut is still a cut, so it waits while the hold is set.

**Read every run's plan.** Its `plan` job log prints `Decision:` and, on a cut, `Pick:`. The run summary names the version, P and the plan.

```bash
gh run view <run-id> -R dork-labs/dorkos --log | grep -E "Decision: |Pick: "
```

Right after the cut, send QA the version and the full P and ask for its GO; never paste the GO line itself when you ask (on a line of its own it counts). Then take the second look for merges that need the PM's GO (6.1). Once the release PR has merged and the tag waits for QA's GO alone, the next run opens (or finds) a `release-ok` issue titled `QA GO needed: vX.Y.Z at <P>` and links it from its summary: QA posts the GO there.

### 6.3: Move it along

Once the slot is taken, nothing moves the release until the next day's slot. Move it one step at a time, each after the step before has finished:

```bash
gh workflow run daily-release.yml -R dork-labs/dorkos --ref main -f action=advance
```

| Step          | Runs when                                                  | What it does                                                                                                         |
| ------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `TAG`         | the release PR merged and the gate says `SHIP` for P       | tags the `release/vX.Y.Z` tip `vX.Y.Z`, starts the native artifact build (about 10 min)                              |
| `PUBLISH`     | the native artifact is green and the version is not on npm | dispatches `release-publish.yml`: the gate again, then npm for all three packages, keyless, with provenance          |
| `SURFACES`    | on npm, and no desktop or Docker run for the tag yet       | the draft GitHub Release from the tag's changelog section, then `desktop-release.yml` and `publish-docker.yml`       |
| `HOMEBREW`    | the desktop release published with its `.dmg`              | dispatches `update-homebrew.yml`                                                                                     |
| `BACKMERGE`   | no back-merge PR yet                                       | picks the release commit onto main, stamps the agent release notes, opens `release-backmerge/vX.Y.Z` with auto-merge |
| `REBACKMERGE` | the back-merge PR conflicts with main                      | closes it so the next run back-merges onto main's new tip (twice at most, then it opens an issue)                    |

The hold never stops these six steps: never lift it to move a release along. It does stop a cut that has to resume (6.2); lifting it for that is the PM's call.

A `WAIT` decision names what is not done yet (the release PR still open, the tag waiting for QA's GO, the artifact still building, a publish running). Dispatch again once it is. A `REFUSE` or a failed step opens one issue saying why and writes nothing for that step. Fix the cause and dispatch `action=advance` again.

**If main moved fast, P's full run may never have run.** The `browser-test` and `test` push runs on main share one concurrency group per workflow that does not cancel a running run, but a newer push replaces a _pending_ one. When PRs merged right after P, the gate refuses with no green full run on P. Find P's run (`gh run list -R dork-labs/dorkos --workflow browser-test.yml --commit <P>`, and the same for `test.yml`); if it shows `cancelled`, re-run it with `gh run rerun <run-id>`. A re-run stays a `push` run on P, which is what the gate counts. Never dispatch it with `gh workflow run`: a dispatch run does not count. The re-run joins the same group, so a merge that lands while it is still pending replaces it again: re-run when the merge queue is empty (`gh api graphql -f query='{repository(owner:"dork-labs",name:"dorkos"){mergeQueue(branch:"main"){entries{totalCount}}}}' --jq .data.repository.mergeQueue.entries.totalCount` prints `0`), and watch it until it shows `completed` and `success` (`gh run watch <run-id>`).

### 6.4: Check what shipped

**npm takes ~10-15 minutes to make the ~19 MB package fetchable.** A green publish run means accepted, not live. `publish-docker.yml` waits up to 30 minutes for it (DOR-1606); if it still times out, re-run the failed job once npm answers.

```bash
npm view dorkos@X.Y.Z version
npm view @dork-labs/cloud-api@X.Y.Z version
npm view @dork-labs/connector-providers@X.Y.Z version
```

All three must print `X.Y.Z`. The three are versioned in lockstep and publish together or not at all: the hosted side installs `@dork-labs/cloud-api` and `@dork-labs/connector-providers` from public npm at the app's version.

**The tag is the release commit on P.** Prove it:

```bash
git -C <repo> fetch origin tag vX.Y.Z
git -C <repo> rev-parse vX.Y.Z^1   # must print P, the commit QA's GO names
```

A different SHA means the tag moved: stop, and tell Security and the PM before anything else.

**The release record.** Release Publish leaves one closed issue titled `Released vX.Y.Z`, labelled `release-record` (`scripts/release-record.sh`). Check it exists; never write a second one.

### 6.5: Media — freshness check, shot selection, and archive

Product media (screenshots and loops) gets embedded in this release's notes and blog post. This step catches a stale capture before it ships an out-of-date screenshot, picks the shots worth embedding, and freezes exactly those under the version label so the URLs written in 6.6 and 6.7 resolve forever. Read `apps/e2e/capture/README.md` and `changelog/README.md` (media section) if unfamiliar with the pipeline. Do it in your own worktree off current `main`.

#### a. Freshness check

Read the currently published manifest's provenance:

```bash
jq -r '.generatedAt' apps/site/public/product/manifest.json
jq -r '.runId' apps/site/public/product/manifest.json
```

List UI-affecting commits since that capture ran:

```bash
git log --since="<generatedAt>" --oneline -- apps/client
```

List shots exempt from staleness nagging — human overrides (`source: "manual"` in the manifest) are curated on purpose and don't go stale the way an automated capture does:

```bash
jq -r '.assets[] | select(.source == "manual") | .surface' apps/site/public/product/manifest.json | sort -u
```

If the commit list is non-empty **and** this release's changelog section (`## [X.Y.Z]` at the tag) contains a user-visible UI change, the manifest is stale for that change's surface — unless that surface appears in the manual-override list above, in which case skip the nag for it.

**If a stale, non-exempt surface exists**, re-capture before continuing:

```bash
pnpm --filter @dorkos/e2e capture
```

Then re-read the manifest (`generatedAt`, `runId`) and re-run this check before moving to shot selection.

#### b. Shot selection

From the release's changelog section and the underlying feature work, pick the shots worth embedding, matching each candidate to a `shots[].id` in `apps/site/public/product/manifest.json` (or `apps/e2e/capture/shots.ts`):

- **GitHub release notes** (6.7): 1-3 hero shots — the release's most significant, most visual changes.
- **Blog post** (6.6): more may be embedded, one per highlight where it helps show rather than just tell.

If a shipped feature has no shot yet, do not invent a placeholder or link a nonexistent file — note it in the Phase 7 report as a follow-up (e.g. "add a shot for X") and leave that highlight text-only.

#### c. Archive

Freeze exactly the shots selected in (b) — and only those — under the version label, so the URLs embedded in (d) keep resolving after the next capture run overwrites the live assets:

```bash
pnpm --filter @dorkos/e2e capture:archive vX.Y.Z --shots <comma-separated-shot-ids-from-step-b>
```

This writes `apps/site/public/product/archive/vX.Y.Z/` (the shot files plus an archive manifest). It ships in the **notes PR** (6.6) with the blog post. **Repo-size discipline**: never omit `--shots` to archive the full set "just in case" — archive only what a note actually embeds.

#### d. Embedding rules

GitHub renders PNG/GIF inline in release-note markdown but does **not** play `.webm` inline — a bare webm link renders as a dead link in most markdown viewers. So, for every shot embedded in release notes or the blog post:

- Embed the shot's **poster PNG**, never the loop file: `archive/vX.Y.Z/<shot-id>-dark.png` for a loop shot (its poster) or `archive/vX.Y.Z/<shot-id>-light.png` for a still-only shot.
- Link the image (or a line beneath it) to the motion version: the docs page that embeds `<ProductShot id="<shot-id>" />` if one exists, otherwise the matching `/features/<slug>` section on dorkos.ai. Never link directly to a bare `.webm` URL as the "see it move" affordance — always route through a page that renders it in the shared frame.
- Use the **archived** absolute URL, `https://dorkos.ai/product/archive/vX.Y.Z/<shot-id>-<theme>.png` — never the live `/product/<file>` path in a release note. The live path repoints to the next capture run and would silently change what an old release note shows.

#### e. Feature catalog prompt

Checklist — answer before continuing:

- Does this release ship a feature that belongs in the marketing catalog (`apps/site/src/layers/features/marketing/lib/features.ts`)?
  - **New feature**: add a `Feature` entry. Write `tagline`/`description`/`benefits` benefit-led, not feature-led, per the file's schema TSDoc and the `writing-for-humans` skill — the tagline alone must answer "so what".
  - **Existing feature changed materially**: update its `tagline`/`description`/`benefits` to match the new behavior.
  - **Needs a `media.surface` binding and no shot exists**: add the shot to `apps/e2e/capture/shots.ts` (with `marketing` in its `consumers`) and capture it (`pnpm --filter @dorkos/e2e capture`) before wiring `media.surface` — never bind to a surface id with no published asset (the `features.test.ts` guard fails on this).
  - **No catalog-worthy change**: note "no catalog changes" in the Phase 7 report and continue.

### 6.6: Blog post and the notes PR

Write this for readers, not for the engineering team: apply the `writing-for-humans` skill (9th-grade level, benefit before mechanism). The theme sentence must pass the **explain-back test**: a non-developer should be able to read it once and say what the release does. Each highlight is **one idea, ≤2 sentences**, never a single run-on carrying three or four claims. Embed the shots selected in 6.5b using the rules in 6.5d.

Create `blog/dorkos-X-Y-Z.mdx` (dots → hyphens in the version):

```markdown
---
title: DorkOS X.Y.Z
description: [Theme sentence]
date: [today YYYY-MM-DD]
author: DorkOS Team
category: release
tags: [release, plus 2-3 relevant tags from the changes]
---

[Theme paragraph — 1-2 sentences describing the release focus]

## Highlights

[2-3 most significant changes with brief explanations, each backed by an embedded poster image per 6.5d where a shot exists]

## All Changes

[Copy from the CHANGELOG.md version section at the tag — same content as the GitHub Release]

[Optional: ## For contributors — include ONLY when this release cycle landed a major internal shift (a new CI gate, workflow engine, or architecture seam). One short paragraph naming the shift and linking its ADR(s). The changelog itself never carries builder-facing entries (Phase 4 curation drops them); this coda is the one sanctioned place a release may speak to people building DorkOS. Omit the section entirely otherwise — most releases have none.]
```

Do not add a hand-written "## Install / Update" section — the blog template renders `ReleaseInstallFooter` automatically for every post with `category: release` (`apps/site/src/app/(marketing)/blog/[slug]/page.tsx`), so a scaffolded section here would duplicate it (DOR-649).

**The notes PR.** Once all three packages answer on npm (6.4), open one PR with the blog post and the media archive (6.5c), off current `main`, through `scripts/open-pr.sh` like any PR. It is the only place they ship, so the post goes live only once the version is installable. Blog images use **relative** paths (`/product/archive/vX.Y.Z/…`), because the archive directory is in this same PR and an absolute `https://dorkos.ai/...` URL 404s the Vercel build (GitHub release notes are the opposite — they need absolute URLs, which resolve only once this PR has merged **and** the site has deployed). The blog post is then live but not yet announced: 6.9 still gates every announcement.

### 6.7: GitHub Release notes

The `SURFACES` step creates the draft GitHub Release with the tag's changelog section as its notes, and `desktop-release.yml` publishes it once the macOS build and its install check pass. A draft is invisible to the auto-updater, so installed apps keep reporting "up to date" until every installer and `latest*.yml` is attached. If the macOS build or its install check fails, the release stays a draft by design: fix the cause and re-run the failed job. Never publish it by hand then: the installers were not signed or checked. A hand publish (`gh release edit vX.Y.Z --draft=false --latest`) is only for when `build-macos` passed and the `publish` job stalled, after attaching that green run's files. The Windows alpha never blocks it.

To add a theme and highlights above the changelog, edit the notes once the notes PR has merged and the site has deployed (the archived images need both). Use the `writing-changelogs` skill for structure and the `writing-for-humans` skill for readability:

- **Theme** (1-2 sentences) and **Highlights** (2-3 significant changes with benefit explanations) are written fresh. The theme sentence must pass the explain-back test. Each highlight is one idea, ≤2 sentences.
- Embed the 1-3 hero shots selected in 6.5b, following the rules in 6.5d. A release with user-visible UI changes always includes at least one visual.
- **All Changes** stays **verbatim** from the `## [X.Y.Z]` section at the tag — do NOT rewrite, regenerate, or summarize; those entries were already reviewed.
- End with install/update instructions (`npm update -g dorkos`) and the compare link: `https://github.com/dork-labs/dorkos/compare/v[prev]...v[new]`.

Write the notes to a file outside the repo, check that exact file, and only then put it on the release. **Never write the notes if the check fails.** GitHub turns a bare `@word` into a real ping to a stranger (v0.129.0 pinged three). Put each named handle in backticks and run the check again.

```bash
python3 .claude/scripts/release_mentions.py /tmp/dorkos-notes-vX.Y.Z.md
gh release edit vX.Y.Z -R dork-labs/dorkos --notes-file /tmp/dorkos-notes-vX.Y.Z.md
```

### 6.8: Surfaces

What the workflows publish, and where to watch them:

- **Community image:** the tag push starts `publish-community.yml`, which builds, pushes and attests it and attaches its signed manifest to the release (it waits up to ten minutes for the draft release).
- **Desktop apps:** `desktop-release.yml` (from `SURFACES`) builds, signs and notarizes the macOS app, attaches the installers to the draft release, publishes it and marks it **Latest** when it is the newest. First-ever notarization from a fresh signing identity can take ~30-65 min; later ones are minutes.
- **Docker images:** `publish-docker.yml` (from `SURFACES`) builds and pushes both GHCR images (`ghcr.io/dork-labs/dorkos` and the hub image), waiting for npm first, then copies the runtime image to Docker Hub by its digest (skipped while the `DOCKERHUB_MIRROR` variable is off).
- **Homebrew:** `update-homebrew.yml` (from `HOMEBREW`) bumps the formula and the desktop cask in one run.

Each dispatched workflow checks the tag's commit with main's `scripts/ci/tag-is-on-main.sh` and builds exactly that commit. A step that holds a release secret runs in an environment (`release` or `release-mirrors`) that deploys only `main` and needs no approval.

From 180 minutes after the npm publish, `release-watch.yml` lists each place still on the old version in one issue, "Release watch: vX.Y.Z still owes surfaces", until they catch up or a newer release is watched. Then it checks the release where people install it, hourly for 24 hours, and opens a `release-watch` issue per failing check group.

Link each run in the report (`https://github.com/dork-labs/dorkos/actions/workflows/<file>`).

### 6.9: Gate — both download links serve the new version

**Nothing about the release is announced (room post, blog, social, feedback sweep) until this passes.** Right after the desktop release publishes the draft, check where each stable link redirects:

```bash
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' https://dorkos.ai/download/mac
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' https://dorkos.ai/download/windows
```

Each must print `302` and a URL under `/releases/download/vX.Y.Z/` for the version just released. The site keeps the GitHub release list for at most one minute (`RELEASE_LIST_TTL_MS` in `apps/site/src/lib/desktop-download.ts`), so if a link still shows the previous version, wait a minute and check again. A redirect to `/releases/latest` instead means GitHub refused the site's lookup (rate limit) and the link fell back to the release page; that is safe for people but not a pass, so check again a minute later. Still old after three tries is a bug: stop and file it (DOR-4300 was this failure: 0.135.8 served as 0.135.7 for two hours). The one allowed exception: when the Windows alpha build failed (non-gating), the release has no `.exe`, so `/download/windows` correctly keeps the previous version; say so in the report.

### 6.10: The back-merge lands

The `BACKMERGE` PR goes through the merge queue like any PR. Once it merges, main's `VERSION` reads `X.Y.Z` and the next cut can run. Check it:

```bash
git -C <repo> fetch origin main
git -C <repo> show origin/main:VERSION
```

Fragments that merged on main after P stay in `changelog/unreleased/` and go into the next release, which is right: their code is not in this one.

---

## Rollback

A bad release rolls **forward**: npm's keyless publishing cannot move dist-tags. On the PM's go:

```bash
gh workflow run daily-release.yml -R dork-labs/dorkos --ref main -f action=rollback -f bad_version=X.Y.Z
```

`X.Y.Z` must be the newest version on npm. The run first opens a `release-hold` issue, so no daily cut ships the bad code again. Then it cuts `release/vX.Y.(Z+1)` at the commit the release before `X.Y.Z` was cut at, with that release's notes under "Rolled back X.Y.Z.". The gate must still pass that commit. Move it along with `action=advance` (6.3) like any release. If the rollback cut stops part way, it resumes only while `DAILY_RELEASE_HOLD` is unset (the `release-hold` issue does not stop it); lifting the variable is the PM's call. Close the `release-hold` issue once the fix is on main; the daily cuts then resume.

There is no hotfix path off a tag (DOR-3100): ship a fix in the next release from `main`.

---

## Phase 7: Report

Summarize: version, the daily-release run links, P and the tag, the npm package link (`https://www.npmjs.com/package/dorkos`), the GitHub release and compare links, the back-merge PR, harness-maintenance outcomes (ADRs progressed, docs reconciled, deferred items), any Check 6 migration notes, and the media outcome from 6.5 (whether a re-capture was required, which shots were archived under `archive/vX.Y.Z/`, any shipped feature noted as missing a shot, and the features.ts catalog decision). Name any `release-watch` issue still open.

### Phase 7.1: Tell the reporters (feedback sweep)

Run `/feedback-triage --sweep` now. This release is the ONLY sanctioned trigger
for the sweep: a DOR issue goes Done at merge, but the reporter's fix is only
real once a release ships it — sweeping at any other moment emails "this
shipped" about work nobody can install yet. The sweep moves each fully-shipped
feedback issue to Done, which fires the reporter's "your report shipped" email.
A report that came in as a GitHub issue gets no email: the sweep posts its
shipped reply on the issue and closes it. Mind the pre-flight; rules in
`contributing/feedback-pipeline-ops.md`. Include its result line (reporters
emailed / GitHub issues answered and closed / held / skipped) in the report.

---

## Related Skills

- `/changelog-backfill` — Emit fragments in `changelog/unreleased/` for commits since the last tag that lack one

## When to Use

- To ship a release by hand on the PM's go (a chosen version or P)
- To watch, unstick or finish a daily release in flight
- To write the notes, blog post and media after a release reaches npm
- To roll back a bad release
