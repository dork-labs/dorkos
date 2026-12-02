#!/usr/bin/env bash
# The single-quoted jq programs below name jq variables, not shell ones.
# shellcheck disable=SC2016
# Fixture suite for .github/scripts/required-workflow-runs.jq, which finds the
# runs of pr-gates, not-held and release-window by workflow id: the
# repository's own copy and the copy organization ruleset 28474099 runs in its
# place. Needs bash and jq.
#
#   bash scripts/test-required-workflow-runs.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
LIB=$repo_root/.github/scripts
pass=0
fail=0

check() { # name, expected, actual
  if [ "$2" = "$3" ]; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    printf 'FAIL  %s\n        expected: %s\n        actual:   %s\n' "$1" "$2" "$3" >&2
  fi
}
# q <input json> <program>: the module's answer, compact.
q() { jq -c -L "$LIB" 'include "required-workflow-runs"; '"$2" <<<"$1" 2>&1; }

REPO_ID=$(q null 'required_workflows["pr-gates"].repo')
RULESET_ID=$(q null 'required_workflows["pr-gates"].ruleset')
OTHER=999

# --- the ids ---
check 'it names exactly the three workflows the ruleset requires' '["not-held","pr-gates","release-window"]' \
  "$(q null 'required_workflows | keys')"
for w in pr-gates not-held release-window; do
  check "$w is a workflow file on this branch" yes "$([ -f "$repo_root/.github/workflows/$w.yml" ] && echo yes || echo no)"
done
check 'every copy has its own numeric id' 6 "$(q null '[required_workflows[] | .repo, .ruleset] | map(numbers) | unique | length')"
check 'a re-run acts on both copies' "[$REPO_ID,$RULESET_ID]" "$(q null 'rerun_ids("pr-gates")')"

# A head's runs: a run of each copy, and a run named pr-gates at the same path
# from another workflow (a PR's own workflow, say).
run() { # id, workflow_id, conclusion, created_at
  printf '{"id":%s,"workflow_id":%s,"name":"pr-gates","path":".github/workflows/pr-gates.yml","status":"completed","conclusion":"%s","created_at":"%s"}' \
    "$1" "$2" "$3" "$4"
}
RULESET_RUN=$(run 1 "$RULESET_ID" failure 2026-12-01T10:00:00Z)
REPO_RUN=$(run 2 "$REPO_ID" failure 2026-12-01T11:00:00Z)
OTHER_RUN=$(run 3 "$OTHER" failure 2026-12-01T12:00:00Z)

# --- runs_of (re-runs) ---
check 'runs_of finds the ruleset copy' '[1]' "$(q "[$RULESET_RUN,$OTHER_RUN]" 'runs_of("pr-gates") | map(.id)')"
check 'runs_of finds the repository copy when the ruleset copy is absent' '[2]' \
  "$(q "[$REPO_RUN,$OTHER_RUN]" 'runs_of("pr-gates") | map(.id)')"
check 'runs_of acts on both copies when both ran' '[1,2]' "$(q "[$RULESET_RUN,$REPO_RUN,$OTHER_RUN]" 'runs_of("pr-gates") | map(.id)')"
check 'runs_of ignores a run named pr-gates at that path from another workflow' '[]' \
  "$(q "[$OTHER_RUN]" 'runs_of("pr-gates") | map(.id)')"
check "runs_of keeps one workflow's copies apart from another's" '[]' \
  "$(q "[$RULESET_RUN,$REPO_RUN]" 'runs_of("not-held") | map(.id)')"

# --- counted (decisions) ---
check 'counted finds the ruleset copy' '[1]' "$(q "[$RULESET_RUN,$OTHER_RUN]" 'counted("pr-gates"; .workflow_id) | map(.id)')"
check 'counted finds the repository copy when the ruleset copy is absent' '[2]' \
  "$(q "[$REPO_RUN,$OTHER_RUN]" 'counted("pr-gates"; .workflow_id) | map(.id)')"
check 'counted prefers the ruleset copy when both ran' '[1]' \
  "$(q "[$REPO_RUN,$RULESET_RUN]" 'counted("pr-gates"; .workflow_id) | map(.id)')"
check 'counted ignores a run named pr-gates from another workflow' '[]' \
  "$(q "[$OTHER_RUN]" 'counted("pr-gates"; .workflow_id) | map(.id)')"
NESTED=$(jq -nc --argjson r "$RULESET_ID" --argjson o "$REPO_ID" '[{n: "a", w: {id: $r}}, {n: "b", w: {id: $o}}]')
check 'counted reads the id where the caller says it is' '["a"]' "$(q "$NESTED" 'counted("pr-gates"; .w.id) | map(.n)')"

# --- unpassed_reruns (security-verdict.yml) ---
check 'unpassed_reruns: both copies, newest first, never another workflow' '[2,1]' \
  "$(q "[$RULESET_RUN,$REPO_RUN,$OTHER_RUN]" 'unpassed_reruns("pr-gates"; 6)')"
check 'unpassed_reruns finds the ruleset copy alone' '[1]' "$(q "[$RULESET_RUN,$OTHER_RUN]" 'unpassed_reruns("pr-gates"; 6)')"
check 'unpassed_reruns finds the repository copy alone' '[2]' "$(q "[$REPO_RUN,$OTHER_RUN]" 'unpassed_reruns("pr-gates"; 6)')"
PASSED="$(run 4 "$RULESET_ID" success 2026-12-01T13:00:00Z),$(run 5 "$RULESET_ID" skipped 2026-12-01T13:00:00Z),$(run 6 "$REPO_ID" neutral 2026-12-01T13:00:00Z)"
RUNNING=$(run 7 "$RULESET_ID" failure 2026-12-01T14:00:00Z | jq -c '.status = "in_progress" | .conclusion = null')
check 'unpassed_reruns skips passed and unfinished runs' '[1]' "$(q "[$RULESET_RUN,$PASSED,$RUNNING]" 'unpassed_reruns("pr-gates"; 6)')"
MANY=$(for i in 11 12 13 14 15 16 17 18; do run "$i" "$RULESET_ID" cancelled "2026-12-01T10:$i:00Z"; echo; done | jq -cs .)
check 'unpassed_reruns keeps the newest $max' '[18,17,16,15,14,13]' "$(q "$MANY" 'unpassed_reruns("pr-gates"; 6)')"

# --- wiring ---
# Each workflow that loads the module checks it out beside its script.
for wf in security-verdict queue-reentry release-window-refresh; do
  check "$wf.yml checks out the module" yes \
    "$(grep -qE '^ +\.github/scripts/required-workflow-runs\.jq$' "$repo_root/.github/workflows/$wf.yml" && echo yes || echo no)"
done
check 'security-verdict.yml re-runs the runs the module picks' yes \
  "$(grep -qF 'unpassed_reruns("pr-gates"; 6)' "$repo_root/.github/workflows/security-verdict.yml" && echo yes || echo no)"
# A list by workflow file sees only the repository's copy.
check 'no workflow or script lists these runs by workflow file' '' \
  "$(grep -rlE 'actions/workflows/(pr-gates|not-held|release-window)\.yml/runs|--workflow[ =](pr-gates|not-held|release-window)(\.yml)?' \
    "$repo_root/.github/workflows" "$repo_root/scripts" --include='*.yml' --include='*.sh' | grep -v '/scripts/test-required-workflow-runs\.sh$')"

# Dec 1: `gh run rerun` looks up the run's workflow first, which 404s for an org
# ruleset's copy, so the re-run helpers call the REST endpoint instead.
for wf in security-verdict release-window-refresh; do
  f="$repo_root/.github/workflows/$wf.yml"
  check "$wf: re-runs through the REST endpoint" '1 0' \
    "$(grep -c 'actions/runs/$id/rerun"' "$f") $(grep -v '^ *#' "$f" | grep -c 'gh run rerun')"
done
echo "required-workflow-runs fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
