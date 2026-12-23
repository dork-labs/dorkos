#!/usr/bin/env bash
# Fail when retired merge wording comes back into live docs or instructions.
#
# --help
# Purpose: fail when a live doc, skill, rule, script comment or workflow tells
#          a reader to merge the way the team retired (arming PRs by hand or
#          with a script, holds that wait on Security, a label as Security's
#          sign-off, the PM waiver).
# Runs in: the required `typecheck` and `policy` jobs (typecheck.yml); by hand.
# To fix:  for opening and merging PRs, point to the team's landing-prs skill;
#          repo facts live in contributing/ci.md. A line that must quote the
#          wording ends with a comment holding `merge-wording-allow` and a
#          reason; a file that records history goes in
#          scripts/merge-wording/allowlist.txt with its reason.
# Usage:   bash scripts/check-merge-wording.sh   (ROOT=<dir> to scan another checkout)
# --help end
#
# WHY. The team's rules for opening and merging a PR moved to one private skill
# (landing-prs) that lives outside this repo. What stays here is the facts the
# repo owns: contributing/ci.md and the gates themselves. Before the move the
# same rules were restated in a dozen skills, briefs, heartbeats and script
# comments, and every rule change left some of them behind: an agent reading an
# old copy arms PRs with a retired script, or holds a PR for Security when the
# required pr-gates check already waits for Security. This check stops the
# retired wording from drifting back.
#
# WHAT IT FLAGS (case-insensitive, one line at a time):
#   - `arm.sh`, the retired local arm script (`alarm.sh` and `arm-door.sh` are
#     not it: the match needs no letter, digit, `.`, `-` or `_` in front);
#   - `arm-door` (and `arm-door.yml`, the retired workflow) and
#     `should-arm-automerge`, the retired arming machinery. Two scripts still
#     run under those names: scripts/arm-door.sh is pr-gates' decision code and
#     scripts/should-arm-automerge.sh defines a repeat ejection for
#     queue-repeat-guard and queue-reentry. While a script exists, its name
#     (`arm-door`, `arm-door.sh`, `scripts/arm-door`, `test-arm-door.sh`) is a
#     fact and passes; `arm-door.yml` never does. Delete or rename the script
#     and every mention of it turns into a hit;
#   - `merge-tail` (or `merge-tail.yml`) within 40 characters of "arm",
#     "arms", "armed" or "arming", either order, in the same sentence: the
#     retired workflow that armed PRs. The `dorkos-merge-tail` GitHub App
#     still runs other workflows, so its name alone passes, and so does a
#     recorded job id such as `wf.merge-tail.arm`;
#   - "arm script", the retired local arming;
#   - "re-arm" and "never arm" within 60 characters of a PR word (a PR, a
#     merge, auto-merge, the queue, an ejection), in the same sentence. Product
#     code re-arms timers, watches and budgets all day, sometimes beside a
#     message queue, so in code under apps/ and packages/ the rule is off; their
#     Markdown is still read;
#   - "arm your PR" / "arm your own PR";
#   - a hold that waits on Security or review: "hold until Security", "hold
#     for review", "hold: waiting on Security";
#   - `security-reviewed` in Markdown, unless a negation ("not", "alone",
#     "never", "note") sits within 40 characters of it, either side, in the
#     same sentence: that says the label is not a sign-off. A negation further
#     off or in the next sentence does not count. In code the label name is
#     data (Security still adds the label), so only prose is judged;
#   - "PM waiver" and "waiver file".
#
# WHAT IT LEAVES ALONE: the `hold` label itself, `--hold`, `not-held`,
# `MERGE_FREEZE`, `gh pr merge --auto`, and a "hand arm" (still a term in
# the creating-pull-requests skill).
#
# WHAT IT READS. Tracked files (git ls-files) ending .md, .mdx, .sh, .ts, .mjs,
# .js, .yml, .yaml or .json, minus the globs in
# scripts/merge-wording/allowlist.txt, each with its reason there. A line
# carrying `merge-wording-allow` is skipped. It refuses to pass on a scan of
# fewer than MIN_FILES files (default 1000), so a broken pathspec or a moved
# checkout cannot pass by reading nothing.
#
# Pinned by scripts/test-check-merge-wording.sh.

gate_help="$(dirname "$0")/lib/gate-help.sh"
# shellcheck source=lib/gate-help.sh
[ ! -r "$gate_help" ] || . "$gate_help"

set -uo pipefail

ROOT="${ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
MIN_FILES="${MIN_FILES:-1000}"
ALLOWLIST="$ROOT/scripts/merge-wording/allowlist.txt"
MARKER='merge-wording-allow'

# Every rule, as "<name>|<extended regex>". The regexes run case-insensitively.
# A boundary is written out, `(^|[^[:alnum:]])`, because grep and bash 3.2 have
# no portable \b.
B='(^|[^[:alnum:]])'
E='([^[:alnum:]]|$)'
# A PR word, for "re-arm" and "never arm" (see the header).
W='(prs?|pull requests?|auto-?merge|merge[ds]?|merging|queue[ds]?|ejected|ejections?)'
REARM='(re-arm|never arm)'
# "arm" as a verb: arm, arms, armed, arming (not alarm, farm or army, and not
# an id segment such as the recorded job id `wf.merge-tail.arm`).
ARM="(^|[^[:alnum:]._])arm(s|ed|ing)?${E}"
RULES=(
  "arm.sh|(^|[^[:alnum:]_.-])arm\\.sh"
  "arm-door|arm-door"
  "should-arm-automerge|should-arm-automerge"
  "merge-tail arming|merge-tail(\\.yml)?[^.;]{0,40}${ARM}|${ARM}[^.;]{0,40}merge-tail"
  "arm script|${B}arm scripts?${E}"
  "re-arm a PR|${B}${REARM}[^.;]{0,60}${B}${W}${E}|${B}${W}${E}[^.;]{0,60}${REARM}"
  "arm your PR|${B}arm your (own )?(pr|pull request)"
  "hold for Security|${B}hold (until|for) (security|review)|${B}hold[^.]*waiting (on|for) (security|review)"
  "security-reviewed as a gate|security-reviewed"
  "PM waiver|${B}pm('s)? waiver|waiver file"
)
# A line that says the label is not a sign-off is the rule, not a breach of it:
# a negation within 40 characters of the label, either side, same sentence.
NEG="${B}(not|alone|never|note)${E}"
NEGATED="${NEG}[^.;]{0,40}security-reviewed|security-reviewed[^.;]{0,40}${NEG}"
# Scripts that still run under their old names. Longest first.
LEGACY_SCRIPTS=(should-arm-automerge-input should-arm-automerge arm-door)

# The names of the legacy scripts that exist in ROOT. Each mention of one is
# removed from a line before it is judged, except `<name>.yml`.
live_names=''
for s in "${LEGACY_SCRIPTS[@]}"; do
  [ -f "$ROOT/scripts/$s.sh" ] || continue
  live_names="${live_names:+$live_names|}$s"
done
LIVE_RE="(scripts/)?(test-)?($live_names)(\\.sh|[^.[:alnum:]-]|$)"

# Pathspecs: the text types, minus the allowlist.
pathspec=('*.md' '*.mdx' '*.sh' '*.ts' '*.mjs' '*.js' '*.yml' '*.yaml' '*.json')
if [ -f "$ALLOWLIST" ]; then
  while IFS= read -r raw || [ -n "$raw" ]; do
    entry="${raw%%#*}"
    entry="${entry%"${entry##*[![:space:]]}"}"
    entry="${entry#"${entry%%[![:space:]]*}"}"
    [ -n "$entry" ] || continue
    case "$raw" in
      *'#'*) ;;
      *)
        echo "check-merge-wording: $ALLOWLIST: '$entry' has no reason (add '# why')" >&2
        exit 2
        ;;
    esac
    pathspec+=(":(exclude,glob)$entry")
  done <"$ALLOWLIST"
fi

if ! git -C "$ROOT" rev-parse --git-dir >/dev/null 2>&1; then
  echo "check-merge-wording: $ROOT is not a git checkout; nothing to scan" >&2
  exit 2
fi
count=$(git -C "$ROOT" ls-files -- "${pathspec[@]}" | wc -l | tr -d ' ')
if [ "$count" -lt "$MIN_FILES" ]; then
  echo "check-merge-wording: only $count files to scan (floor $MIN_FILES); the pathspecs no longer match this checkout" >&2
  exit 2
fi

# A fixed-string git grep finds the candidate lines and bash judges each one
# against RULES. Handing git grep the rules themselves took 25 s of wall clock
# (the bounded repeats under -i); this takes well under one. Every rule needs
# one of these strings, so a new rule needs its string here too (the fixtures
# seed each rule).
PREFILTER=(-e 'arm.sh' -e 'arm-door' -e 'should-arm-automerge' -e 'merge-tail'
  -e 're-arm' -e 'never arm' -e 'arm your' -e 'arm script' -e 'security-reviewed'
  -e 'waiver' --or '(' -e 'hold' --and '(' -e 'security' -e 'review' ')' ')')
# -z ends the path and the line number with a NUL instead of a colon, so a path
# with a space, a colon or a non-ASCII letter comes through raw (without it, git
# quotes non-ASCII paths and the report names a path that does not exist). Bash
# variables cannot hold a NUL, so tr turns each into the unit separator, \037.
SEP=$'\037'
candidates=$(git -C "$ROOT" grep -z -nIiF "${PREFILTER[@]}" -- "${pathspec[@]}" | tr '\000' '\037')
status=$?
if [ "$status" -gt 1 ]; then
  echo "check-merge-wording: git grep failed (exit $status)" >&2
  exit 2
fi

shopt -s nocasematch
hits=0
while IFS= read -r hit; do
  [ -n "$hit" ] || continue
  file="${hit%%"$SEP"*}"
  rest="${hit#*"$SEP"}"
  lineno="${rest%%"$SEP"*}"
  line="${rest#*"$SEP"}"
  [[ "$line" == *"$MARKER"* ]] && continue
  judged="$line"
  if [ -n "$live_names" ]; then
    while [[ "$judged" =~ $LIVE_RE ]]; do
      judged="${judged/"${BASH_REMATCH[0]}"/ live-script }"
    done
  fi
  for rule in "${RULES[@]}"; do
    name="${rule%%|*}"
    re="${rule#*|}"
    [[ "$judged" =~ $re ]] || continue
    match="${BASH_REMATCH[0]}"
    case "$name" in
      're-arm a PR')
        case "$file" in
          apps/*.md | apps/*.mdx | packages/*.md | packages/*.mdx) ;;
          apps/* | packages/*) continue ;;
        esac
        # Report the verb, not the PR word beside it.
        [[ "$match" =~ $REARM ]] && match="${BASH_REMATCH[0]}"
        ;;
      'security-reviewed as a gate')
        case "$file" in *.md | *.mdx) ;; *) continue ;; esac
        [[ "$judged" =~ $NEGATED ]] && continue
        ;;
    esac
    if [ "$hits" -eq 0 ]; then
      echo "check-merge-wording: retired merge wording in live docs or instructions:" >&2
      echo "" >&2
    fi
    hits=$((hits + 1))
    match="${match#"${match%%[[:alnum:]]*}"}"
    match="${match%"${match##*[[:alnum:]]}"}"
    printf '  %s:%s: %s (%s)\n' "$file" "$lineno" "$match" "$name" >&2
    break
  done
done <<<"$candidates"
shopt -u nocasematch

if [ "$hits" -gt 0 ]; then
  {
    echo ""
    echo "Fix: opening and merging PRs, point to the team's landing-prs skill; repo facts live in contributing/ci.md."
    echo "A line that must quote the wording ends with a comment holding '$MARKER' and a reason;"
    echo "a file that records history goes in scripts/merge-wording/allowlist.txt with its reason."
  } >&2
  exit 1
fi

echo "check-merge-wording: clean — no retired merge wording in $count files."
