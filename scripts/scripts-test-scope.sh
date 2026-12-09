#!/usr/bin/env bash
# Decide whether a change can reach the `harness` job of scripts-test.yml (and,
# by mode, `fixtures` or `openapi-fresh`: see MODES below).
#
# WHY THIS EXISTS. scripts-test.yml used to scope itself with a workflow-level
# `paths:` filter, written out twice (once per event). That filter had to go
# when its `fixtures` job became a REQUIRED check: a workflow skipped by a path
# filter reports nothing at all, and a required context that never reports keeps
# every unrelated pull request out of the merge queue until it times out. So
# `fixtures` now runs on every event, unscoped (it is about a minute of bash and
# Node with no install), and this list is the ONE copy of the scope that is left.
# It decides only whether `harness` (pnpm install, a turbo build, a typecheck
# and a vitest run: about four minutes) is worth starting. `harness` is being
# made a required check (ledger 261125-110419-harness-required), and a skipped
# required job reports success, so `false` here passes it without running: a
# path missing from this list is a path whose break can merge. In the merge
# queue, main's copy of this list decides (scripts-test.yml's `attest` job).
#
# The entries are the old filter, one for one, translated from GitHub's glob
# syntax to extended regular expressions:
#
#   dir/**           ^dir/
#   apps/*/x.json    ^apps/[^/]+/x\.json$
#   file.ext         ^file\.ext$
#
# Every entry was added after a regression in a file OUTSIDE scripts/ sat out the
# suite that pins it (DOR-668, DOR-670, DOR-1644, DOR-1701, DOR-1781, DOR-1856,
# DOR-2081); scripts-test.yml's header keeps each reason. Removing one is the same
# regression again, so do not prune this list to make a PR cheaper.
#
# Usage:
#   git diff --no-renames --name-only <base>...<head> | scripts/scripts-test-scope.sh
#
# Reads changed paths, one per line, on stdin. Prints exactly one line:
#   true    at least one path can reach `harness`; run it
#   false   none can; skip it
# The matching path (or the absence of one) goes to stderr. An EMPTY stdin
# prints `false`: no change reaches nothing. Exit status is 0 for a verdict.
#
# MODES (DOR-5535). The optional first argument names the job the list is for:
#
#   harness   (the default) the list above: can this change reach `harness`?
#   fixtures  the harness list plus the whole CI and tooling surface `fixtures`
#             reads (workflows and their scripts, the security path list's three
#             homes and its parity test, scripts/, tools/, ci/, the agent and
#             harness folders). `fixtures` itself always runs unscoped on a pull
#             request; this mode is read only by attest-pr-check.sh in the merge
#             queue, to refuse reusing a PR head's pass when main has changed any
#             of these files since that head's merge base. Too broad costs about
#             a minute of a queue runner; too narrow lets a two-PR clash merge
#             (#4653 and #4707 on 2026-11-29), so it is deliberately broad.
#   openapi   NOT the harness list: what `openapi-fresh` (docs-openapi-check.yml)
#             regenerates from, and what it writes: the generators' inputs, the
#             generators, their committed output, and that workflow. Its
#             pull-request scope step and its merge-queue attest both read this,
#             so it is the one copy of that list. In the queue, a PR head's pass
#             is reused only when main changed none of these since that head's
#             merge base: two PRs that each regenerate docs/api can merge clean
#             and still leave a stale spec.
#
# Any other argument prints no verdict and exits 2, which every caller treats
# as "run the job".
#
# Hermetic, and pinned by scripts/test-scripts-test-scope.sh.

set -euo pipefail

SCOPE_PATTERNS=(
  '^scripts/'
  '^\.agents/skills/creating-pull-requests/scripts/'
  '^\.claude/scripts/'
  '^package\.json$'
  '^lefthook\.yml$'
  '^turbo\.json$'
  '^apps/[^/]+/package\.json$'
  '^packages/[^/]+/package\.json$'
  '^packages/harness/src/'
  '^packages/shared/src/'
  '^vitest\.config\.ts$'
  '^pnpm-workspace\.yaml$'
  '^\.claude/hooks/'
  '^contributing/INDEX\.md$'
  '^apps/server/eslint\.config\.js$'
  '^packages/eslint-config/'
  '^\.github/workflows/scripts-test\.yml$'
  '^\.github/workflows/claude-code-review\.yml$'
  '^\.github/workflows/review-redispatch\.yml$'
  '^\.github/workflows/operating-skills-version-check\.yml$'
  '^\.github/workflows/test\.yml$'
  '^\.github/workflows/credential-free-build\.yml$'
  '^\.github/dependabot\.yml$'
  '^\.github/workflows/publish-community\.yml$'
  '^ci/space-server\.env$'
  # scripts/test-load-gate-turn.sh runs the server's own load-gate queue: the
  # repo's heavy runs wait in that line, so a change to it can break them (DOR-4209).
  # It also parses the app's settings through packages/shared/src/config-schema,
  # which '^packages/shared/src/' above already covers; test-scripts-test-scope.sh
  # pins both files in scope, so narrowing that entry goes red.
  '^apps/server/src/services/core/load-gate/'
  # typecheck.yml runs the repo-wide suites in the queue, and
  # scripts/__tests__/repo-wide-suites.test.ts pins that step. A PR that drops
  # the step must run the pin (ledger 261112-185148).
  '^\.github/workflows/typecheck\.yml$'
)

# The CI and tooling surface `fixtures` reads, on top of the harness list.
FIXTURES_EXTRA=(
  '^\.github/'
  '^scripts/'
  '^tools/'
  '^ci/'
  '^\.claude/'
  '^\.agents/'
  '^\.dork/'
  '^contributing/'
  '^packages/ci-steward/'
)

# What `openapi-fresh` regenerates from and writes (mode openapi). A list of its
# own: it replaces SCOPE_PATTERNS, it does not add to it.
OPENAPI_PATTERNS=(
  '^apps/server/src/'
  '^packages/shared/src/'
  '^docs/api/'
  '^packages/api-client/scripts/'
  '^packages/api-client/package\.json$'
  '^packages/api-client/src/generated/'
  '^scripts/export-openapi\.ts$'
  '^apps/site/scripts/generate-api-docs\.ts$'
  '^\.github/workflows/docs-openapi-check\.yml$'
  # The scripts that decide its scope and its reuse in the queue.
  '^scripts/scripts-test-scope\.sh$'
  '^scripts/attest-pr-check\.sh$'
  # What the generators run with: the script lines and dependency versions
  # (zod-to-openapi, fumadocs), the version stamped into the spec, the
  # helpers docs:export-api runs, and packages the route registry imports.
  '^package\.json$'
  '^pnpm-lock\.yaml$'
  '^apps/(server|site)/package\.json$'
  '^packages/shared/package\.json$'
  '^VERSION$'
  '^scripts/lib/(openapi-version|sse-event-table)\.ts$'
  '^packages/marketplace/'
)

mode=${1:-harness}
case "$mode" in
  harness) ;;
  fixtures) SCOPE_PATTERNS+=("${FIXTURES_EXTRA[@]}") ;;
  openapi) SCOPE_PATTERNS=("${OPENAPI_PATTERNS[@]}") ;;
  *)
    echo "scripts-test-scope.sh: unknown mode '$1' (harness, fixtures or openapi)" >&2
    exit 2
    ;;
esac

pattern=$(
  IFS='|'
  printf '%s' "${SCOPE_PATTERNS[*]}"
)

# Read the whole list first, then match from a here-string rather than a pipe:
# `grep -m 1` stops at the first match, and a writer still feeding it through a
# pipe would take SIGPIPE, which `pipefail` scores as a failed pipeline, i.e. as
# "nothing matched", on exactly the large diffs that do match. Draining stdin
# up front also spares the CALLER's `git diff` the same fate.
changed=$(cat)
if hit=$(grep -E -m 1 "$pattern" <<<"$changed"); then
  echo "can reach $mode: $hit" >&2
  echo true
else
  echo "nothing that can reach $mode changed" >&2
  echo false
fi
