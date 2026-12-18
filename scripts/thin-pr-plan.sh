#!/usr/bin/env bash
# Work out the THIN test plan for one pull request push (DOR-5579 step 4,
# ledger 261216-123440). check-thin-pr-shadow.yml runs this on every non-draft pull
# request, runs the unit half of the plan on one or two shards
# (scripts/thin-pr-unit.sh), and uploads the plan with its timings. Nothing
# reads the answer to gate anything: the shadow lane never fails and is never
# required. After its evaluation window the ci-steward compares the uploaded
# plans with queue ejections, red main runs and known failures, to count what a
# thin pull request lane would have missed before step 5 makes it the real one.
#
# WHAT "THIN" MEANS. Today's pull request lane falls back to every planned
# suite, whole, on any doubt about the change as a whole
# (scripts/pr-related-scope.sh lists the cases). The thin plan never does: it
# is the aggressive bet the plan (plan-thin-gates.md, "Target") wants measured.
#
#   unit     Vitest's import graph from each changed code file, through
#            scripts/pr-related-tests.sh, in the packages that own a changed
#            code file and the workspace packages that depend on one directly.
#            That runner still runs ONE package whole in its own narrow cases
#            (a changed source no test imports, no built copy, an unreadable
#            graph); thin-pr-unit.sh records which, so the timings say so.
#            Config, lockfile, scripts/, .github/, ci/, deleted files and files
#            that are not code choose NO test here; they are listed under
#            `ignored`, with why, so a miss can be traced to its cause.
#   browser  the @smoke set when scripts/browser-smoke-scope.sh says a browser
#            leg can load the change, plus every changed spec under apps/e2e
#            (every spec there is *.spec.ts today). The shadow job does not run
#            these: browser-smoke already runs the @smoke set on the same push,
#            so its own timings are the measure.
#
# Usage: scripts/thin-pr-plan.sh <base-sha> <head-sha>
#   SMOKE_SCOPE: the browser-smoke-scope.sh to ask (default: the one beside
#   this script). The workflow passes the base commit's copy.
#
# Prints one JSON object and exits 0, always:
#   {"ok": true, "base", "head", "changed": [..],
#    "unit": {"files": [..], "packages": [..], "dirs": [..], "shards": 0|1|2},
#    "browser": {"smoke": true|false, "specs": [..]},
#    "ignored": [{"path", "why"}]}
# or {"ok": false, "reason": "..."} when it cannot decide (wrong arguments, a
# revision git cannot resolve, a diff that errors, no jq, a package name that
# is not a plain npm name). Pinned by scripts/test-thin-pr-plan.sh.

set -uo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
smoke_scope=${SMOKE_SCOPE:-$here/browser-smoke-scope.sh}

no() {
  # jq may be the thing that is missing, so this one is printed by hand. The
  # reasons below never hold a double quote or a backslash.
  printf '{"ok":false,"reason":"%s"}\n' "$1"
  exit 0
}

if [ $# -ne 2 ] || [ -z "$1" ] || [ -z "$2" ]; then
  no 'usage: thin-pr-plan.sh <base-sha> <head-sha>'
fi
command -v jq >/dev/null 2>&1 || no 'jq is not on PATH'
base=$(git rev-parse --verify --quiet "$1^{commit}") || no 'cannot resolve the base'
head=$(git rev-parse --verify --quiet "$2^{commit}") || no 'cannot resolve the head'

status=$(git -c core.quotePath=false diff --no-renames --name-status "$base" "$head") ||
  no 'git could not diff the base against the head'

code_re='\.(ts|tsx|js|jsx|mjs|cjs|mts|cts)$'
# A package name goes into a space-separated list and a GitHub output line, so
# only a plain npm name is accepted: no spaces, no control characters.
name_re='^(@[a-z0-9._-]+/)?[a-z0-9._-]+$'

# The package name in <dir>/package.json, or nothing.
name_of() { jq -r '.name // empty' "$1/package.json" 2>/dev/null; }
has_tests() { jq -e '.scripts.test' "$1/package.json" >/dev/null 2>&1; }

changed=()
candidates=() # "<dir>\t<path>": changed code files, owner not yet judged
specs=()
ignored=()
ignore() { ignored+=("$(jq -nc --arg path "$1" --arg why "$2" '{path: $path, why: $why}')"); }

while IFS=$'\t' read -r kind path; do
  [ -n "$kind" ] || continue
  changed+=("$path")
  if [[ $path =~ ^apps/e2e/.+\.spec\.ts$ ]] && [ "$kind" != D ]; then
    specs+=("$path")
    continue
  fi
  case $kind in
    A | M) ;;
    *)
      ignore "$path" 'deleted or changed type; no import graph reaches it'
      continue
      ;;
  esac
  if ! [[ $path =~ ^((apps|packages)/[^/]+)/ ]]; then
    ignore "$path" 'outside the workspace packages'
    continue
  fi
  dir=${BASH_REMATCH[1]}
  if ! [[ $dir =~ ^(apps|packages)/[A-Za-z0-9._-]+$ ]]; then
    ignore "$path" 'its package folder name is not plain'
    continue
  fi
  if ! [[ $path =~ $code_re ]] || [[ $path =~ \.d\.[cm]?ts$ ]]; then
    ignore "$path" 'not a code module'
    continue
  fi
  if [ "$dir" = apps/e2e ]; then
    ignore "$path" 'a browser helper; the browser half covers apps/e2e'
    continue
  fi
  candidates+=("$dir"$'\t'"$path")
done <<<"$status"

# The owners of the changed code files, by name.
owners=()
names=()
for entry in "${candidates[@]+"${candidates[@]}"}"; do owners+=("${entry%%$'\t'*}"); done
if [ ${#owners[@]} -gt 0 ]; then
  sorted=()
  while IFS= read -r dir; do sorted+=("$dir"); done < <(printf '%s\n' "${owners[@]}" | sort -u)
  owners=("${sorted[@]}")
  for dir in "${owners[@]}"; do
    name=$(name_of "$dir")
    if [ -n "$name" ]; then
      [[ $name =~ $name_re ]] || no 'a changed package has a name that is not a plain npm name'
      names+=("$name")
    fi
  done
fi
names_json=$(printf '%s\n' "${names[@]+"${names[@]}"}" | jq -Rsc 'split("\n") | map(select(length > 0))')

# The planned packages: each owner with a test script, and every workspace
# package with a test script that names an owner as a direct dependency (its
# tests import the owner's build). `reached` records which owners some planned
# package depends on, so an owner with no tests of its own still counts.
dirs=()
reached='[]'
for dir in "${owners[@]+"${owners[@]}"}"; do
  if has_tests "$dir"; then dirs+=("$dir"); fi
done
if [ ${#names[@]} -gt 0 ]; then
  for manifest in apps/*/package.json packages/*/package.json; do
    [ -f "$manifest" ] || continue
    dir=${manifest%/package.json}
    [ "$dir" != apps/e2e ] || continue
    has_tests "$dir" || continue
    hits=$(jq -c --argjson names "$names_json" '
      [.dependencies, .devDependencies, .peerDependencies, .optionalDependencies]
      | map(select(. != null) | keys[]) as $deps
      | $names | map(select(. as $n | $deps | index($n)))' "$manifest" 2>/dev/null) || continue
    if [ "$hits" != '[]' ]; then
      dirs+=("$dir")
      reached=$(jq -nc --argjson a "$reached" --argjson b "$hits" '$a + $b | unique')
    fi
  done
fi
if [ ${#dirs[@]} -gt 0 ]; then
  sorted=()
  while IFS= read -r dir; do sorted+=("$dir"); done < <(printf '%s\n' "${dirs[@]}" | sort -u)
  dirs=("${sorted[@]}")
fi

# A changed code file is unit work when its owner has tests or a planned
# package depends on its owner; otherwise nothing could run for it.
files=()
for entry in "${candidates[@]+"${candidates[@]}"}"; do
  dir=${entry%%$'\t'*}
  path=${entry#*$'\t'}
  name=$(name_of "$dir")
  if has_tests "$dir" || { [ -n "$name" ] && jq -e --arg n "$name" 'index($n) != null' >/dev/null <<<"$reached"; }; then
    files+=("$path")
  else
    ignore "$path" 'its package has no test script and no package with tests depends on it'
  fi
done

packages=()
for dir in "${dirs[@]+"${dirs[@]}"}"; do
  name=$(name_of "$dir")
  [ -n "$name" ] || no 'a planned package has no name'
  [[ $name =~ $name_re ]] || no 'a planned package has a name that is not a plain npm name'
  packages+=("$name")
done

# Two shards when the plan reaches one of the three big suites, else one.
shards=0
if [ ${#dirs[@]} -gt 0 ] && [ ${#files[@]} -gt 0 ]; then
  shards=1
  for dir in "${dirs[@]}"; do
    case $dir in apps/server | apps/client | packages/shared) shards=2 ;; esac
  done
fi

smoke=true
if [ -f "$smoke_scope" ] && verdict=$(bash "$smoke_scope" "$base" "$head" 2>/dev/null) && [ "$verdict" = false ]; then
  smoke=false
fi

arr() { printf '%s\n' "$@" | jq -Rsc 'split("\n") | map(select(length > 0))'; }

jq -nc \
  --arg base "$base" --arg head "$head" \
  --argjson changed "$(arr "${changed[@]+"${changed[@]}"}")" \
  --argjson files "$(arr "${files[@]+"${files[@]}"}")" \
  --argjson packages "$(arr "${packages[@]+"${packages[@]}"}")" \
  --argjson dirs "$(arr "${dirs[@]+"${dirs[@]}"}")" \
  --argjson shards "$shards" \
  --argjson smoke "$smoke" \
  --argjson specs "$(arr "${specs[@]+"${specs[@]}"}")" \
  --argjson ignored "$(printf '%s\n' "${ignored[@]+"${ignored[@]}"}" | jq -sc '.')" \
  '{ok: true, base: $base, head: $head, changed: $changed,
    unit: {files: $files, packages: $packages, dirs: $dirs, shards: $shards},
    browser: {smoke: $smoke, specs: $specs},
    ignored: $ignored}' || no 'jq could not write the plan'
