#!/usr/bin/env bash
# qa-go-ask.sh — tell QA when the daily release waits for its GO (DOR-5689).
#
#   scripts/release/qa-go-ask.sh parse <daily-release decision>
#   REPO=<owner/name> scripts/release/qa-go-ask.sh ask <X.Y.Z> <P>
#
# The daily `tag` step waits until scripts/release-gate.sh answers SHIP, and
# the gate checks QA's GO last. A wait for the GO alone shows only in the run
# summary, so nobody hears of it. This script is how they do: daily-release.yml
# runs `parse` on the plan's decision and, when it names a missing GO, `ask`
# in a job allowed to write issues.
#
# `parse` prints `<X.Y.Z> <P>` when the decision is the tag waiting for QA's
#   GO and nothing else (the decision's version, the P the gate was asked
#   about and the P the refusal names all agree), or when it is `QA <X.Y.Z>
#   <P> <tip>` (the release dispatches release-qa.yml for the GO at that
#   release-branch tip, DOR-5740), and nothing otherwise.
# `ask` finds the open issue labelled release-ok titled
#   `QA GO needed: v<X.Y.Z> at <P>`, or opens it. The gate reads GO comments
#   on the 10 newest release-ok issues, so QA answers on that issue. It prints
#   `found <url>` or `opened <url>`. The body never holds the GO line itself:
#   a comment quoting it on a line of its own would count as a GO.
#
# Exit 0: done. 1: a read or write failed. 2: usage.
# Fixtures: scripts/test-qa-go-ask.sh.
set -uo pipefail

GH=${GH:-gh}
SEMVER='^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'
SHA_RE='^[0-9a-f]{40}$'

usage() {
  sed -n '3,5p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
  exit 2
}

parse() {
  local d=$1
  # `QA <X.Y.Z> <P> <tip>`: the release dispatches release-qa.yml for that GO
  # (DOR-5740); the issue still opens, so a person sees the wait too. The
  # issue names the version and P, as QA's own GO line does.
  if [[ "$d" =~ ^QA\ ([0-9.]+)\ ([0-9a-f]{40})\ [0-9a-f]{40}$ ]]; then
    local qv=${BASH_REMATCH[1]} qp=${BASH_REMATCH[2]}
    [[ "$qv" =~ $SEMVER ]] && echo "$qv $qp"
    return 0
  fi
  # daily-release.sh names the version `v<X.Y.Z>`; the v-less form is older wording.
  local re='^WAIT the tag for v?([0-9.]+) waits for release-gate\.sh at P ([0-9a-f]{40}): no QA GO for v([0-9.]+) at P ([0-9a-f]{40});'
  [[ "$d" =~ $re ]] || return 0
  local v=${BASH_REMATCH[1]} p=${BASH_REMATCH[2]} gv=${BASH_REMATCH[3]} gp=${BASH_REMATCH[4]}
  [[ "$v" =~ $SEMVER ]] && [ "$v" = "$gv" ] && [ "$p" = "$gp" ] || return 0
  echo "$v $p"
}

ask() {
  local v=$1 p=$2 title raw url body
  title="QA GO needed: v$v at $p"
  if ! raw=$("$GH" api --hostname github.com --paginate "repos/$REPO/issues?labels=release-ok&state=open&per_page=100" \
    --jq '.[] | select(.pull_request == null) | {title, html_url} | tojson') ||
    ! url=$(jq -rs --arg t "$title" 'map(select(.title == $t)) | first | .html_url // empty' <<<"$raw" 2>/dev/null); then
    echo "::error::qa-go-ask: could not read the open release-ok issues" >&2
    return 1
  fi
  if [ -n "$url" ]; then
    echo "found $url"
    return 0
  fi
  # macOS's bash 3.2 cannot parse an odd number of apostrophes in this text.
  body=$(cat <<EOF
The daily release of v$v waits for QA's GO on this exact commit before it tags.

- Version: \`$v\`
- P: \`$p\`

Check P, then post a comment on this issue with the GO line for this version and this full P, and DorkOS QA's agent provenance line. The format is in \`/system-release\`. The release tags on its next run once the GO is here. Close this issue after posting it.

**A green \`release-qa\` run for this version, P and release-branch tip counts as QA's GO by itself.** Then there is nothing to post here. A pick that lands after the run moves the tip, and that run stops counting.

**QA's GO doesn't wait for the PM** (PM, Dec 29). These changes need the PM's GO on their own pull request, naming its merged head:
- a permission, trust or auth change
- a migration that changes, moves or deletes stored data (not one that only adds tables, columns or indexes)
- a breaking change or removed feature
- a changed default
- a public claim (pricing, sharing, privacy)

The release lead checks for these before each cut. If you find one with no PM GO, tell the release lead and DorkOS PM.

_Opened by daily-release.yml (DOR-5689)._
EOF
)
  if ! url=$("$GH" api --hostname github.com --method POST "repos/$REPO/issues" \
    -f title="$title" -f body="$body" -f 'labels[]=release-ok' --jq .html_url) || [ -z "$url" ]; then
    echo "::error::qa-go-ask: could not open the issue asking QA for its GO" >&2
    return 1
  fi
  echo "opened $url"
}

case "${1:-}" in
  parse)
    [ $# -eq 2 ] || usage
    parse "$2"
    ;;
  ask)
    [ $# -eq 3 ] && [[ "$2" =~ $SEMVER ]] && [[ "$3" =~ $SHA_RE ]] && [ -n "${REPO:-}" ] || usage
    ask "$2" "$3"
    ;;
  *) usage ;;
esac
