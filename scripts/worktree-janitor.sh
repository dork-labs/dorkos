#!/usr/bin/env bash
# Remove the worktrees and local branches that finished work left behind.
#
# This is the driver; scripts/should-reap-worktree.sh is the decision, and every
# refusal it can make is pinned by fixtures. Read that header before changing
# anything here — the safety argument lives there, not in this file.
#
# The default pass is LOCAL: your worktrees and your local refs. GitHub's
# "automatically delete head branches" setting (enabled 2026-08-03) removes a
# branch from origin when its PR merges, but it never sees a branch that did not
# become a PR: a Codex attempt that lost to a sibling, a `codex/archive/*` twin, a
# review branch nobody opened. Those piled up twice (402 in
# research/20260801_worktree-and-branch-sweep.md; again by 2026-09-25, each one
# holding a Neon preview database). `--origin` is the opt-in pass for them,
# implemented in scripts/origin-branch-janitor.ts: it reports every origin branch
# with no open PR and no worktree here, and `--origin --fix` deletes only those
# already in main or whose merged PR had the same tip. Its header has the rules.
#
# Usage:
#   scripts/worktree-janitor.sh            # report what would go, write nothing
#   scripts/worktree-janitor.sh --fix      # actually remove them
#   scripts/worktree-janitor.sh --json     # machine-readable plan, writes nothing
#   scripts/worktree-janitor.sh --origin   # origin branches instead; add --fix or --json
#
# Dry run is the default and --fix is the only thing that writes, because the
# habit this replaces was "an agent decides cleanup is in scope and starts
# deleting". Seeing the plan first is the whole point.
#
# Never add `pnpm store prune` here, and never run it by hand while any lane is
# active. Every worktree shares one pnpm store, so pruning it makes the next
# install in each live worktree download everything again: about 12 GB of
# re-installs on 2026-11-20, more than the cleanup that ran it had freed.
#
# Requires git, jq and an authenticated gh. All three are checked up front: a
# missing one is a hard error, never a quiet empty plan.
#
# Known limit: a lookup that SUCCEEDS and says a branch has zero pull requests is
# indistinguishable from a branch that genuinely has none, so it is taken at face
# value and that branch reports "NONE". What bounds that is rule 2's second half —
# a ref is only reaped under NONE when origin also carries no branch of its name,
# and a branch with a live pull request is on origin by definition. So the damage
# from a wrongly-empty answer is bounded to refs whose branch origin has already
# deleted, which are merged or abandoned. It is a bound, not a proof, and it is
# the reason that second half is not optional.
#
# EVERY failure path must refuse rather than permit. The gate's permissive inputs
# are `localOnlyCommits: 0`, `dirtyFiles: 0`, `ignoredFiles: 0` and
# `existsOnOrigin: false`, so anything this script cannot measure is reported as
# -1 (unmeasurable) or true, never as the convenient value. The first version got
# this backwards in two places: `|| echo 0` on a failed rev-list, and a failed
# `gh` lookup that reached the gate as prState "NONE" — the one substitution the
# gate's own header forbids, because "nobody proposed it" and "I could not ask"
# are different facts and only one is safe.

set -uo pipefail

MODE=""
ORIGIN=false
for arg in "$@"; do
  case "$arg" in
    --origin)
      ORIGIN=true
      ;;
    --fix | --json)
      want=${arg#--}
      # Last-flag-wins would silently turn an intended write into a read.
      if [[ -n "$MODE" && "$MODE" != "$want" ]]; then
        echo "conflicting modes: --$MODE and --$want" >&2
        exit 2
      fi
      MODE=$want
      ;;
    -h | --help)
      # Anchored on content, not line numbers: a hardcoded range silently starts
      # printing `set -uo pipefail` (or half a paragraph) the next time the
      # header grows, which is exactly what it did.
      sed -n '2,/^# Known limit/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "unknown argument: $arg" >&2
      exit 2
      ;;
  esac
done
MODE=${MODE:-report}

if [[ "$ORIGIN" == true ]]; then
  # A separate pass, not an extra step of the local one: it judges origin refs,
  # not worktrees, and its --fix deletes from origin, so it runs only by name.
  command -v node >/dev/null 2>&1 || {
    echo "required tool not found: node" >&2
    exit 2
  }
  ORIGIN_ARGS=()
  [[ "$MODE" != report ]] && ORIGIN_ARGS+=("--$MODE")
  exec node "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/origin-branch-janitor.ts" "${ORIGIN_ARGS[@]+"${ORIGIN_ARGS[@]}"}"
fi

for tool in git jq gh; do
  command -v "$tool" >/dev/null 2>&1 || {
    echo "required tool not found: $tool" >&2
    exit 2
  }
done

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
DECIDE="$SCRIPT_DIR/should-reap-worktree.sh"
if [[ ! -x "$DECIDE" ]]; then
  echo "missing or non-executable: $DECIDE" >&2
  exit 2
fi

# The worktree this process is standing in. Never reaped, whatever else is true:
# removing the directory out from under a running shell is how a cleanup run
# takes its own operator down with it. An empty value here would silently drop
# that protection, so it is a hard error.
CURRENT_WT=$(git rev-parse --show-toplevel 2>/dev/null)
if [[ -z "$CURRENT_WT" ]]; then
  echo "not inside a git repository" >&2
  exit 2
fi

WARNINGS=()
note() {
  WARNINGS+=("$1")
  echo "warning: $1" >&2
}

# Counting local-only commits against a stale remote-tracking state is one way
# this gate silently gets more permissive, so refresh before counting.
[[ "$MODE" != json ]] && echo "Fetching origin (so local-only counts are honest)..."
if ! git fetch --prune --quiet origin 2>/dev/null; then
  note "git fetch failed; local-only counts may be stale"
  [[ "$MODE" == fix ]] && {
    echo "refusing to write on stale data" >&2
    exit 2
  }
fi

DEFAULT_BRANCH=$(git symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null | sed 's|^origin/||')
if [[ -z "$DEFAULT_BRANCH" ]]; then
  DEFAULT_BRANCH=main
  note "could not read origin/HEAD; assuming the default branch is '$DEFAULT_BRANCH'"
fi

# CI Steward's observations branch (plans/ci-steward-plan.md §4.4) is the only
# copy of the pipeline's history. It is never a PR head and origin forbids its
# deletion, but a local ref of it is kept too, so no sweep ever touches it.
DATA_BRANCH=ci-steward-data

# The primary worktree — the original clone — is never a candidate.
PRIMARY_WT=$(git worktree list --porcelain | awk '/^worktree /{print substr($0, 10); exit}')

# Worktrees can live on an external disk under /Volumes/<name>/. When that disk
# is unplugged or asleep, git sees every one of them as a worktree whose
# directory is gone, and `git worktree prune` deletes their records: the work
# survives on the disk, but this repo no longer knows it is there. So:
#
#   - a registered worktree under /Volumes/ whose directory is not there right
#     now is never judged, and neither is its branch (the branch pass below
#     would otherwise see a branch with no worktree and could reap it);
#   - while any such worktree exists, --fix skips `git worktree prune` entirely
#     and logs one ALERT line per missing disk.
#
# Worktrees on disks that are present are still judged and reaped as usual.
# Prune cannot be limited to some paths, so a worktree that vanished from the
# internal disk keeps its record until a run with every disk present.
#
# A /Volumes entry that is a symlink (macOS's "Macintosh HD" points at /) is the
# internal disk, so its paths are treated like any other internal path.
HELD_WORKTREES=$'\n'
HELD_BRANCHES=""
HELD_VOLUMES=$'\n'
while IFS=$'\t' read -r wt wt_branch; do
  [[ "$wt" == /Volumes/*/* ]] || continue
  [[ -d "$wt" ]] && continue
  rest=${wt#/Volumes/}
  vol="/Volumes/${rest%%/*}"
  [[ -L "$vol" ]] && continue
  HELD_WORKTREES+="$wt"$'\n'
  [[ -n "$wt_branch" ]] && HELD_BRANCHES+=" $wt_branch "
  [[ "$HELD_VOLUMES" == *$'\n'"$vol"$'\n'* ]] && continue
  HELD_VOLUMES+="$vol"$'\n'
  if [[ -d "$vol" ]]; then
    why="has a worktree folder that is gone ($wt)"
  else
    why="is not mounted"
  fi
  # "removed" is load-bearing: the daily LaunchAgent wrapper copies only lines
  # matching removed|ERROR|error into ~/Library/Logs/dorkos-worktree-janitor.log.
  note "ALERT: $vol $why: git worktree prune skipped, and no worktree on it is judged or removed"
done < <(git worktree list --porcelain | awk '
  /^worktree /{p = substr($0, 10); b = ""}
  /^branch refs\/heads\//{b = substr($0, 19)}
  /^$/{if (p != "") print p "\t" b; p = ""}
  END{if (p != "") print p "\t" b}')
PRUNE_HELD=false
[[ "$HELD_WORKTREES" != $'\n' ]] && PRUNE_HELD=true

# Branch names that exist on origin right now. A failed lookup means every branch
# is reported as still on origin, which is the KEEP direction.
ORIGIN_OK=true
ORIGIN_HEADS=$(git ls-remote --heads origin 2>/dev/null |
  sed 's|^[^	]*	refs/heads/||' | tr '\n' ' ' | sed 's/^/ /; s/$/ /')
if [[ -z "${ORIGIN_HEADS// /}" ]]; then
  ORIGIN_OK=false
  note "could not list origin branches; treating every branch as still on origin"
fi

# "No pull request has ever carried this branch" and "I could not ask GitHub" are
# different facts, and the gate refuses the second. PR_MAP holds an answer only
# for a branch GitHub answered for in full; every branch missing from it reports
# UNKNOWN. So a failed call, a malformed reply and a truncated page all land on
# the KEEP side without a flag to forget.
#
# GitHub is asked only about the branches this run will judge, by head name, in
# batches. The first version listed every PR in the repo with a 5000 cap and
# treated hitting the cap as "could not ask". Once the repo passed 5000 PRs every
# branch reported pr-state-unknown and each daily run removed nothing, while
# about 76 merged worktrees held 287 GB (2026-12-04).
#
# The default and data branches are protected whatever their PRs say, and a
# branch on a missing disk is never judged, so neither is asked about.
PR_BATCH=${DORKOS_JANITOR_PR_BATCH:-40}
PR_PAGE=100
PR_MAP='{}'
PR_BRANCHES=()
while IFS= read -r b; do
  [[ -z "$b" || "$b" == "$DEFAULT_BRANCH" || "$b" == "$DATA_BRANCH" ]] && continue
  [[ "$HELD_BRANCHES" == *" $b "* ]] && continue
  PR_BRANCHES+=("$b")
done < <(git for-each-ref --format='%(refname:short)' refs/heads)

# One GraphQL call for a batch of head names. Names travel as variables (-f is a
# raw string: no type guessing, no @file reads), never inside the query text.
# Prints a JSON object {map, partial}: map has one entry per branch whose PRs all
# fit on one page, partial lists those that did not. Fails, printing nothing,
# when the reply is not a complete answer for every alias asked.
lookup_pr_batch() {
  local query='query($owner: String!, $name: String!' body='' i=0 b raw
  local fields=()
  for b in "$@"; do
    query+=", \$h$i: String!"
    body+=" b$i: pullRequests(headRefName: \$h$i, states: [OPEN, CLOSED, MERGED], first: $PR_PAGE) { totalCount nodes { state headRefOid } }"
    fields+=(-f "h$i=$b")
    i=$((i + 1))
  done
  query+=") { repository(owner: \$owner, name: \$name) {$body } }"
  raw=$(gh api graphql -F owner='{owner}' -F name='{repo}' -f query="$query" "${fields[@]}" 2>/dev/null) || return 1
  # Rank OPEN highest, then CLOSED, then MERGED: the CONSERVATIVE order, not the
  # chronological one. A branch carrying both an old merged PR and a live open one
  # must reach `KEEP pr-open`, not be judged under rule 1 against the old merge.
  # `<=` rather than `<` so that among equals the LAST record wins deterministically
  # instead of depending on GitHub's ordering. No PRs at all is NONE, which is
  # only ever written for a branch GitHub answered for.
  jq -ce --argjson n "$i" '
    if has("errors") or (.data.repository | type) != "object" then error("no answer") else . end
    | .data.repository as $r
    | reduce range(0; $n) as $k ({map: {}, partial: []};
        $r["b\($k)"] as $c
        | $ARGS.positional[$k] as $branch
        | if ($c | type) != "object" or ($c.nodes | type) != "array" or ($c.totalCount | type) != "number"
          then error("alias b\($k) missing")
          elif $c.totalCount != ($c.nodes | length) then .partial += [$branch]
          else .map[$branch] = (reduce $c.nodes[] as $p ({state: "NONE", sha: "", rank: 0};
            ($p.state) as $s
            | (if $s == "OPEN" then 3 elif $s == "CLOSED" then 2 else 1 end) as $rank
            | if .rank <= $rank then {state: $s, sha: ($p.headRefOid // ""), rank: $rank} else . end))
          end)' --args "$@" <<<"$raw" 2>/dev/null
}

pr_failed=0
for ((start = 0; start < ${#PR_BRANCHES[@]}; start += PR_BATCH)); do
  batch=("${PR_BRANCHES[@]:start:PR_BATCH}")
  if ! reply=$(lookup_pr_batch "${batch[@]}") || [[ -z "$reply" ]]; then
    pr_failed=$((pr_failed + ${#batch[@]}))
    continue
  fi
  PR_MAP=$(jq -c --argjson r "$reply" '. + $r.map' <<<"$PR_MAP")
  while IFS= read -r b; do
    [[ -n "$b" ]] && note "'$b' has more than $PR_PAGE pull requests; it will report pr-state-unknown"
  done < <(jq -r '.partial[]' <<<"$reply")
done
[[ "$pr_failed" -gt 0 ]] &&
  note "could not read pull requests for $pr_failed of ${#PR_BRANCHES[@]} branches from GitHub; they will report pr-state-unknown"

# Ignored paths that this repo can rebuild from source or from the worktree-setup
# hook. Anything ignored and NOT matching this is treated as work: the dev data
# directory apps/server/.temp/.dork/ (SQLite, agent.json) and a session handoff
# under .temp/ both live here, and `git status --porcelain` cannot see either
# while `git worktree remove --force` deletes both.
REGENERABLE='^(node_modules|\.turbo|dist|build|coverage|\.next|\.source|\.env|\.mcp\.json|\.DS_Store)|/(node_modules|\.turbo|dist|build|coverage|\.next|\.source)/|\.tsbuildinfo|next-env\.d\.ts'

# How many ignored entries of worktree $1 are work. $2 is its
# `git status --porcelain --ignored` output.
#
# A `.build/` folder (Swift build output) is rebuildable only when git ignores the
# folder itself and tracks nothing in it. git lists it as one entry when it tracks
# nothing there, and file by file when it does. It also lists it as one entry when
# only the files inside are ignored, so ask about the folder too.
#
# -1 means "could not count", which the gate refuses. Never 0 for a failure: 0 is
# the value that lets the worktree go. grep exits 1 when nothing is left, which is
# an answer; anything above that is not. No here-string: it needs a temp file, and
# a full disk is exactly when this script runs.
count_ignored_work() {
  local wt=$1 entries entry n=0
  entries=$(
    printf '%s\n' "$2" | awk '/^!! /{print substr($0,4)}' | grep -vE "$REGENERABLE"
    [[ "${PIPESTATUS[*]}" == "0 0 "[01] ]]
  ) || {
    echo -1
    return
  }
  local IFS=$'\n'
  set -f
  for entry in $entries; do
    if [[ "$entry" == .build/ || "$entry" == */.build/ ]] &&
      git -C "$wt" check-ignore -q -- "$entry" 2>/dev/null; then
      continue
    fi
    n=$((n + 1))
  done
  echo "$n"
}

# How long a worktree must sit untouched before it is even a candidate. This repo
# is routinely multi-agent and a freshly-created worktree is the most
# reapable-LOOKING thing there is — no commits, no pull request, no branch on
# origin — so without this the janitor races peers that are still setting up.
IDLE_HOURS=${DORKOS_JANITOR_IDLE_HOURS:-24}

# Newest mtime of the worktree root and its git admin dir, in epoch seconds.
# BSD and GNU stat disagree on flags, so try both; an unreadable timestamp means
# "assume active", which is the KEEP direction. GNU goes first: GNU's `stat -f`
# is not an error but "filesystem status", so trying BSD's form first printed a
# paragraph of text where a number belonged and crashed the idle check on Linux.
# Anything that is not a plain number is treated as unreadable.
mtime_of() {
  local t
  t=$(stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null)
  [[ "$t" =~ ^[0-9]+$ ]] && echo "$t" || echo ""
}
is_recently_active() {
  local wt=$1 gitdir newest now t
  gitdir=$(git -C "$wt" rev-parse --git-dir 2>/dev/null)
  newest=""
  # Deliberately NOT the git-dir directory itself. Git bumps that directory's
  # mtime during routine maintenance — this script's own `git fetch --prune`
  # does it — so using it made every worktree permanently "active" and the
  # janitor a guaranteed no-op. Measured: three worktrees idle 137-186h by root
  # mtime all reported 0h by git-dir mtime, with nothing inside them newer than
  # a week.
  #
  # These four move only when somebody works: a top-level file appears, the
  # index is written, HEAD moves, or a ref moves.
  for p in "$wt" "$gitdir/index" "$gitdir/HEAD" "$gitdir/logs/HEAD"; do
    [[ -e "$p" ]] || continue
    t=$(mtime_of "$p")
    [[ -z "$t" ]] && continue
    [[ -z "$newest" || "$t" -gt "$newest" ]] && newest=$t
  done
  if [[ -z "$newest" ]]; then
    echo true
    return
  fi
  now=$(date +%s)
  if [[ $((now - newest)) -lt $((IDLE_HOURS * 3600)) ]]; then echo true; else echo false; fi
}

PLAN='[]'
# Branches of worktrees on a missing disk count as seen, so they are never judged.
SEEN_BRANCHES="$HELD_BRANCHES"

add_entry() {
  local branch=$1 sha=$2 localonly=$3 dirty=$4 ignored=$5 current=$6 protected=$7 detached=$8 wt=$9 active=${10} locked=${11}
  local pr_state pr_sha on_origin payload verdict
  if [[ -n "$branch" ]]; then
    # Absent from the map means GitHub did not answer for it in full: UNKNOWN.
    pr_state=$(jq -r --arg b "$branch" '(.[$b].state // "UNKNOWN")' <<<"$PR_MAP")
    pr_sha=$(jq -r --arg b "$branch" '(.[$b].sha // "")' <<<"$PR_MAP")
  else
    # A detached checkout has no branch a pull request could name.
    pr_state="NONE"
    pr_sha=""
  fi
  if [[ -n "$branch" && "$ORIGIN_OK" == true ]]; then
    on_origin=false
    [[ "$ORIGIN_HEADS" == *" $branch "* ]] && on_origin=true
  elif [[ -n "$branch" ]]; then
    on_origin=true
  else
    on_origin=false
  fi
  payload=$(jq -nc \
    --arg branch "$branch" --arg branchSha "$sha" \
    --arg prState "$pr_state" --arg prHeadSha "$pr_sha" \
    --argjson localOnlyCommits "$localonly" --argjson dirtyFiles "$dirty" \
    --argjson ignoredFiles "$ignored" \
    --argjson isCurrent "$current" --argjson isProtected "$protected" \
    --argjson recentlyActive "$active" --argjson isLocked "$locked" \
    --argjson isDetached "$detached" --argjson existsOnOrigin "$on_origin" \
    --arg worktree "$wt" \
    '$ARGS.named')
  verdict=$("$DECIDE" - <<<"$payload" 2>/dev/null)
  if [[ -z "$verdict" ]]; then
    verdict="KEEP unreadable-payload"
    note "decision script returned nothing for '${branch:-$wt}'"
  fi
  PLAN=$(jq -c --argjson e "$payload" --arg v "$verdict" '. + [$e + {verdict: $v}]' <<<"$PLAN")
}

# -1 means "could not measure", which the gate refuses. Never 0 — that is the
# value that unlocks rule 2.
count_local_only() {
  git rev-list --count "$1" --not --remotes=origin 2>/dev/null || echo -1
}

WORKTREE_LIST=$(git worktree list --porcelain)

# Every worktree path, one per line, in lower case: the Mac's disk ignores case and
# git records a path as it was typed.
lower() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }
WORKTREE_PATHS=$'\n'$(lower "$(printf '%s\n' "$WORKTREE_LIST" | awk '/^worktree /{print substr($0, 10)}')")$'\n'

# The branch of a locked worktree counts as seen. When its folder is gone the loop
# below skips it, and the branch pass would plan a delete that git refuses.
SEEN_BRANCHES+=$(awk '
  /^worktree /{b = ""}
  /^branch refs\/heads\//{b = substr($0, 19)}
  /^locked( |$)/{if (b != "") printf " %s ", b}' <<<"$WORKTREE_LIST")

while IFS= read -r line; do
  [[ -z "$line" ]] && continue
  locked=${line%%$'\t'*}
  wt=${line#*$'\t'}
  [[ "$HELD_WORKTREES" == *$'\n'"$wt"$'\n'* ]] && continue
  branch=$(git -C "$wt" symbolic-ref --quiet --short HEAD 2>/dev/null || echo "")
  detached=false
  [[ -z "$branch" ]] && detached=true
  head=$(git -C "$wt" rev-parse HEAD 2>/dev/null || echo "")
  if [[ -z "$head" ]]; then
    [[ "$locked" == true ]] && note "locked worktree $wt could not be read; it and its branch are left alone"
    continue
  fi

  if dirty_out=$(git -C "$wt" status --porcelain 2>/dev/null); then
    dirty=$(printf '%s' "$dirty_out" | grep -c . || true)
  else
    dirty=-1
    note "could not read status of $wt"
  fi
  if ignored_out=$(git -C "$wt" status --porcelain --ignored 2>/dev/null); then
    ignored=$(count_ignored_work "$wt" "$ignored_out")
    # Another worktree inside this one, in an ignored folder, goes with it, and
    # git does not object. That is somebody's work, whatever the folder is called.
    # A list that does not even hold this worktree could not be read.
    wt_lower=$(lower "$wt")
    if [[ "$WORKTREE_PATHS" != *$'\n'"$wt_lower"$'\n'* ]]; then
      ignored=-1
    elif [[ "$ignored" -ge 0 && "$WORKTREE_PATHS" == *$'\n'"$wt_lower/"* ]]; then
      ignored=$((ignored + 1))
    fi
  else
    ignored=-1
  fi

  localonly=$(count_local_only "$head")
  current=false
  [[ "$wt" == "$CURRENT_WT" ]] && current=true
  protected=false
  [[ "$branch" == "$DEFAULT_BRANCH" || "$branch" == "$DATA_BRANCH" ]] && protected=true
  [[ "$wt" == "$PRIMARY_WT" ]] && protected=true
  add_entry "$branch" "$head" "$localonly" "$dirty" "$ignored" "$current" "$protected" "$detached" "$wt" "$(is_recently_active "$wt")" "$locked"
  [[ -n "$branch" ]] && SEEN_BRANCHES="$SEEN_BRANCHES $branch "
done < <(awk '
  /^worktree /{p = substr($0, 10); l = "false"}
  /^locked( |$)/{l = "true"}
  /^$/{if (p != "") print l "\t" p; p = ""}
  END{if (p != "") print l "\t" p}' <<<"$WORKTREE_LIST")

while IFS= read -r branch; do
  [[ -z "$branch" ]] && continue
  [[ "$SEEN_BRANCHES" == *" $branch "* ]] && continue
  head=$(git rev-parse "$branch" 2>/dev/null || echo "")
  [[ -z "$head" ]] && continue
  protected=false
  [[ "$branch" == "$DEFAULT_BRANCH" || "$branch" == "$DATA_BRANCH" ]] && protected=true
  # A branch with no worktree has no working tree to be dirty, and no lock.
  add_entry "$branch" "$head" "$(count_local_only "$branch")" 0 0 false "$protected" false "" false false
done < <(git for-each-ref --format='%(refname:short)' refs/heads)

if [[ "$MODE" == json ]]; then
  # Warnings ride inside the document: a consumer capturing stdout would never
  # see them on stderr, and they are exactly the staleness signal it needs.
  jq -n --argjson plan "$PLAN" --argjson warnings "$(printf '%s\n' "${WARNINGS[@]+"${WARNINGS[@]}"}" | jq -R . | jq -s 'map(select(. != ""))')" \
    '{warnings: $warnings, entries: $plan}'
  exit 0
fi

reap_count=$(jq -r '[.[] | select(.verdict == "REAP")] | length' <<<"$PLAN")
keep_count=$(jq -r '[.[] | select(.verdict != "REAP")] | length' <<<"$PLAN")

echo
if [[ "$MODE" == fix ]]; then
  echo "worktree-janitor: removing $reap_count of $((reap_count + keep_count))"
else
  echo "worktree-janitor: $reap_count reapable, $keep_count kept (dry run — pass --fix to act)"
fi
echo

# Two aligned columns, and the verdict word is actually printed — the first
# version built "KEEP " into the string and then sliced it back off, so the word
# the docs told operators to look for never appeared in the output.
jq -r '.[] | select(.verdict != "REAP")
  | [(.verdict | sub("^KEEP ";"")), (if .branch == "" then "(detached) " + .worktree else .branch end)]
  | @tsv' <<<"$PLAN" |
  sort | awk -F'\t' '{printf "  KEEP  %-52s %s\n", $2, $1}'

[[ "$keep_count" -gt 0 ]] && echo

REAP_LOG="${DORK_HOME:-$HOME/.dork}/worktree-janitor.log"
removed=0
failed=0
while IFS=$'\x1f' read -r branch wt sha; do
  [[ -z "$branch$wt" ]] && continue
  label=${branch:-"(detached) $wt"}
  if [[ "$MODE" != fix ]]; then
    printf "  REAP  %-52s %s\n" "$label" "${wt:-branch only}"
    continue
  fi
  ok=true
  # No --force. The gate already refuses a dirty or ignored-content worktree, so
  # git's own refusal is a free second opinion on anything that changed between
  # the plan and this line — and --force is precisely what would suppress it.
  if [[ -n "$wt" ]]; then
    git worktree remove "$wt" >/dev/null 2>&1 || ok=false
  fi
  if [[ "$ok" == true && -n "$branch" ]]; then
    git branch -D "$branch" >/dev/null 2>&1 || ok=false
  fi
  if [[ "$ok" == true ]]; then
    removed=$((removed + 1))
    # `git branch -D` also deletes the ref's reflog, so this line is the only
    # remaining handle on what was deleted. Recovery is `git branch <name> <sha>`
    # while the object survives gc.
    mkdir -p "$(dirname "$REAP_LOG")" 2>/dev/null
    printf '%s\treaped\t%s\t%s\t%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$sha" "${branch:-(detached)}" "$wt" >>"$REAP_LOG" 2>/dev/null
    printf "  removed  %-50s %s\n" "$label" "$sha"
  else
    failed=$((failed + 1))
    printf "  FAILED   %s\n" "$label"
  fi
done < <(jq -r '.[] | select(.verdict == "REAP") | [.branch, .worktree, .branchSha] | join("\u001f")' <<<"$PLAN")

if [[ "$MODE" == fix ]]; then
  if [[ "$PRUNE_HELD" == true ]]; then
    echo "worktree-janitor: git worktree prune skipped (a worktree's disk is missing; see ALERT above)"
  else
    git worktree prune
  fi
  echo
  echo "worktree-janitor: removed $removed, failed $failed"
  [[ "$removed" -gt 0 ]] && echo "  recovery log: $REAP_LOG"
  [[ "$failed" -gt 0 ]] && exit 1
fi

exit 0
