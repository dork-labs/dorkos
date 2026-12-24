#!/usr/bin/env bash
# pm-go-paths.sh — does a change touch PM-owned text (ci/pm-go-paths.json)?
#
# --help
# Purpose: name the PM cases a change touches, and label a pull request that
#          touches one `pm-go-needed`. A note for the PM, never a merge gate.
# Runs in: queue-pm-go-label.yml (never required). The release gate applies the
#          same rule, from main's copy of scripts/ci/pm-go-paths.jq.
# To fix:  nothing blocks a merge. The PM posts its GO on the PR, naming the
#          merged head (contributing/ci.md, "The PM's GO"); without it the
#          daily release cuts below the PR.
# Usage:   scripts/ci/pm-go-paths.sh hits <files.json> [<paths.json>]
#          scripts/ci/pm-go-paths.sh label <pr-number>
# --help end
#
# `hits` reads a JSON array of {filename, previous_filename?, patch?} (GitHub's
# pull-request files shape) and prints `<case> <path>` per hit. Exit 0 when a
# case applies, 1 when none does, 2 when an input cannot be read. <paths.json>
# defaults to ci/pm-go-paths.json beside this checkout.
#
# `label <n>` reads PR <n>'s files (every page; GH, REPO and GH_TOKEN as gh's),
# and adds the list's label when a case applies and the label is not there yet.
# It never removes the label: a person may have added it, and the release gate
# decides from the merged change, not from the label. A fork's pull request has
# a read-only token, so its write fails with a warning and exit 0: the label is
# a note, and a failed note must not read as a failed check.
#
# DOR-5741 (PM ruling, Dec 23): PRs that change PM-owned text get a PM GO; the
# release gate (scripts/release-gate.sh) is the backstop.
# Fixtures: scripts/test-pm-go-paths.sh.
set -uo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
GH=${GH:-gh}
REPO=${REPO:-${GITHUB_REPOSITORY:-dork-labs/dorkos}}
LIST=${PM_GO_PATHS:-$here/../../ci/pm-go-paths.json}

usage() {
  sed -n '/^# --help$/,/^# --help end$/p' "${BASH_SOURCE[0]}" | sed '1d;$d;s/^# \{0,1\}//' >&2
  exit 2
}

# hits <files.json> <paths.json>
hits() {
  local out
  jq -e '.cases | type == "array" and length > 0' "$2" >/dev/null 2>&1 || { echo "pm-go-paths: cannot read $2" >&2; return 2; }
  jq -e 'type == "array"' "$1" >/dev/null 2>&1 || { echo "pm-go-paths: cannot read $1" >&2; return 2; }
  out=$(jq -r -L "$here" --slurpfile cfg "$2" 'include "pm-go-paths"; pm_hits($cfg[0])[] | "\(.case) \(.path)"' "$1") ||
    { echo "pm-go-paths: could not match $1" >&2; return 2; }
  [ -n "$out" ] || return 1
  printf '%s\n' "$out"
}

label() {
  local pr=$1 name found rc labels line
  [[ "$pr" =~ ^[1-9][0-9]{0,9}$ ]] || usage
  tmp=$(mktemp -d) || exit 2
  trap 'rm -rf "$tmp"' EXIT
  if ! "$GH" api --paginate "repos/$REPO/pulls/$pr/files?per_page=100" \
    --jq '.[] | {filename, previous_filename, patch} | tojson' >"$tmp/files.jsonl" ||
    ! jq -s . "$tmp/files.jsonl" >"$tmp/files.json" 2>/dev/null; then
    echo "::warning::pm-go-paths: could not read the files of #$pr; no label added."
    return 0
  fi
  found=$(hits "$tmp/files.json" "$LIST")
  rc=$?
  [ "$rc" -eq 2 ] && { echo "::warning::pm-go-paths: could not match the files of #$pr; no label added."; return 0; }
  [ "$rc" -eq 1 ] && { echo "pm-go-paths: #$pr changes no PM-owned text."; return 0; }
  name=$(jq -r .label "$LIST")
  echo "pm-go-paths: #$pr changes PM-owned text:"
  while IFS= read -r line; do printf '  %s\n' "$line"; done <<<"$found"
  # Read first, then match: `gh ... | grep -q` under pipefail can read a match as none.
  if labels=$("$GH" api "repos/$REPO/issues/$pr/labels" --jq '.[].name' 2>/dev/null) && grep -qxF -- "$name" <<<"$labels"; then
    echo "pm-go-paths: #$pr already carries $name."
    return 0
  fi
  if "$GH" api --method POST "repos/$REPO/issues/$pr/labels" -f "labels[]=$name" >/dev/null; then
    echo "pm-go-paths: added $name to #$pr; the PM posts its GO naming the merged head."
  else
    echo "::warning::pm-go-paths: could not add $name to #$pr (a fork's token is read-only); the PM adds it by hand."
  fi
  return 0
}

case "${1:-}" in
  hits) { [ $# -eq 2 ] || [ $# -eq 3 ]; } || usage; hits "$2" "${3:-$LIST}" ;;
  label) [ $# -eq 2 ] || usage; label "$2" ;;
  -h | --help) usage ;;
  *) usage ;;
esac
