---
name: system-release
description: Create a new release with version bump, changelog update, git tag, npm publish, and optional GitHub Release
argument-hint: '[patch|minor|major|X.Y.Z] [--dry-run]'
allowed-tools: Bash, Read, Write, Edit, Glob, AskUserQuestion, Agent
---

# System Release

Create a new release: bump the version, update the changelog, run harness maintenance, create a git tag, publish to npm, and optionally create a GitHub Release. Quick pre-flight checks and all user interaction happen in the main context; the context-heavy changelog/commit analysis for auto-detect is delegated to a `context-isolator` subagent.

## Arguments

- `$ARGUMENTS` — Optional bump type or explicit version, plus optional flags:
  - _(no argument)_ — **Auto-detect** version bump from changelog and commits
  - `patch` / `minor` / `major` — Force that bump type
  - `X.Y.Z` — Explicit version number (e.g., `0.2.0`)
  - `--dry-run` — Show what would happen without making changes

## Semantic Versioning

| Bump Type | When to Use                                  | Example        |
| --------- | -------------------------------------------- | -------------- |
| **MAJOR** | Breaking changes to user config or workflows | 0.1.0 -> 1.0.0 |
| **MINOR** | New features, backward compatible            | 0.1.0 -> 0.2.0 |
| **PATCH** | Bug fixes, documentation updates             | 0.1.0 -> 0.1.1 |

---

## Phase 1: Parse Arguments

Determine the **bump type** (`patch`, `minor`, `major`, explicit version, or **auto** — the default) and whether `--dry-run` is present.

---

## Phase 2: Pre-flight Checks

```bash
# Check 1: Working directory is clean
git status --porcelain
```

If output is not empty, **STOP**: report the uncommitted files and tell the user to commit or stash before releasing.

```bash
# Check 2: On main branch, up to date with origin
git branch --show-current
git pull --ff-only
```

If not `main`, **STOP**: releases are cut from current `main`.

**Repo reality (learned across v0.59.0–v0.65.0): `main` is push-protected and
merges only through the merge queue, so the release commit CANNOT be pushed
directly, and all branch/commit work happens in a dedicated worktree — never by
switching the shared main checkout's branch.** Phase 6 below is written for that
flow: edit → release worktree → PR → queue merges it → tag the MERGED squash SHA
→ publish npm last. Tagging your local pre-merge commit tags the wrong SHA
(squash rewrites it), and `pnpm publish` before the merge fails pnpm's git-checks
(`ERR_PNPM_GIT_NOT_LATEST`).

```bash
# Check 3: Read current version from VERSION file (single source of truth)
cat VERSION

# Check 4: Get latest tag for comparison
git describe --tags --abbrev=0 2>/dev/null || echo "none"

# Check 5: Analyze commits since last tag for changelog completeness
git log $(git describe --tags --abbrev=0 2>/dev/null || echo "")..HEAD --oneline
```

### Check 5: Changelog completeness

Compare the commits since the last tag against the **fragments in `changelog/unreleased/`** (one file per change; see `changelog/README.md`). Categorize missing commits by conventional commit type: `feat:` → Added, `fix:` → Fixed, `refactor:`/`perf:` → Changed, `BREAKING CHANGE` or `!` → Breaking; `docs:`/`style:`/`test:`/`build:`/`ci:`/`chore:` are skipped (not user-facing by default — hand-author a fragment if one genuinely is). This is now a **backstop, not the primary gate**: the `changelog-fragment-check` PR workflow already fails any user-facing PR that lacks a fragment (unless labeled `skip-changelog`), so anything surfacing here is a PR that was merged before the gate, a `skip-changelog` opt-out that turned out user-facing, or an infra-scoped commit (e.g. `fix(ci):`) the analyzer flags by type but that is correctly fragment-less. Judge each on whether it changes something a user can see or do.

**If missing entries exist**, report which commits are unrepresented (grouped by category, with short SHAs) and ask via AskUserQuestion:

```
header: "Backfill"
question: "Add missing entries to changelog before releasing?"
options:
  - label: "Yes, add all missing entries (Recommended)"
    description: "Ensures release notes capture all changes since last release"
  - label: "No, release with current fragments"
    description: "Use only the fragments already in changelog/unreleased/"
  - label: "Cancel and edit manually"
    description: "Exit so you can add fragments yourself"
```

If backfilling: write one fragment per missing change under `changelog/unreleased/` (`/changelog-backfill --apply` does this), rewritten to be user-friendly per the `writing-changelogs` skill (focus on what users can DO, imperative verbs, benefits over mechanisms).

**If both `changelog/unreleased/` and the commit history are empty** since the last release, **STOP** — there is nothing to release.

### Check 6: Config schema migration drift

Verify that any changes to the user-config schema since the last release have a paired `conf` migration. Missing migrations silently break upgrades for existing users, so catch it here before the tag is cut.

Two parts of this are now code (DOR-5123), so this check is a second look rather than the only one: every PR runs `scripts/config-migration/check-config-migration.ts` in the required `typecheck` job, and `scripts/release/release-commit.ts` raises the version to the newest `CONFIG_MIGRATIONS` key above the last release (and refuses one that is neither the next patch nor the next minor). Still make sure the version you pick here is at or above that newest key.

**Do this check inline in the main context (no subagent).** The diff is small (usually <500 lines) and the judgment calls ("is this an added field with a default? a rename? a type change?") benefit from full project knowledge.

**Ordering with auto-detect mode:** Steps 1 and 2 below (detect drift, classify changes) can run here regardless of bump mode. Steps 3 and 4 (check for a matching migration at the target version, present findings, scaffold) require `NEXT_VERSION` — computed in Phase 1 for explicit bumps, in Phase 3 for auto-detect. **If auto-detect is in play, run Steps 1-2 here and defer Steps 3-4 until immediately after Phase 3, before Phase 4 confirmation.**

#### Step 1: Detect drift

```bash
LAST_TAG=$(git describe --tags --abbrev=0 2>/dev/null || echo "")
SCHEMA_DIFF=$(git diff "$LAST_TAG"..HEAD -- \
  packages/shared/src/config-schema.ts \
  apps/server/src/services/core/config-manager.ts \
  apps/server/src/services/core/config-migrations/)
```

If `SCHEMA_DIFF` is empty → skip the rest of this check.

#### Step 2: Analyze the diff

Read `apps/server/src/services/core/config-migrations/index.ts` and extract the current `CONFIG_MIGRATIONS` keys (semver strings; the newest is the last entry in the table). `projectVersion` is set in `apps/server/src/services/core/config-manager.ts` from `SERVER_VERSION`.

Classify each hunk of `SCHEMA_DIFF`:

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
    description: "Appends to CONFIG_MIGRATIONS in config-migrations/index.ts and lands it in a prep PR before the release PR"
  - label: "Let me write it myself"
    description: "Pauses the release so you can edit config-migrations/ manually, then re-run"
  - label: "No migration needed (I know what I'm doing)"
    description: "Skip. Use only for type-only or no-op schema changes"
  - label: "Cancel release"
    description: "Abort without making changes"
```

**On "Yes, add the scaffolded migration":**

1. Append the migration entry to the bottom of the `CONFIG_MIGRATIONS` table in `apps/server/src/services/core/config-migrations/index.ts`, keyed to `[next_version]`. A named helper it calls goes at the bottom of `config-migrations/v0-90-onward.ts`, imported into `index.ts`. Do NOT touch `projectVersion` — it's sourced from `SERVER_VERSION` (see `lib/version.ts`) and updates automatically when `VERSION` and `package.json` are bumped in Phase 6.
2. **Pin the new key.** A new migration is unpinned until it is listed in `apps/server/src/services/core/__tests__/merged-migration-hashes.ts`, and CI fails while it is (DOR-1222 — a merged body is frozen, so it is recorded the moment it exists). Run `pnpm vitest run apps/server/src/services/core/__tests__/config-manager.test.ts -t 'hashes to what it was pinned at'`; the failure prints the exact `'[next_version]': '<hash>'` line to add. Add it, then re-run until green.
3. Land `apps/server/src/services/core/config-migrations/` and `apps/server/src/services/core/__tests__/merged-migration-hashes.ts` in a **prep PR** (`chore(release): config migration for vX.Y.Z`, through `scripts/open-pr.sh` like any PR) and wait for it to merge before 6.8 cuts the release commit. The release PR may change only release files (`release-window` rule 2), so the migration cannot ride in it. A key ahead of main's `VERSION` stays dormant until the release bumps `VERSION`.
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

Belt-and-braces, seconds, deterministic. CI's `db-check` workflow (a required check) already gates this on every PR and merge group, but the release tags whatever `main` holds — an admin merge or a gap in protection could still land a schema change whose Drizzle migration was never committed, and users would boot a server whose code disagrees with their database. The script regenerates migrations and fails when the committed `packages/db/drizzle/` doesn't match `packages/db/src/schema/`.

**If it fails, STOP**: run `pnpm --filter @dorkos/db db:generate` on a real terminal (a column rename needs an interactive answer drizzle-kit refuses to guess), review and land the migration through a PR, then re-run the release. Unlike Check 6, nothing here is release-versioned — Drizzle migrations are numbered and apply at server boot — so there is no per-version key to verify and nothing to scaffold; the migration just has to exist on `main`.

### Check 8: The Agent browser's fallback Chromium is within 30 days of stable

```bash
pnpm check:chromium-age
```

When a person has no Google Chrome, the Agent browser and its plain sign-in window run the Chromium build pinned in `apps/server/src/services/session/local-browser/playwright-backend.ts` (`LOCAL_MANAGED_CHROMIUM_VERSION`), and a person may type a password there. That pin moves only when a release bumps Playwright. The check counts the days since the next Chromium milestone first reached stable (Chromium Dash's schedule) and fails past 30: Security's condition for the sign-in window hiding Chromium's "only for automated testing" bar (DOR-3876).

**If it fails (exit 1), STOP**: land a Playwright bump that moves the pin, then re-run the release. **Exit 2** means it could not read the pin or Chromium Dash; re-run it, and never treat a check that could not measure as a pass.

---

## Phase 3: Version Analysis

### If explicit bump type provided (patch/minor/major/X.Y.Z)

Calculate the next version directly from the current VERSION and proceed to Phase 4.

### If auto-detect needed (no bump type)

**Dispatch a `context-isolator` agent** (model: haiku) to analyze changes and recommend the bump. This keeps changelog parsing and commit analysis out of the main context.

Agent prompt — instruct it to:

1. Read every fragment in `changelog/unreleased/` (each file holds one or more `### Category` sections with bullets, optionally preceded by `covers:` frontmatter that is PR-check metadata, never changelog content), noting which categories have content across all fragments.
2. Run `git log [last_tag]..HEAD --oneline`; count commits by conventional type; look for `BREAKING CHANGE` / `!` markers.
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

Include the current version (from VERSION) and last tag in the prompt. Parse the response for the recommendation, signals, reasoning, changelog content, theme, and highlights.

---

## Phase 4: Curate, Present, and Confirm Only on a Major

### Curation: audience and intra-release fixes

Two classes of bullet slip past the PR gate and must be caught here, before the plan is presented. Classify every bullet across the fragments in two passes:

**Pass 1 — audience.** The changelog's reader operates DorkOS. A bullet describing work only a DorkOS _builder_ notices — test coverage, CI/build tooling, harness or contributor-doc changes, internal code moves — is **dropped** whatever its category, even when curation has dressed it in user language (the `writing-changelogs` skill's "audience test"). The tell: nothing an operator sees or does changed. These exist because the `fragment-present` gate keys on commit type, so builder-only `feat:`/`fix:` work that skipped the `skip-changelog` label minted a fragment anyway.

**Pass 2 — fixes to unreleased changes.** A `### Fixed` bullet belongs in the notes only if a user could have hit the bug:

- **Fixes pre-existing behavior** — the buggy behavior existed at the last tag → **keep**.
- **Fixes behavior introduced this cycle** — the change that introduced the bug is itself in this release; typically its `### Added`/`### Changed` entry sits in the same fragment set, and `git log [last_tag] -- <path>` settles ambiguous cases → **drop**. If the fix changed what a user should _know_ about the feature (a limitation lifted, behavior that settled differently than the feature's entry says), **fold** that substance into the feature's entry instead of keeping a separate Fixed line.

**Unsure in either pass → keep.** Over-including is harmless; wrongly dropping a real entry is not.

With a large fragment set (~30+ fragments), delegate classification to a `context-isolator` agent: give it the last tag and `changelog/unreleased/`, and have it return a keep/drop/fold verdict per bullet with a one-line reason each, labeling audience drops and intra-release-fix drops distinctly. Judgment stays here — spot-check any drop that names a surface you know predates the last tag, and any audience drop naming a surface operators do touch.

The verdicts apply during Phase 6.4 compilation. No `covers:` bookkeeping is needed: the PR check already ran, and the fragments are deleted at compile either way.

### Present the plan

Present the release plan compactly: current → new version, bump type and reasoning, the changelog/commit signals, the changes to be released, the curation outcome (kept/dropped/folded counts **plus the dropped bullets themselves**, so a wrong drop is visible before it happens), and the mechanical steps ahead (files modified: `VERSION`, `packages/cli/package.json`, root `package.json`, `apps/desktop/package.json`, `CHANGELOG.md`, `docs/changelog.mdx`; `changelog/unreleased/` fragments deleted; plus `changelog/archive/` + `docs/changelog-archive.mdx` if any version ages past the 10-version cap; any config migration in a prep PR first; git commit `chore(release): vX.Y.Z` on a `release-commit/vX.Y.Z` worktree branch → PR named by `RELEASE_HAND_PR` → merge queue, with main never frozen; **then create the draft GitHub Release, tag the merged squash SHA, publish npm, land the notes PR (blog post + media freshness check and `apps/site/public/product/archive/vX.Y.Z/` for the embedded shots), and write the notes into the draft** — a patch/minor run carries all the way through these without another stop).

Also note: since DOR-4030, pushing the `vX.Y.Z` tag publishes only the Community image and its signed manifest (`publish-community.yml`, which holds no release secret). Everything else that publishes (the desktop apps, the GHCR Docker images and their Docker Hub mirror, the Homebrew tap) runs only when started by hand **on `main`** with `tag: vX.Y.Z`, and each step that holds a release secret runs in an environment that deploys only `main` and needs no approval (Phase 6.11b). The "Desktop Release" workflow (`.github/workflows/desktop-release.yml`) then builds the macOS (signed + notarized) and Windows apps from that tag's checked commit, attaches their installers + `latest*.yml` to the **draft** release created in Phase 6.11, and publishes that draft. It is a separate workflow, so a desktop build failure can never unwind the product release created here (npm + changelog are already published). Publishing the GitHub Release is gated on macOS only: its `publish` job runs only once `build-macos` and its install-verification pass, so a macOS failure deliberately holds the release as a draft. The Windows alpha is non-gating (`continue-on-error`) and can never block it.

If `--dry-run`, **STOP** here — `--dry-run` is the way to preview this plan without releasing.

**Otherwise, branch on the resolved bump type:**

- **PATCH or MINOR** — proceed automatically; do **not** prompt. Starting `/system-release` is the go-ahead for a routine release, so the plan above is shown for visibility, not approval, and the run continues through release PR → queue merge → tag the merged SHA → npm publish → draft GitHub Release without stopping. (To override a bump you disagree with, cancel and re-run with an explicit `patch` / `minor` / `major` argument, or use `--dry-run` first to preview.)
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

  If the user downgrades the bump type, recalculate the version (and re-run Check 6 Steps 3-4 if the target version changed), then proceed.

---

## Phase 5: Harness Maintenance (before tagging)

A release is the natural checkpoint for the decision/docs/research records. Run these before cutting the tag so the release ships with a curated record:

1. **ADR lifecycle** — run `/adr-review` scoped to specs implemented since the last tag (or `--all` if the proposed backlog is small). Accept implemented proposed ADRs, deprecate stale ones.
2. **Docs reconciliation** — run `/docs-reconcile --since "<last tag date>"` to catch developer-guide and external-doc drift from the changes going into this release. Apply high-priority updates now; note deferred items in the final report.
3. **Stamp maintenance markers** with the current date so the SessionStart nags reset:

   ```bash
   date -u +"%Y-%m-%dT%H:%M:%SZ" > docs/.last-reviewed
   date -u +"%Y-%m-%dT%H:%M:%SZ" > research/.last-curated
   ```

If any of these produce commits, land them on `main` before proceeding (they must be inside the tag).

---

## Phase 6: Execute Release

### 6.1: Check tag doesn't exist

```bash
git tag -l "vX.Y.Z"
```

If the tag exists, **STOP** and report (delete with `git tag -d vX.Y.Z && git push origin :refs/tags/vX.Y.Z` if intentional).

### 6.2: Update VERSION file

```bash
printf "X.Y.Z" > VERSION
```

Then regenerate the API docs, because `docs/api/openapi.json` carries `VERSION` as its `info.version` and the queue's `openapi-fresh` check regenerates it on every entry:

```bash
pnpm docs:export-api
pnpm --filter @dorkos/site generate:api-docs
```

Stage only `docs/api/openapi.json` with the rest of this phase (it is in the 6.8 `git add` list). The release-branch rule accepts that one file, changed only in its `info.version`; the generated pages under `docs/api/api/` do not change on a version bump.

### 6.3: Sync version to package.json files

```bash
# packages/cli/package.json (the published npm package)
cd packages/cli && npm version X.Y.Z --no-git-tag-version && cd ../..

# Root package.json
npm version X.Y.Z --no-git-tag-version

# apps/desktop/package.json (the macOS desktop app)
cd apps/desktop && npm version X.Y.Z --no-git-tag-version && cd ../..

# packages/cloud-api/package.json (@dork-labs/cloud-api, the public wire contract)
cd packages/cloud-api && npm version X.Y.Z --no-git-tag-version && cd ../..

# packages/connector-providers/package.json (@dork-labs/connector-providers, the connector contract and Composio adapter)
cd packages/connector-providers && npm version X.Y.Z --no-git-tag-version && cd ../..
```

`@dork-labs/cloud-api` and `@dork-labs/connector-providers` are versioned in **lockstep** with the
CLI: each package's version equals the app version, published atomically with it or not at all.
`packages/cloud-api/src/__tests__/packaging.test.ts` and
`packages/connector-providers/src/__tests__/packaging.test.ts` fail if either file, `VERSION` and
`packages/cli/package.json` ever disagree, and the second also fails if the two packages differ
from each other, so a forgotten bump here is caught by `test` rather than discovered on npm.

Bumping the desktop app keeps its artifact version (`DorkOS-X.Y.Z-arm64.dmg`) and electron-updater's version comparison in lockstep with the product version — the macOS build rides the `vX.Y.Z` tag (see Phase 4 and the "Desktop Release" workflow).

### 6.3a: Stamp agent release facts

In `apps/server/src/services/session/new-since/agent-release-notes.ts`,
replace every note's `version: 'next'` with the exact release version `X.Y.Z`.
Only stamp features included in this release; remove a note if its feature was removed.
Never derive this prose from fragments at runtime. Unstamped notes stay silent.
Run the targeted `agent-release-notes.test.ts` before the release commit and include
the stamped source in that commit. The first release carrying this store only
records each agent's baseline; notes begin with a later upgrade.

### 6.4: Compile fragments into the changelog

Compile every fragment in `changelog/unreleased/` into a new version section (see `changelog/README.md` for the semantics):

1. Collect all fragments, sorted by filename (chronological).
2. For each category in standard order (Added, Changed, Deprecated, Removed, Fixed, Security), merge every bullet from every fragment under a single `### Category` heading — applying the Phase 4 curation verdicts: skip bullets marked **drop**, and apply each **fold** by amending the surviving feature entry. A fragment whose every bullet was dropped is still deleted in step 4 like the rest. **Never compile a fragment's `covers:` frontmatter** — it declares which commits the fragment covers for the PR check and is not changelog content. An unread, hook-seeded entry (`changelog/README.md#seeded-fragments`) should never reach this step at all — an HTML comment is not a bullet, so this compile step would not catch one even if it tried; the `--validate` gate (no `skip-changelog` bypass) is what keeps a seeded fragment off `main` in the first place.
3. Insert that as `## [X.Y.Z] - YYYY-MM-DD` (today's date) directly below the `## [Unreleased]` note at the top of `CHANGELOG.md`. Leave the `## [Unreleased]` heading + its "add a fragment" HTML comment in place.
4. **Delete the compiled fragment files** (`git rm changelog/unreleased/*.md`) so `changelog/unreleased/` holds only `.gitkeep`.
5. **Refresh the `[Unreleased]` link-reference** at the bottom of `CHANGELOG.md` to point at the new release: `[Unreleased]: https://github.com/dork-labs/dorkos/compare/vX.Y.Z...HEAD`.
6. **Refuse bare mentions.** GitHub turns a bare `@word` into a real ping, and All Changes (6.11) copies this section verbatim. Run `python3 .claude/scripts/release_mentions.py CHANGELOG.md --section X.Y.Z`. On a failure, put each named handle in backticks and run it again.
7. **Enforce the 10-version cap**: `CHANGELOG.md` keeps the 10 most recent version sections. Move any older section — byte-for-byte, with its link-reference definition if it has one — into the archive file under `changelog/archive/`: **prepend** it above the current top section (the archive is newest-first), then rename the file so its upper bound is the newest archived version (e.g. when `0.36.0` ages out, `CHANGELOG-v0.1.0-to-v0.35.0.md` → `CHANGELOG-v0.1.0-to-v0.36.0.md` via `git mv`) and update the archive's header line, the "Older releases…" pointer at the bottom of `CHANGELOG.md`, and the archive pointer in `docs/changelog.mdx` to the new range/filename.

### 6.5: Sync changelog to docs

Update `docs/changelog.mdx` to match the retained `CHANGELOG.md` sections: keep the frontmatter (`title: Changelog`, description) and intro line, replace the version sections with the 10 most recent, keep the "Changelog archive" pointer line, and never include link-reference definitions. Append any section that aged past the 10-version cap to `docs/changelog-archive.mdx` (keep its sections newest-first, mirroring `changelog.mdx`).

### 6.6: Media — freshness check, shot selection, and archive

Product media (screenshots and loops) gets embedded in this release's notes and blog post. This step catches a stale capture before it ships an out-of-date screenshot, picks the shots worth embedding, and freezes exactly those under the version label so the URLs written in 6.7 and 6.11 resolve forever. Read `apps/e2e/capture/README.md` and `changelog/README.md` (media section) if unfamiliar with the pipeline.

#### a. Freshness check

Read the currently published manifest's provenance:

```bash
GENERATED_AT=$(jq -r '.generatedAt' apps/site/public/product/manifest.json)
RUN_ID=$(jq -r '.runId' apps/site/public/product/manifest.json)
```

List UI-affecting commits since that capture ran:

```bash
git log --since="$GENERATED_AT" --oneline -- apps/client
```

List shots exempt from staleness nagging — human overrides (`source: "manual"` in the manifest) are curated on purpose and don't go stale the way an automated capture does:

```bash
jq -r '.assets[] | select(.source == "manual") | .surface' apps/site/public/product/manifest.json | sort -u
```

If the commit list is non-empty **and** this release's compiled changelog (the `## [X.Y.Z]` section from Phase 6.4) contains a user-visible UI change, the manifest is stale for that change's surface — unless that surface appears in the manual-override list above, in which case skip the nag for it.

**If a stale, non-exempt surface exists**, stop and re-capture before continuing:

```bash
pnpm --filter @dorkos/e2e capture
```

Then re-read the manifest (`generatedAt`, `runId`) and re-run this check before moving to shot selection.

#### b. Shot selection

From the compiled changelog section (Phase 6.4) and the underlying feature work, pick the shots worth embedding, matching each candidate to a `shots[].id` in `apps/site/public/product/manifest.json` (or `apps/e2e/capture/shots.ts`):

- **GitHub release notes** (Phase 6.11): 1-3 hero shots — the release's most significant, most visual changes.
- **Blog post** (Phase 6.7): more may be embedded, one per highlight where it helps show rather than just tell.

If a shipped feature has no shot yet, do not invent a placeholder or link a nonexistent file — note it in the Phase 7 report as a follow-up (e.g. "add a shot for X") and leave that highlight text-only.

#### c. Archive

Freeze exactly the shots selected in (b) — and only those — under the version label, so the URLs embedded in (d) keep resolving after the next capture run overwrites the live assets:

```bash
pnpm --filter @dorkos/e2e capture:archive vX.Y.Z --shots <comma-separated-shot-ids-from-step-b>
```

This writes `apps/site/public/product/archive/vX.Y.Z/` (the shot files plus an archive manifest). It ships in the **notes PR** after the publish (6.10b), with the blog post, never in the release PR (`release-window` rule 2 allows only release files there). **Repo-size discipline**: never omit `--shots` to archive the full set "just in case" — archive only what a note actually embeds.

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

### 6.7: Scaffold blog post

Write this for readers, not for the engineering team: apply the `writing-for-humans` skill (9th-grade level, benefit before mechanism). The theme sentence must pass the **explain-back test**: a non-developer should be able to read it once and say what the release does. Each highlight is **one idea, ≤2 sentences**, never a single run-on carrying three or four claims. Embed the shots selected in 6.6b using the rules in 6.6d.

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

[2-3 most significant changes with brief explanations, each backed by an embedded poster image per 6.6d where a shot exists]

## All Changes

[Copy from CHANGELOG.md version section — same content as GitHub Release]

[Optional: ## For contributors — include ONLY when this release cycle landed a major internal shift (a new CI gate, workflow engine, or architecture seam). One short paragraph naming the shift and linking its ADR(s). The changelog itself never carries builder-facing entries (Phase 4 curation drops them); this coda is the one sanctioned place a release may speak to people building DorkOS. Omit the section entirely otherwise — most releases have none.]
```

Do not add a hand-written "## Install / Update" section — the blog template renders `ReleaseInstallFooter` automatically for every post with `category: release` (`apps/site/src/app/(marketing)/blog/[slug]/page.tsx`), so a scaffolded section here would duplicate it (DOR-649).

Write it now, but keep it out of the release commit: it lands in the **notes PR** right after the publish (6.10b), together with the 6.6 media archive, so the post goes live only once the version is on npm. The user can edit it until then.

### 6.8: Commit on a release branch in its own worktree, land via PR

The release commit goes on `release-commit/vX.Y.Z` in a dedicated worktree (`main` is
push-protected; the shared main checkout never switches branches). Don't name it
`release/vX.Y.Z`: branches under `release/*` have their own ruleset (the
release-branch path in 6.10), which refuses pushes outside a PR.

`scripts/release/release-commit.ts` builds the whole release commit for you: the
version bump in `VERSION` and every `package.json`, the openapi version, the
compiled changelog in `CHANGELOG.md` and `docs/changelog.mdx`, the archive roll and
the fragment deletions. Run it with the base checked out, then apply its output
(`--out <dir>` writes `tree/` and `plan.json`; copy `tree/` over the worktree and
`git rm` the paths `plan.json` marks `D`). A hand edit to those files (a one-line
note in the changelog) is fine. **Nothing else goes in the release commit:** the
release PR passes `release-window` only if it changes release files alone (rule 2:
`VERSION`, the changelogs, the five `package.json` versions, `openapi.json`'s
version, the agent release notes, the archive roll, fragment deletions). A config
migration lands first in its prep PR (Check 6); the blog post and media archive
land after the publish (6.10b).

```bash
git worktree add .claude/worktrees/release-vX.Y.Z -b release-commit/vX.Y.Z origin/main
node scripts/release/release-commit.ts --repo .claude/worktrees/release-vX.Y.Z \
  --previous <last version> --date YYYY-MM-DD [--version X.Y.Z] --out <empty dir outside the checkout>
# apply the plan into the worktree, then:
cd .claude/worktrees/release-vX.Y.Z && pnpm install   # or the pre-push hook dies on missing dotenv

git add VERSION CHANGELOG.md docs/changelog.mdx docs/changelog-archive.mdx docs/api/openapi.json changelog/ packages/cli/package.json packages/cloud-api/package.json packages/connector-providers/package.json package.json apps/desktop/package.json

git commit -m "$(cat <<'EOF'
chore(release): vX.Y.Z
EOF
)"
git push -u origin release-commit/vX.Y.Z

# Verify BEFORE opening: open-pr.sh turns on auto-merge at open, and the
# version-bump PR has no CI test run (`tests: false`), so nothing else would
# wait for this proof.
pnpm heavy pnpm check verify    # release row first; must pass at this exact head

printf 'Release vX.Y.Z\n' > "$TMPDIR/release-body.md"
scripts/open-pr.sh --title "chore(release): vX.Y.Z" --body-file "$TMPDIR/release-body.md" --extra-label skip-changelog \
  --hold "release vX.Y.Z: the release lead lifts this by <HH:MM today> once RELEASE_HAND_PR names the head and the queue is empty"
```

Then name the PR and its head (see "Naming the release PR" below).

Post the `pnpm check verify` result on the PR. No PM waiver.

Agent shells inject `safe.bareRepository=explicit` through the `GIT_CONFIG_*`
variables. Keep them set for `pnpm check verify`; never unset them. The script
suites that build a bare test repo (for example `scripts/test-auto-revert.sh`) now
set that same setting themselves, so they see it in CI too: a local failure there is
a real failure to fix, not an agent-shell quirk to rerun around.

**Do NOT tag yet** — the queue squashes, so the tag must go on the merged SHA.
A UI-heavy release often breaks its own capture locators — budget one locator fix +
re-run into any release shipping conversation or marketplace UI.

**Naming the release PR. Main never freezes for a release** (ledger
`261206-013548`). Other PRs keep merging before, during and after the cut; that is
safe because what ships is the merged squash P, which the ship gate re-proves at
tag and publish time (6.9, 6.10), and the publish runs from a clone whose `main` is
the tag. Never set `MERGE_FREEZE` for a release: it is the incident brake, and it no
longer lets a release through. Instead:

1. **Name the PR at its exact head.** Paste both values literally:
   `gh variable set RELEASE_HAND_PR --body "<n>@<full 40-hex head SHA>"`
   (`git -C .claude/worktrees/release-vX.Y.Z rev-parse HEAD`). It lets only that PR,
   at that head, change `VERSION` on main, and only with release files; it freezes
   nothing. Any push to the PR makes a new head: set the variable again.
2. Re-run the PR's failed first check: `gh workflow run release-window-refresh.yml`.
   `release-window` must go green on the PR before you go on.
3. **Lift the hold when the queue is empty.** The release must go into the queue
   alone (`release-window` rule 2), and nothing stops other PRs entering first.
   Check that nothing is queued:
   `gh api graphql -f query='{repository(owner:"dork-labs",name:"dorkos"){mergeQueue(branch:"main"){entries{totalCount}}}}' --jq .data.repository.mergeQueue.entries.totalCount`
   prints `0`. Then remove the `hold` label, comment why, and run
   `gh pr merge --auto --match-head-commit <the head SHA from step 1> <n>`. PRs that
   queue after it wait behind it and do not affect it. If it is ejected anyway with
   "a release must go into the queue alone", wait for the queue to empty and run the
   same pinned command again; a
   `release-window` ejection never counts toward the repeat guard.
4. **Once it merges, delete the variable:** `gh variable delete RELEASE_HAND_PR`.
   A value left behind prints a warning on every PR's `release-window` run.

The publish (6.10) always runs from a throwaway clone at the tag, never from the
main checkout: main keeps moving, and the publish scripts refuse any HEAD that is
not exactly the tag.

### 6.9: Tag the merged SHA, then check for stranded fragments

After the queue lands the PR, create the GitHub Release as a draft with placeholder
notes, **then** tag:

```bash
git -C <main-checkout> pull --ff-only
gh release create vX.Y.Z --draft --target <merged-squash-sha> --title "vX.Y.Z" --notes "Notes to follow."
pnpm release:tag X.Y.Z <merged-squash-sha>
```

The draft must exist before the tag push: the push starts `publish-community.yml`,
which waits only ten minutes for this Release and then gives up attaching the signed
Community manifest that `dorkos community deploy` reads (0.147.0 shipped without it
and needed a re-run). `release:tag` refuses while no Release exists for the tag. A
draft is private, so its placeholder notes show nowhere; 6.11 writes the real notes
into it once the notes PR is live. If `release:tag` refuses, keep the draft for the
retry (don't create a second one); if the release is abandoned, delete it with
`gh release delete vX.Y.Z`. Always pass `--target` with the full 40-hex merged squash SHA, and
never publish the draft before `release:tag` has pushed the tag: the tag must come
only from `release:tag`, which runs the ship gate first.

On this hand path the gate's P is the **merged squash**, not the base you cut
from. Main is not frozen, so PRs may have merged between the base you cut from and
P.

**Every release needs QA and Security to have passed P itself** (DOR-5689).
However few commits the release holds, the gate refuses without both:

- **QA's GO, always.** A comment from the repo's owner, a member or a
  collaborator, carrying QA's agent provenance line, with this line on a line
  of its own:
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
the base, an older commit, another version or a short SHA does not count, with
one exception: a rollback to a commit that already shipped reuses the GO that
version got for that same commit, if it is still on one of those issues. A
rollback built at a new commit needs a fresh GO. Right
after the merge, send QA the full P and the version and ask for its GO (never
paste the GO line itself when you ask: on a line of its own it counts); ask
Security for a RELEASE-OK only when the gate says the range needs it. When the
gate refuses, it names what is missing and the P it wanted. The daily cut picks
P before QA can check it, so it cuts without the GO; the daily `tag` step and
Release Publish's gate then wait for it. While the daily tag waits for the GO
alone, the run opens (or finds) a `release-ok` issue titled
`QA GO needed: vX.Y.Z at <P>` and links it from its summary: QA posts the GO
there.

**Who says go for a daily release (PM, Dec 16).** A routine daily release ships
on QA's GO at the exact P plus the gate's SHIP, with no PM go per release. The
PM's own GO, naming P, is still needed when the release carries any of:

- a database or config migration;
- a permission, trust or auth change;
- a breaking or removed user feature;
- a default flipped;
- anything that makes a public claim (pricing, sharing, privacy).

The `QA GO needed` issue lists these, so QA checks the range for them and takes
any it finds to the PM before posting its GO. The gate does not tell these apart:
QA holding its GO until the PM's go is what enforces it.

**QA's GO, exactly as the gate reads it.** QA gets this same text.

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
5. **When the release moves off it:** a GO names one commit. If the release
   ends up at another P (main moved after QA checked, as #5538 did after
   0.151.0's P), the gate refuses, names the commit QA checked and every PR
   that merged after it, and asks QA to check the new P or the release to go
   back. Main never freezes for a release; this is how the gate holds the line.
6. **After posting:** close the `QA GO needed` issue. The release tags on its
   next run.

**If main moved fast, P's full run may never have run.** The `browser-test` and
`test` push runs on main share one concurrency group per workflow that does not
cancel a running run, but a newer push replaces a _pending_ one. When PRs merged
right after P, the gate refuses with no green full run on P. Find P's run
(`gh run list -R dork-labs/dorkos --workflow browser-test.yml --commit <P>`, and the
same for `test.yml`); if it shows `cancelled`, re-run it with
`gh run rerun <run-id>`. A re-run stays a `push` run on P, which is what the gate
counts. Never dispatch it with `gh workflow run`: a dispatch run does not count.
The re-run joins the same group, so a merge that lands while it is still pending
replaces it again: re-run when nothing is in the merge queue (the query in
"Naming the release PR"), and watch it until it shows `completed` and `success`
(`gh run watch <run-id>`) before you tag.

`release:tag` tags only a commit the ship gate passes. The gate is
`scripts/release-gate.sh`, the same one the daily release and Release Publish use, and it
must answer exactly `SHIP` for the merged commit itself: it is on main's first-parent
history and not reverted, its own full `browser-test` and `test` runs on main concluded
success, every required check passed on it in the merge queue, Security passed it, and
QA's GO names it (above). So wait for the merged commit's full run on main to finish
green, and for QA's GO, before tagging. It also refuses a commit
whose `VERSION` is not X.Y.Z and a tag that already exists. A refusal names the commit and
the reason: fix that cause (a red full run is a real failure to fix or quarantine), then
run it again. Never tag by hand.

Then check whether any PR merged **behind** the release commit, leaving its
fragment stranded (its fix is inside the tag but its fragment sits in
`changelog/unreleased/`, headed for the wrong version):

```bash
git log <old-base>..vX.Y.Z --oneline
git ls-tree vX.Y.Z changelog/unreleased/
```

Fold any stranded user-facing bullet into the release notes and the just-cut
section via a small follow-up PR (this happened on v0.62.0, fixed in #1118).

### 6.10: Publish to npm (after the merge, never before)

Main keeps merging after P, so publish from a throwaway clone whose `main` is the
tag (this is how v0.123.0 shipped). A plain `git checkout vX.Y.Z` does not work:
pnpm refuses a detached checkout (`ERR_PNPM_GIT_UNKNOWN_BRANCH`) and stops to ask
on any branch not named `main`, and the shared checkout already owns the name
`main`. The clone's `main` must have **no upstream**: pnpm's publish check counts
commits on the upstream that HEAD lacks, and once main has moved past P that
fails with `ERR_PNPM_GIT_NOT_LATEST` after the whole build. With no upstream it
has nothing to compare with and passes.

```bash
git clone --shared <main-checkout> <scratch-dir> && cd <scratch-dir>
git remote set-url origin https://github.com/dork-labs/dorkos.git && git fetch origin --tags
git checkout main && git reset --hard vX.Y.Z && git branch --unset-upstream main
pnpm install --frozen-lockfile
TMPDIR=$(realpath "$TMPDIR") pnpm run publish:cli
pnpm run publish:cloud-api
pnpm run publish:connector-providers
```

This only works while the tag's commit is on `main`. `publish:cli` asks GitHub
to prove that, and the queue squashes every merge, so a commit cut off a tag
(a cherry-picked patch on `vX.Y.Z`) is refused and cannot ship this way. There
is no safe hotfix path yet (DOR-3100): ship the fix in the next release from
`main`. Never skip the check to get around it. If a publish fails, retry it in the
same clone.

All three run the same ship gate as `release:tag` against the tag's exact commit
before anything is built or published, and refuse without a PASS. The two package
publishes also refuse unless HEAD is the `vX.Y.Z` tag.

**Release-branch path (DOR-4638, not live until the `release/*` ruleset exists).** A
release cut on `release/vX.Y.Z` is published by the Release Publish workflow on GitHub.
Start it only with `pnpm release:dispatch X.Y.Z <expected-sha> <base-sha>`: it runs the
ship gate on the base the branch was cut at before it dispatches the workflow, whose own
`gate` job runs it again right before npm.
Never dispatch it with a bare `gh workflow run`.

`publish:cli` now resolves the exact merged version tag and same-source Mac native artifact before npm publication. It first uses the trusted repository’s actual default `main` branch and exact GitHub commit comparison to prove the tagged HEAD has merged; a clean local tag alone is insufficient. It refreshes that proof before dispatch, download, build and publication or packing. It starts the manually dispatched Browser Native Release Artifact workflow at that tag if no original run exists, joins an existing in-progress run, and refuses a failed run without retrying it. It downloads the successful original run's artifact and verifies the manifest's GitHub attestation against the exact repository, release tag, source commit and signer workflow. The CLI's normal `prepublishOnly` build then imports those verified observer bytes and binds them to its own CLI and worker files; pnpm's normal publication and git checks remain in place. GitHub CLI authentication and artifact/attestation read access are prerequisites beside the existing npm sign-in.

To build and inspect the exact tarball without publishing, run `pnpm run release:cli:prepare` after Phase 6.9. It uses the same original artifact acquisition, verification and build, packs into a fresh retained temporary directory, and prints the tarball and receipt paths. It does not publish npm or create a GitHub Release. A prepared build is not native runtime acceptance.

The other packages' `prepublishOnly` hooks still build before publishing.

`@dork-labs/cloud-api` publishes **after** the CLI and is **not** allowed to be skipped on a
release that changed it: the hosted control plane resolves the contract from public npm, so a
version tagged here and absent there leaves the two sides describing different wires. If the
contract publish fails where the CLI succeeded, that is a broken release to finish, not a
follow-up to file — retry it with the same auth guidance below. It is a small, dependency-free
package, so nothing about it can fail slowly. (If the publish itself fails — e.g. an expired token — that is a genuine failure: report it and retry per the auth guidance below; do not silently skip it.)

`@dork-labs/connector-providers` publishes **after** `@dork-labs/cloud-api` and is **not** allowed
to be skipped either, on any release. It depends on `@dork-labs/cloud-api` at the exact same
version (`pnpm publish` rewrites its `workspace:*` range), so publishing it first would ship a
package nobody can install until the contract lands. Hosted services install it from public npm at the same
version as the cloud contract, so a release that publishes one and not the other leaves them
unable to install a matching pair. If it fails where the others succeeded, that is a broken release
to finish, not a follow-up to file — retry it with the same auth guidance below.

**npm takes ~10-15 minutes to make the ~19 MB package fetchable.** `+ dorkos@X.Y.Z`
and exit 0 mean accepted, not live. `publish-docker.yml` (started in Phase 6.11b) waits
up to 30 minutes for it (DOR-1606); if it still times out, re-run the failed job once
`npm view dorkos version` answers with the new version.

**Check that what shipped is P.** Main kept merging, so prove the tag is still the
commit the gate passed, and that the publish came from it:

```bash
git -C <main-checkout> fetch origin --tags
git -C <main-checkout> rev-parse vX.Y.Z^{commit}   # must print P, the SHA you tagged in 6.9
git -C <main-checkout> diff --stat <P> vX.Y.Z      # must print nothing
```

Any output from the `diff`, or a different SHA, means the tag moved: stop, and tell
Security and the PM before anything else.

#### 6.10b: Land the notes PR

Right after npm answers, open one PR with the blog post (6.7) and the media archive
(6.6), off current `main`, through `scripts/open-pr.sh` like any PR. It is the only
place they ship, so the post goes live only once the version is installable. Blog
images use **relative** paths (`/product/archive/vX.Y.Z/…`), because the archive
directory is in this same PR and an absolute `https://dorkos.ai/...` URL 404s the
Vercel build (GitHub release notes are the opposite — they need absolute URLs).
Those absolute URLs resolve only once this PR has merged **and** the site has
deployed, so wait for both before 6.11b starts the Desktop Release workflow, which
publishes the draft release with its images. The blog post is then live but not yet
announced: 6.12 still gates every announcement (room post, social, the feedback
sweep). Before this change the post went live with the release PR, before npm.

#### Authentication: use a granular access token, not `npm login`

The npm account has 2FA enabled, so publishing requires a token that bypasses 2FA — a **web-login session token (`npm login`) will fail publish with a `403` demanding "a granular access token with bypass 2fa enabled."** Do not loop on `npm login` / OTP prompts.

The durable fix (lasts up to ~90 days, no per-publish OTP):

1. Create a **granular access token** at https://www.npmjs.com/settings/dorkian/tokens → _Generate New Token → Granular Access Token_:
   - **Expiration:** 90 days (npm's max)
   - **Permissions:** Read and write
   - **Packages and scopes:** select only the `dorkos` package (scopes the blast radius)
   - Granular tokens bypass 2FA automatically — nothing else to toggle.
2. Install it in `~/.npmrc` (replaces any existing web-login token line in place). The user runs this themselves so the secret stays out of the agent transcript:
   ```bash
   npm config set //registry.npmjs.org/:_authToken=npm_YOUR_TOKEN
   ```
3. Verify with `npm whoami` (should print the username with no error), then re-run `pnpm run publish:cli`.

When the token expires (~every couple months), the publish 403s again — repeat step 1 to mint a fresh one. To check auth state without printing the secret: `grep -c "_authToken" ~/.npmrc`.

### 6.10a: Leave the release record (every hand release)

A hand release leaves the same public record the Release Publish workflow leaves
(`scripts/release-record.sh`, Security R4): one **closed** issue titled `Released vX.Y.Z`,
labelled `release-record`. Same title and label, so the two never duplicate. Write it once all
three packages answer on npm, before 6.11:

```bash
gh issue create --title "Released vX.Y.Z" --label release-record --assignee doriancollier \
  --body "Version: X.Y.Z
Merged SHA: <the 40-hex SHA tagged in 6.9>
Released by: <who ran this release>
How: hand release (release.md)
npm: https://www.npmjs.com/package/dorkos/v/X.Y.Z"
gh issue close <the issue number it printed>
```

The body holds those five lines and nothing else: the issue is public. If an issue with that
title and label already exists, open or closed, it is the record: close it if open, and open no
second one.

**This laptop path is ending.** When Dorian turns on npm trusted publishing with tokens
disallowed, 6.10's `pnpm run publish:*` stops working. The hand release then dispatches the daily
release instead (`gh workflow run daily-release.yml --ref main -f action=cut [-f version=X.Y.Z]
[-f confirm=true]`, from #4958), which publishes through Release Publish, writes this record itself
and takes the day's slot. That turns on together with `DAILY_RELEASE_LIVE`; the full rewrite of
this command is DOR-5612.

### 6.11: GitHub Release notes

**Write the notes into the draft GitHub Release that 6.9 created — this is required, not optional, under the unified release model.** The release is the canonical release artifact and the target the "Desktop Release" workflow attaches the macOS + Windows builds to. It is created as a **draft** on purpose: electron-updater ignores draft releases, so installed apps keep reporting "up to date" until every installer + `latest*.yml` is attached and the workflow publishes the draft — closing the window where a "Check for updates" would 404 on a not-yet-uploaded metadata file. That workflow is otherwise **attach-only**: you start it in 6.11b, once this release exists, and it will not create the release itself — it polls for this release and **fails** if it never appears. Skipping the draft therefore fails the desktop build and leaves `dorkos.ai/download/mac` with nothing to serve.

Generate **narrative release notes**, using the `writing-changelogs` skill for structure and the `writing-for-humans` skill for readability:

- **Theme** (1-2 sentences) and **Highlights** (2-3 significant changes with benefit explanations) are written fresh. The theme sentence must pass the **explain-back test** (a non-developer can read it once and say what the release does). Each highlight is **one idea, ≤2 sentences**, never a single run-on carrying three or four claims.
- Embed the 1-3 hero shots selected in 6.6b, following the poster-PNG-plus-motion-link rules in 6.6d. A release with user-visible UI changes always includes at least one visual — do not skip this for a UI-affecting release.
- **All Changes** is copied **verbatim** from the just-created `## [X.Y.Z]` section of `CHANGELOG.md` — do NOT rewrite, regenerate, or summarize; those entries were already reviewed.
- End with install/update instructions (`npm update -g dorkos`) and the compare link: `https://github.com/dork-labs/dorkos/compare/v[prev]...v[new]`.

Write the notes to a file outside the repo, then check that exact file and put it on the draft. **Never write the notes if the check fails.** GitHub turns a bare `@word` into a real ping to a stranger (v0.129.0 pinged three), and a draft sends its pings when it is published. Put each named handle in backticks and run the check again.

```bash
python3 .claude/scripts/release_mentions.py /tmp/dorkos-notes-vX.Y.Z.md
gh release edit vX.Y.Z --notes-file /tmp/dorkos-notes-vX.Y.Z.md
```

If `gh` is unavailable: `brew install gh && gh auth login`, or edit the draft by hand on the repository's Releases page.

**The GitHub Release exists from 6.9 as a draft and now carries the notes above.** The desktop assets (macOS `.dmg` + `.zip` + `.blockmap` + `latest-mac.yml`, Windows `.exe` + `latest.yml` + `.blockmap`) attach **later, asynchronously**: the "Desktop Release" workflow you start on main in 6.11b builds (and, on macOS, signs + notarizes) each platform, uploads the files onto this release, and then — in its `publish` job — flips the draft to **published**. The first-ever notarization from a fresh signing identity can take ~30–65 min; later ones are minutes. Until the workflow publishes it, the release stays a draft — invisible to the auto-updater and the public, which is what prevents the "Check for updates" 404 during the build. Publishing is gated on macOS only: the `publish` job runs only once the macOS build and its install-verification pass, and the Windows alpha (`continue-on-error`) can never block it. If the macOS build or verification fails, the release stays a draft by design (electron-updater ignores drafts, so users keep the previous version) — fix the cause and re-run the failed job, or, once you've confirmed the assets are good, publish by hand: `gh release edit vX.Y.Z --draft=false --latest`.

### 6.11b: Start the publishing workflows on main

Since DOR-4030 only the Community image publishes on the tag push. Each of these three runs only by hand, on `main`, with `tag: vX.Y.Z`; each checks the tag's commit with main's `scripts/ci/tag-is-on-main.sh` and builds exactly that commit. A step that holds a release secret runs in its environment (`release` or `release-mirrors`), which deploys only `main` and has had no reviewer since 2026-11-30, so nothing waits for a person. **Start them while the tag is still the tip of its `release/vX.Y.Z` branch** (for a tag on main, any time): once that branch moves on, the check refuses the tag. Start them in this order:

1. `gh workflow run desktop-release.yml --ref main -f tag=vX.Y.Z`. It builds, signs and notarizes the tag's commit, attaches the installers to the **draft** release, **publishes** it and, when it is the newest published version, marks it **Latest** (the desktop app's updater follows Latest). **Until it finishes, the GitHub Release stays a draft — hidden from the auto-updater and the public** (the npm/CLI release is already live regardless). First-ever notarization can take ~30–65 min; minutes thereafter. Once it publishes, `https://dorkos.ai/download/mac` and `/download/windows` resolve to the new installers and "Check for updates" works. A Windows-alpha failure never blocks the release; a macOS build or verify failure holds the GitHub Release as a draft by design — re-run the failed job from the Actions UI, or publish the draft by hand once its assets look good.
2. `gh workflow run publish-docker.yml --ref main -f tag=vX.Y.Z`. One run builds and pushes both GHCR images (`ghcr.io/dork-labs/dorkos` and the hub image), waiting for npm first, then copies the runtime image it just pushed to Docker Hub by its digest. The Docker Hub step is skipped while the `DOCKERHUB_MIRROR` variable is off.
3. Once step 1 has published the release with its .dmg: `gh workflow run update-homebrew.yml --ref main -f tag=vX.Y.Z` bumps the Homebrew formula and the desktop cask in one run.

The Community image is not on this list: the tag push already started `publish-community.yml`, which builds, pushes and attests it, and attaches its signed manifest to the release (it waits up to ten minutes for the draft release, which 6.9 creates before the tag push). It holds no release secret, and its attestations name the tag, which is what `dorkos community deploy` trusts. Moving it to a dispatch on main changes that trusted identity, so it is its own later PR. Its GHCR package, like the two Docker images', is not yet locked to its workflow (DOR-4795).

**When a brief defers these steps** (as v0.143.0's did: "extras skipped"), the npm release still goes out, and the GitHub Release is published without them so the notes are public, but **not as Latest**: `gh release edit vX.Y.Z --draft=false --latest=false`. Latest must stay on a release with desktop installers, or every installed app's update check finds nothing to install. Deferred is not done: from 180 minutes after the npm publish, `release-watch.yml` lists each place still on the old version in one issue, "Release watch: vX.Y.Z still owes surfaces", until they catch up or a newer release is watched. To catch up later, run the three steps above with the same tag (the tag must still pass `tag-is-on-main.sh`; a tag on main always does). Step 1 marks the release Latest when it is the newest. Say in the report which steps were deferred and link the issue.

Tell the user which of these are running, and link each run (`https://github.com/dork-labs/dorkos/actions/workflows/<file>`, plus `publish-community.yml`'s tag-push run).

### 6.12: Gate — both download links serve the new version

**Nothing about the release is announced (room post, blog, social, feedback sweep) until this passes.** Right after the Desktop Release workflow publishes the draft, check where each stable link redirects:

```bash
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' https://dorkos.ai/download/mac
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' https://dorkos.ai/download/windows
```

Each must print `302` and a URL under `/releases/download/vX.Y.Z/` for the version just released. The site keeps the GitHub release list for at most one minute (`RELEASE_LIST_TTL_MS` in `apps/site/src/lib/desktop-download.ts`), so if a link still shows the previous version, wait a minute and check again. A redirect to `/releases/latest` instead means GitHub refused the site's lookup (rate limit) and the link fell back to the release page; that is safe for people but not a pass, so check again a minute later. Still old after three tries is a bug: stop and file it (DOR-4300 was this failure: 0.135.8 served as 0.135.7 for two hours). The one allowed exception: when the Windows alpha build failed (non-gating), the release has no `.exe`, so `/download/windows` correctly keeps the previous version; say so in the report.

---

## Phase 7: Report

Summarize: version, tag, commit SHA, npm package link (`https://www.npmjs.com/package/dorkos`), GitHub tag/compare links, harness-maintenance outcomes (ADRs progressed, docs reconciled, deferred items), any Check 6 migration notes, and the media outcome from Phase 6.6 (whether a re-capture was required, which shots were archived under `archive/vX.Y.Z/`, any shipped feature noted as missing a shot, and the features.ts catalog decision). Mention that the Docker image publishes to `ghcr.io/dork-labs/dorkos:{version}` from the Phase 6.11b step 2 run, not on the tag push (monitor: `https://github.com/dork-labs/dorkos/actions/workflows/publish-docker.yml`).

If npm publish failed after the tag was pushed: retry `pnpm run publish:cli` in the throwaway clone from 6.10, never from current `main`; check auth with `npm whoami` (see the token section above). Main keeps merging meanwhile; the retry still publishes the tag's commit.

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

- After completing a set of features (minor release)
- After fixing bugs (patch release)
- Before breaking changes (major release)
- At natural milestones (sprint end, before sharing)

**Do NOT release on every commit** — releases represent meaningful milestones.
