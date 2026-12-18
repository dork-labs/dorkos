#!/usr/bin/env bash
# Fixture suite for scripts/scripts-test-scope.sh, the decision that starts or
# skips scripts-test.yml's `harness` job.
#
# Both directions fail quietly:
#
#   too narrow — a change to a file `harness` asserts against (a workflow, a
#                package manifest, the root vitest config) skips the suite that
#                pins it. The PR goes green having tested nothing, which is the
#                history behind every entry in the list.
#   too broad  — every PR pays four minutes of install and build for nothing.
#
# The first is the one that matters, so every entry of the old workflow-level
# `paths:` filter has a path here that must match, and the near-misses a regex
# translation gets wrong (an unanchored dot, a `*` that crosses a `/`, a prefix
# without its slash) have a path that must not.
#
# Hermetic: stdin in, one word out, no git and no network.
#
#   bash scripts/test-scripts-test-scope.sh
#   SCOPE=/path/to/other.sh bash scripts/test-scripts-test-scope.sh
#
# SCOPE exists so a neutered implementation can be run against the same fixtures
# to show what it stops catching.

set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
scope=${SCOPE:-$repo_root/scripts/scripts-test-scope.sh}

pass=0
fail=0

# expect <want> <label> <paths...>: the paths, one per line, must score <want>.
expect() {
  local want=$1 label=$2
  shift 2
  local got
  got=$(printf '%s\n' "$@" | bash "$scope" 2>/dev/null)
  if [ "$got" = "$want" ]; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    echo "FAIL: $label: expected '$want', got '$got' for: $*" >&2
  fi
}

# --- every entry of the old filter reaches harness ---------------------------
for path in \
  scripts/check-boundary.ts \
  scripts/__tests__/shell-suite-parity.test.ts \
  .agents/skills/creating-pull-requests/scripts/watch-prs.sh \
  .claude/scripts/docs-coverage-map.mjs \
  package.json \
  lefthook.yml \
  turbo.json \
  apps/server/package.json \
  packages/mesh/package.json \
  packages/harness/src/index.ts \
  packages/shared/src/transport.ts \
  vitest.config.ts \
  pnpm-workspace.yaml \
  .claude/hooks/git-guard.mjs \
  contributing/INDEX.md \
  apps/server/eslint.config.js \
  packages/eslint-config/base.js \
  .github/workflows/scripts-test.yml \
  .github/workflows/claude-code-review.yml \
  .github/workflows/review-redispatch.yml \
  .github/workflows/operating-skills-version-check.yml \
  .github/workflows/test.yml \
  .github/workflows/credential-free-build.yml \
  .github/dependabot.yml \
  .github/workflows/publish-community.yml \
  ci/space-server.env \
  apps/server/src/services/core/load-gate/ticket-queue.ts \
  packages/shared/src/config-schema.ts \
  packages/shared/src/config-schema/runtime-settings.ts \
  .github/workflows/typecheck.yml; do
  expect true "in scope: $path" "$path"
done

# --- the near-misses stay out -------------------------------------------------
for path in \
  apps/client/src/App.tsx \
  docs/guides/getting-started.mdx \
  apps/server/src/package.json \
  apps/server/nested/deeper/package.json \
  packages/mesh/src/package.json \
  packages/harness/README.md \
  packages/shared/package-lock.json \
  scriptsx/tool.sh \
  my-scripts/tool.sh \
  apps/scripts/tool.sh \
  packageXjson \
  lefthook.yml.bak \
  apps/site/turbo.json \
  contributing/INDEX.mdx \
  .github/workflows/lint.yml \
  .github/workflows/test.yml.orig \
  .github/workflows/docs-openapi-check.yml \
  .claude/rules/ci-pipeline.md \
  ci/required-checks.json; do
  expect false "out of scope: $path" "$path"
done

# --- whole diffs --------------------------------------------------------------
expect false 'an empty diff reaches nothing' ''
expect false 'several unrelated files' apps/client/src/a.ts apps/site/src/b.tsx docs/c.mdx
expect true 'one relevant file among unrelated ones' apps/client/src/a.ts scripts/x.sh docs/c.mdx

# A large diff whose only match is LAST: the shape that a pipe into `grep -m 1`
# (or `grep -q`) under `pipefail` scores as "no match" once the writer takes
# SIGPIPE. It must still say true.
big=()
for i in $(seq 1 20000); do big+=("apps/client/src/generated/file-$i.ts"); done
expect true 'a 20k-line diff whose one match is last' "${big[@]}" .github/dependabot.yml
expect false 'a 20k-line diff with no match' "${big[@]}"

# --- the caller's side: a real git pipeline under pipefail ---------------------
# The workflow pipes `git diff` into the script. Prove a match mid-stream does
# not kill the writer and flip the verdict.
if out=$(set -o pipefail; printf '%s\n' "${big[@]:0:10000}" scripts/a.sh "${big[@]:10000}" | bash "$scope" 2>/dev/null) && [ "$out" = true ]; then
  pass=$((pass + 1))
else
  fail=$((fail + 1))
  echo "FAIL: a mid-stream match under pipefail: got '${out:-}' (status $?)" >&2
fi

# --- the fixtures mode (DOR-5535) ---------------------------------------------
# Read only by attest-pr-check.sh in the queue: a file here that main changed
# since a PR head was tested means the head's fixtures pass cannot be reused.
expect_mode() { # <mode> <want> <label> <paths...>
  local mode=$1 want=$2 label=$3
  shift 3
  local got
  got=$(printf '%s\n' "$@" | bash "$scope" "$mode" 2>/dev/null)
  if [ "$got" = "$want" ]; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    echo "FAIL: $mode: $label: expected '$want', got '$got' for: $*" >&2
  fi
}
for path in \
  .github/workflows/security-gate.yml \
  .github/scripts/fixtures/security-path-pattern.regex \
  .github/scripts/fixtures/security-deep-path-pattern.regex \
  .github/scripts/security-path-parity.test.mjs \
  tools/security-approve/Policy.swift \
  .github/workflows/lint.yml \
  scripts/open-pr.sh \
  ci/required-checks.json \
  ci/ledger/261129-000000-x.md \
  .claude/hooks/guard.mjs \
  .agents/skills/x/SKILL.md \
  .dork/plugins/flow/config/x.json \
  contributing/INDEX.md \
  packages/ci-steward/src/cli.ts \
  packages/shared/src/transport.ts \
  package.json; do
  expect_mode fixtures true "fixtures reads $path" "$path"
done
expect_mode fixtures false 'app code outside the CI surface' apps/client/src/a.ts apps/site/src/b.tsx docs/c.mdx
expect_mode fixtures false 'an empty list' ''
expect_mode fixtures false 'a .github look-alike outside the root' apps/server/.github/x.yml
expect_mode harness false 'harness keeps its own list: the gate workflow' .github/workflows/security-gate.yml
expect_mode harness true 'harness by name is the default list' scripts/a.sh

# --- the openapi mode: openapi-fresh's own list, not harness's -----------------
# What docs-openapi-check.yml regenerates from and writes. In the merge queue a
# file here that main changed since a PR head was tested means that head's
# openapi-fresh pass cannot be reused (two PRs each regenerating docs/api).
for path in \
  apps/server/src/routes/a.ts \
  packages/shared/src/schemas.ts \
  docs/api/openapi.json \
  docs/api/api/rooms/get.mdx \
  packages/api-client/scripts/generate.ts \
  packages/api-client/package.json \
  packages/api-client/src/generated/openapi.ts \
  scripts/export-openapi.ts \
  apps/site/scripts/generate-api-docs.ts \
  .github/workflows/docs-openapi-check.yml \
  scripts/scripts-test-scope.sh \
  scripts/attest-pr-check.sh \
  package.json \
  pnpm-lock.yaml \
  apps/site/package.json \
  apps/server/package.json \
  packages/shared/package.json \
  VERSION \
  scripts/lib/openapi-version.ts \
  scripts/lib/sse-event-table.ts \
  packages/marketplace/src/index.ts; do
  expect_mode openapi true "openapi-fresh reads $path" "$path"
done
expect_mode openapi false 'outside the generators and their output' apps/client/src/a.ts contributing/ci.md docs/guides/a.mdx
expect_mode openapi false 'harness-only paths are not openapi inputs' scripts/a.sh lefthook.yml packages/harness/src/a.ts
expect_mode openapi false 'a look-alike off the root' apps/server/docs/api/openapi.json
expect_mode openapi false 'an empty list' ''
# Both of docs-openapi-check.yml's decisions read this mode: the pull-request
# scope step and the merge-queue attest (with main's base, DOR-5535's rule).
wf="$(dirname "$scope")/../.github/workflows/docs-openapi-check.yml"
if grep -qF 'bash scripts/scripts-test-scope.sh openapi)' "$wf" \
   && grep -qF 'bash scripts/attest-pr-check.sh openapi-fresh "$HEAD_REF" "$BASE_SHA" openapi' "$wf"; then
  pass=$((pass + 1))
else
  fail=$((fail + 1))
  echo "FAIL: docs-openapi-check.yml must scope its PR run and its queue attest with the openapi mode" >&2
fi

got=$(printf 'scripts/a.sh\n' | bash "$scope" bogus 2>/dev/null)
rc=$?
if [ -z "$got" ] && [ "$rc" -eq 2 ]; then
  pass=$((pass + 1))
else
  fail=$((fail + 1))
  echo "FAIL: an unknown mode must print no verdict and exit 2; got '$got' (status $rc)" >&2
fi

echo "scripts-test-scope: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
