/**
 * The `scripts/` suites that read the whole repository, run in the merge queue
 * as the `scripts-repo` project of `scripts/vitest.config.ts`.
 *
 * Most of `scripts/__tests__` checks only the code in `scripts/`. These files
 * also read state anywhere in the tree: a census over `apps/` and `packages/`,
 * an allowlist or baseline, every workflow file, `git ls-files`. A pull request
 * that touches none of `scripts/` can turn one red. The full `scripts` project
 * runs only in `scripts-test / harness`, which is scoped to `scripts/**` and
 * friends on a pull request and does not run in the merge queue, so such a
 * break used to reach `main` and fail every later `scripts/` PR until somebody
 * landed a follow-up (31 failed jobs and three red-main spells in the week of
 * Nov 5, 2026: #3528, #3568, #3564/#3569; ledger 261112-185148).
 *
 * `typecheck.yml` runs that project, because `typecheck` is required,
 * unfiltered and reports on `merge_group`. Whole files, not filtered test
 * names: each file here is fast, and a name filter would silently stop
 * matching when a test is renamed.
 *
 * Every file in the `scripts` project must be in exactly one of
 * {@link REPO_WIDE_SUITES} or {@link HERMETIC_SUITES}, pinned by
 * `scripts/__tests__/repo-wide-suites.test.ts`, so a new suite has to be
 * classified by whoever adds it. When unsure, it is repo-wide. That pin is on
 * the repo-wide list itself: on the hermetic one it ran only in `harness`, so
 * #3640 and #3660 merged unlisted suites and main went red (DOR-4224).
 */

/** Suites with at least one test that reads files outside `scripts/`'s harness scope. */
export const REPO_WIDE_SUITES = [
  // Reads docs/guides/agent-browser.mdx, packages/browser's pin and playwright-core's browsers.json.
  '__tests__/agent-browser-doc-versions.test.ts',
  '__tests__/binary-lane-job.test.ts',
  '__tests__/binary-test-glob.test.ts',
  '__tests__/browser-proof-page.test.ts',
  '__tests__/browser-turbo-build-cache.test.ts',
  '__tests__/build-cache-workflow.test.ts',
  '__tests__/build-stamp.test.ts',
  // Reads docs/api/openapi.json with docs/api/openapi-internal.json, the route
  // census and the server's hand-written OpenAPI registry (DOR-4996).
  '__tests__/check-api-lint.test.ts',
  '__tests__/check-api-lint-list-paging-exemptions.test.ts',
  // Reads the hand-route allowlist beside the document and the route census (DOR-4978).
  '__tests__/check-api-lint-undocumented-route.test.ts',
  '__tests__/check-api-lint-verb-path-exceptions.test.ts',
  '__tests__/check-boundary.test.ts',
  // Reads every file in .github/workflows (DOR-5726).
  '__tests__/check-ci-do-not-track.test.ts',
  // Reads package.json, lefthook.yml and ci/required-checks.json (DOR-4947).
  '__tests__/check-cli.test.ts',
  // Reads apps/server/src/services, the side map and the computer wall's baseline (DOR-5158).
  '__tests__/check-computer-wall.test.ts',
  // Walks apps/server/src from the computer side's roots and reads the closure's baseline (DOR-5158).
  '__tests__/check-computer-closure.test.ts',
  // Runs git in temp repos, and the check reads the entry's committed list (DOR-5158).
  '__tests__/check-computer-entry-imports.test.ts',
  '__tests__/check-design-tokens.test.ts',
  '__tests__/check-design-tokens-floors.test.ts',
  // Reads AGENTS.md, .claude/, .agents/, .dork/, contributing/ and meta/ (DOR-5645).
  'no-composio-cli/__tests__/check-no-composio-cli.test.ts',
  '__tests__/design-tokens-renames.test.ts',
  // Reads apps/server/src/services and the services import boundary's baseline (DOR-4924).
  '__tests__/check-import-boundary.test.ts',
  // Runs git ls-files over apps/server/src and reads the in-session direct-call baseline (DOR-5485).
  '__tests__/check-in-session-direct.test.ts',
  // Loads the import boundary's rule, which reads apps/server's side map (DOR-4924, folder moves).
  '__tests__/import-boundary-moves.test.ts',
  // Reads the owner-checks baseline; builds a TypeScript program over a fixture (DOR-5331).
  '__tests__/check-owner-checks.test.ts',
  '__tests__/check-own-mocks.test.ts',
  '__tests__/check-test-ratio.test.ts',
  // Reads apps/server/src/services and the turn port's baseline (DOR-5232).
  '__tests__/check-turn-port-boundary.test.ts',
  // Scans every app's and package's src, and git greps the kept names (DOR-5598).
  '__tests__/check-vocab-gate-code-names.test.ts',
  // Imports check-vocab-gate.ts, which reads ci/space-server.env as it loads (DOR-5598).
  '__tests__/check-vocab-gate-code-prose.test.ts',
  '__tests__/check-vocab-gate-voice.test.ts',
  '__tests__/check-vocab-gate.test.ts',
  '__tests__/ci-apt-resilience.test.ts',
  '__tests__/code-only.test.ts',
  // Reads codex-binary-macos.yml and scripts/codex-macos-scope.sh (DOR-4402).
  '__tests__/codex-macos-workflow.test.ts',
  '__tests__/codex-sandbox-job.test.ts',
  // Reads docker/seccomp/, apps/site/public/, docs/self-hosting/docker.mdx and
  // the cli-smoke-test workflow (DOR-3800).
  '__tests__/codex-seccomp-profile.test.ts',
  '__tests__/community-acceptance-readiness.test.ts',
  // Reads publish-community.yml and runs scripts/ci/community-pg-green.jq (a Spaces release needs community-pg green).
  '__tests__/community-pg-release-gate.test.ts',
  '__tests__/community-release-workflow.test.ts',
  '__tests__/composio-sdk-import-boundary.test.ts',
  '__tests__/config-glob-scope.test.ts',
  // Reads UserConfigSchema and contributing/configuration.md (DOR-4940).
  '__tests__/config-guide-census.test.ts',
  '__tests__/connector-legacy-authority-absence.test.ts',
  '__tests__/connector-public-copy.test.ts',
  '__tests__/credential-free-workflow.test.ts',
  '__tests__/decision-narrow-only.test.ts',
  '__tests__/dependabot-lockfile-repair-paths.test.ts',
  '__tests__/dependabot-lockstep-families.test.ts',
  '__tests__/deprecated-removal.test.ts',
  '__tests__/extension-child-build-entry.test.ts',
  '__tests__/gate-help.test.ts',
  '__tests__/gray-matter-import-boundary.test.ts',
  // Reads apps/server/eslint.config.js, server source and .claude/rules/dork-home.md (DOR-4940).
  '__tests__/homedir-carve-out-census.test.ts',
  // Reads ci/config.yaml for the second job's disk floor.
  '__tests__/load-gate-turn.test.ts',
  // Reads ci/config.yaml, the root package.json and vitest.config.ts.
  '__tests__/load-wait.test.ts',
  '__tests__/loopback-dial-boundary.test.ts',
  '__tests__/mcp-exclude-copy.test.ts',
  '__tests__/merge-group-runner-label.test.ts',
  // Reads package.json and the server and db Vitest configs.
  '__tests__/native-sqlite.test.ts',
  '__tests__/one-shot-routes.test.ts',
  // Reads docs/api/openapi.json and the repo VERSION file.
  '__tests__/openapi-version.test.ts',
  // Walks every shipped app and package for network senders (DOR-4990).
  '__tests__/outbound-census.test.ts',
  // Reads every workflow and Dockerfile for installs of the packed CLI (DOR-5609).
  '__tests__/packaged-install-publish-age.test.ts',
  '__tests__/playwright-apt-debs.test.ts',
  // Reads test.yml, browser-test.yml, docs-openapi-check.yml,
  // release-branch-contents.yml and changelog-fragment-check.yml (DOR-4639).
  '__tests__/pr-related-step.test.ts',
  // Walks scripts/ and apps/server/eslint-rules/ for baselines and reads package.json (DOR-4948).
  '__tests__/ratchets.test.ts',
  '__tests__/release-branch-ci.test.ts',
  // Reads release-publish.yml: publish needs the npm gate job (DOR-5123).
  '__tests__/release-publish-gate.test.ts',
  // The guard over these two lists. It reads only scripts/, but a new suite
  // can land from any PR, so it must run in the queue too (DOR-4224).
  '__tests__/repo-wide-suites.test.ts',
  // Reads the top level of research/ (DOR-4940).
  '__tests__/research-names-census.test.ts',
  '__tests__/root-eslint-output-scope.test.ts',
  // Reads apps/server/src/services/runtimes (DOR-4940).
  '__tests__/runtime-conformance-census.test.ts',
  // Reads apps/server/vitest.config.ts and every server test file (DOR-4940).
  '__tests__/server-test-location-census.test.ts',
  '__tests__/session-link-boundary.test.ts',
  // Reads packages/shared/package.json and every import of @dorkos/shared in the tree (DOR-4931).
  '__tests__/shared-export-importers.test.ts',
  '__tests__/space-page-versions.test.ts',
  '__tests__/space-server.test.ts',
  // Reads docs/integrations/sse-protocol.mdx and packages/shared's event table (DOR-4986).
  '__tests__/sse-event-table.test.ts',
  // Reads the security path list (.github/scripts/fixtures/) through the classifier (DOR-4834).
  '__tests__/text-only-scope.test.ts',
  '__tests__/tsconfig-extends-resolve.test.ts',
  // Checks that the server's tool census tests it names exist (ledger 261224-000015).
  '__tests__/verify-preopen-plan.test.ts',
  '__tests__/vitest-projects.test.ts',
  // Runs git ls-files and reads AGENTS.md, the rubric, the heartbeat and every skill (DOR-5064).
  '__tests__/work-order-callers.test.ts',
  // Imports packages/shared/src/config-schema.ts and reads the migrations table:
  // a config schema change without `pnpm check:config-migration -- --update`
  // turns it red (DOR-5123).
  'config-migration/__tests__/check-config-migration.test.ts',
  // Imports packages/shared/src/provenance.ts: a change there can turn it red (DOR-5047).
  'provenance/__tests__/provenance-line.test.ts',
  'release-checks/__tests__/chromium-age.test.ts',
  // Lints with packages/eslint-config's preset: a change to the deprecation rule can turn it red (DOR-5744).
  'release-checks/__tests__/deprecations-due.test.ts',
  // Import packages/cli/scripts/release-branch/rules.ts: the release commit must
  // pass the release-branch-contents rule, so a change there can turn these red.
  'release/__tests__/backmerge-checks.test.ts',
  'release/__tests__/backmerge-pick.test.ts',
  'release/__tests__/backmerge.test.ts',
  'release/__tests__/git-data-files.test.ts',
  'release/__tests__/migration-floor.test.ts',
  'release/__tests__/release-commit-cli.test.ts',
  'release/__tests__/release-commit-commit.test.ts',
  'release/__tests__/release-commit-git-data.test.ts',
  'release/__tests__/release-commit.test.ts',
  // Reads the server's agent-release-notes.ts: a change to its shape can turn it red.
  'release/__tests__/stamp-release-notes.test.ts',
] as const;

/**
 * Suites that read only temp fixtures or files inside the harness scope, so
 * `harness` already runs them whenever a change could break them. Several need
 * `packages/harness/dist`, which only `harness` builds.
 */
export const HERMETIC_SUITES = [
  '__tests__/adr-corpus-checks.test.ts',
  '__tests__/agent-hours.test.ts',
  '__tests__/check-api-lint-list-paging.test.ts',
  '__tests__/check-api-lint-lost-stable.test.ts',
  '__tests__/check-copy-length.test.ts',
  '__tests__/check-copy-spec-drift-replay.test.ts',
  '__tests__/check-copy-spec-drift.test.ts',
  '__tests__/check-max-lines.test.ts',
  '__tests__/community-packaged-scope-step.test.ts',
  '__tests__/extension-hono-shipped.test.ts',
  '__tests__/harness-smoke-e2e.test.ts',
  '__tests__/harness-smoke-oracles.test.ts',
  '__tests__/harness-smoke-user-tier-oracle.test.ts',
  '__tests__/harness-smoke-user-tier.test.ts',
  '__tests__/harness-smoke-windows.test.ts',
  '__tests__/harness-smoke.test.ts',
  '__tests__/heavy-turbo-slot.test.ts',
  '__tests__/knip-ratchet.test.ts',
  '__tests__/load-gate-process-tree.test.ts',
  '__tests__/local-gate-shape.test.ts',
  '__tests__/local-worker-cap.test.ts',
  '__tests__/neon-preview-sweep.test.ts',
  '__tests__/no-code-scope-step.test.ts',
  '__tests__/origin-branch-janitor.test.ts',
  '__tests__/pr-test-plan-scriptless.test.ts',
  '__tests__/pr-test-plan.test.ts',
  '__tests__/pre-push-format-gate.test.ts',
  '__tests__/pre-push-midrun-check.test.ts',
  '__tests__/scripts-block-not-versions.test.ts',
  '__tests__/shell-suite-parity.test.ts',
  '__tests__/space-runtime-packages.test.ts',
  '__tests__/staged-lint-check.test.ts',
  '__tests__/turbo-affected-base-pinned.test.ts',
  '__tests__/turbo-build-cache-restore.test.ts',
  '__tests__/unit-shard-workdivision.test.ts',
  '__tests__/verify-proof.test.ts',
  '__tests__/verify-scripts-build.test.ts',
  '__tests__/vitest-flake-reporter.test.ts',
  '__tests__/worktree-janitor-pr-lookup.test.ts',
  '__tests__/worktree-janitor-volumes.test.ts',
  '__tests__/worktree-janitor-worktree-state.test.ts',
  'agent-computer/__tests__/runtime-readiness.test.ts',
  'q3-contention/__tests__/canary.test.ts',
  'q3-contention/__tests__/overlap.test.ts',
  'q3-contention/__tests__/plan.test.ts',
  'q3-contention/__tests__/provision.test.ts',
  'q3-contention/__tests__/sampler.test.ts',
  'q3-contention/__tests__/turns.test.ts',
  'release/__tests__/check-fragments.test.ts',
  'release/__tests__/gh-fetch.test.ts',
  'sharding/__tests__/sequencer.test.ts',
] as const;
