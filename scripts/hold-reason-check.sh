#!/usr/bin/env bash
# hold-reason-check.sh — a `hold` label must come with a reason.
#
# --help
# Purpose: a `hold` label must come with a `hold: <reason>` comment, and the
#          reason must not only wait on Security (pr-gates enforces that). Advisory.
# Runs in: the `hold-reason` workflow (never required); open-pr.sh runs --reason.
# To fix:  comment `hold: <why, and who lifts it>` on the PR, or take `hold` off.
#          `scripts/open-pr.sh --hold "<reason>"` posts it for you.
# Usage:   scripts/hold-reason-check.sh <pr-number>
#          scripts/hold-reason-check.sh --reason "<hold reason>"
# --help end
#
#   scripts/hold-reason-check.sh <pr-number>
#   scripts/hold-reason-check.sh --reason "<hold reason>"
#
# Passes when the PR has no `hold` label, or when one of its comments starts
# with `hold:` and says something after it, and the newest such reason does not
# only wait on Security. Fails otherwise, naming the fix.
# Run by .github/workflows/queue-hold-reason.yml, an advisory check (never required).
#
# `--reason "<text>"` judges one reason and reads nothing from GitHub: exit 0
# when it may hold a PR, 1 when it only waits on Security. scripts/open-pr.sh
# runs it on `--hold`, so the rule has one home.
#
# SECURITY IS NOT A HOLD REASON (Dec 16; AGENTS principle 5). `pr-gates`, a
# required check, already refuses a security-path PR until the cloud Security
# review passes or Security's signed marker covers the head, and auto-merge
# waits for that by itself. A `hold` that only waits on Security duplicates that gate
# and then needs a person to lift it after Security has signed: 70 of 109
# post-open Security signs Dec 2-16 came on PRs held that way. A hold needs a
# reason no gate can see: ordering behind another PR, a release, an outside
# dependency, a decision. A reason that names one of those beside Security passes.
#
# WHY. A held PR does not merge (the required not-held check), and nothing
# lifts `hold` automatically: only whoever set it can. A hold with no reason names nobody, so
# nobody lifts it. On 2026-11-20 a brief told agents to open security-path PRs
# with `hold` and 19 PRs sat for 9 hours. scripts/open-pr.sh posts the reason
# itself (`--hold "<reason>"`); this check covers every other way a hold goes
# on, including Codex and OpenCode agents, which run no Claude hooks.
#
# The reason may lag the label by a few seconds (open-pr.sh opens the PR with
# the label, then comments), so a missing reason is re-read HOLD_REASON_TRIES
# times (default 3), HOLD_REASON_WAIT seconds apart (default 15), before it
# fails.
#
# Reads PR metadata only, through `gh api` (GH overrides the binary); it never
# needs the PR's code. REPO defaults to $GITHUB_REPOSITORY, then
# dork-labs/dorkos.
#
# Exit codes: 0 no hold, or a hold with a reason; 1 a hold with no reason, or
# one that only waits on Security; 2 usage, or GitHub could not be read.

# --help (DOR-4950). A gate checked out alone, as the PR-side gates are, runs without it.
gate_help="$(dirname "$0")/lib/gate-help.sh"
# shellcheck source=lib/gate-help.sh
[ ! -r "$gate_help" ] || . "$gate_help"

set -euo pipefail

# A reason that waits on Security: Security (or "sec") then a review word, or
# "wait(s|ing) on/for Security". Oniguruma through jq, matched case-insensitively.
SECURITY_WAIT_RE='\b(security|sec)\b.*\b(review\w*|sign(s|ed|ing|-?off)?|reads?|ok|okay|pass(es|ed)?|approv\w*|lens|verdict|marker|looks?)\b|\bwait(s|ing)?\s+(on|for)\s+(the\s+)?(security|sec)\b|security-(deep-)?reviewed'
# A reason no gate can see, which keeps a hold legitimate even beside Security:
# ordering behind another PR or ticket, a release or freeze, something outside.
OTHER_REASON_RE='\b(after|before|until|once|behind|with)\s+(#|dor-)\d+|#\d+\s+(merges|lands|first)|\b(order|ordering|stacked|depends|dependency|release|freeze|external|upstream|vendor|customer|legal|owner|founder|decision|launch|migration|rollout|deploy)\b'

# Says why and returns 1 when a reason only waits on Security; 2 when jq fails.
security_only() { # $1 the reason
  local verdict
  verdict=$(jq -rn --arg r "$1" --arg s "$SECURITY_WAIT_RE" --arg o "$OTHER_REASON_RE" \
    '($r | test($s; "i")) and (($r | test($o; "i")) | not)') || return 2
  [ "$verdict" = true ] || return 0
  {
    echo "This hold only waits on Security: \"$1\"."
    echo "pr-gates, a required check, already enforces Security: the PR cannot merge until"
    echo "the cloud Security review passes or Security's signed marker covers its head, and"
    echo "auto-merge waits for that by itself, so nobody has to lift a hold afterwards."
    echo "A hold must name a reason no gate can see (AGENTS principle 5): ordering behind"
    echo "another PR, a release, an outside dependency, a decision. Drop the hold, or name that reason."
  } >&2
  return 1
}

if [ "${1:-}" = --reason ]; then
  [ $# -eq 2 ] || {
    echo 'usage: hold-reason-check.sh --reason "<hold reason>"' >&2
    exit 2
  }
  rc=0
  security_only "$2" || rc=$?
  exit "$rc"
fi

GH=${GH:-gh}
REPO=${REPO:-${GITHUB_REPOSITORY:-dork-labs/dorkos}}
tries=${HOLD_REASON_TRIES:-3}
wait=${HOLD_REASON_WAIT:-15}
pr=${1:-}
[ $# -eq 1 ] && [[ "$pr" =~ ^[1-9][0-9]*$ ]] || {
  echo "usage: hold-reason-check.sh <pr-number>" >&2
  exit 2
}
[[ "$tries" =~ ^[1-9][0-9]*$ ]] && [[ "$wait" =~ ^[0-9]+$ ]] || {
  echo "hold-reason-check: HOLD_REASON_TRIES must be a positive number and HOLD_REASON_WAIT a whole number" >&2
  exit 2
}

attempt=1
while :; do
  labels=$("$GH" api "repos/$REPO/issues/$pr/labels?per_page=100" --jq '.[].name') || {
    echo "hold-reason-check: could not read the labels of #$pr" >&2
    exit 2
  }
  if ! grep -qxF hold <<<"$labels"; then
    echo "OK: #$pr has no hold label"
    exit 0
  fi
  # One JSON string per comment, so a multi-line body stays one record.
  bodies=$("$GH" api --paginate "repos/$REPO/issues/$pr/comments?per_page=100" --jq '.[].body | tojson') || {
    echo "hold-reason-check: could not read the comments of #$pr" >&2
    exit 2
  }
  reason=$(jq -r 'select(test("^\\s*hold:\\s*\\S")) | sub("^\\s+"; "") | split("\n")[0]' <<<"$bodies" | tail -1) || {
    echo "hold-reason-check: could not read the comments of #$pr" >&2
    exit 2
  }
  if [ -n "$reason" ]; then
    rc=0
    security_only "${reason#*:}" || rc=$?
    case "$rc" in
      0) echo "OK: #$pr is held: $reason" ;;
      1) echo "FAIL: #$pr is held on Security alone ($reason)" >&2 ;;
      *) echo "hold-reason-check: could not judge the hold reason of #$pr" >&2 ;;
    esac
    exit "$rc"
  fi
  [ "$attempt" -lt "$tries" ] || break
  attempt=$((attempt + 1))
  sleep "$wait"
done

cat >&2 <<EOF
FAIL: #$pr has the hold label and no comment saying why.
A hold with no reason names nobody to lift it, so the PR waits forever.
Whoever added it: comment "hold: <reason, and who lifts it>", or take the label off.
Opening a PR on hold: scripts/open-pr.sh --hold "<reason>" does both at once.
EOF
exit 1
