#!/usr/bin/env bash
# Fixture suite for scripts/ci/community-pg-green.sh: is a Spaces image published only from code
# where test.yml's community-pg passed on main? Covers the tagged commit's own run (unchanged) and
# the daily release commit T, whose parent P's run counts only when T has one parent, changes only
# release files, and P is on main's first-parent history (v0.154.0, run 49690395707), and a
# release branch whose cherry-picks lie between T and P, or above T (the tag on a pick, v0.159.0),
# each passing its first run on main. A stubbed gh (GH=...) answers each GitHub read from a file
# named after its path, and fails a read that has none. Needs bash and jq.
#
#   bash scripts/test-community-pg-green.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SCRIPT=$repo_root/scripts/ci/community-pg-green.sh
tmp=$(mktemp -d -t community-pg-green.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
pass=0
fail=0
R=dork-labs/dorkos
T=1111111111111111111111111111111111111111 # the tag's commit
P=2222222222222222222222222222222222222222 # its parent, on main
H=3333333333333333333333333333333333333333 # main's head
M=4444444444444444444444444444444444444444 # a main commit between P and H
S=5555555555555555555555555555555555555555 # a second parent
H2=6666666666666666666666666666666666666666 # a main head that merged P in as a second parent
O=7777777777777777777777777777777777777777 # a main commit older than P

check() {
  if [ "$2" = "$3" ]; then pass=$((pass + 1)); else
    fail=$((fail + 1))
    printf 'FAIL  %s\n        expected: %s\n        actual:   %s\n' "$1" "$2" "$3" >&2
  fi
}
contains() {
  if [[ "$3" == *"$2"* ]]; then pass=$((pass + 1)); else
    fail=$((fail + 1))
    printf 'FAIL  %s\n        missing: %s\n        in:      %s\n' "$1" "$2" "$3" >&2
  fi
}

# --- the gh stub: `api [--paginate] [-H h] <path> [--jq f]` answers from $FX/<path, / as %> ---
cat >"$tmp/gh" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$GH_LOG"
[ "$1" = api ] || exit 1
shift
path='' filter=''
while [ $# -gt 0 ]; do
  case "$1" in
    --paginate) shift ;;
    -H) shift 2 ;;
    --jq) filter=$2; shift 2 ;;
    repos/*) path=$1; shift ;;
    *) echo "stub: unexpected argument $1" >&2; exit 1 ;;
  esac
done
f="$FX/${path//\//%}"
[ -f "$f" ] || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }
if [ -n "$filter" ]; then jq -r "$filter" "$f"; else cat "$f"; fi
STUB
chmod +x "$tmp/gh"
export GH=$tmp/gh GH_LOG=$tmp/gh.log REPO=$R

FX=$tmp/fx
export FX
put() { printf '%s\n' "$2" >"$FX/${1//\//%}"; }
# runs <sha> <run id> <event> <branch> <community-pg conclusion>: one test.yml run at <sha>.
runs() {
  put "repos/$R/actions/workflows/test.yml/runs?head_sha=$1&per_page=100" \
    "{\"workflow_runs\":[{\"id\":$2,\"event\":\"$3\",\"status\":\"completed\",\"conclusion\":\"$5\",\"head_branch\":\"$4\",\"head_sha\":\"$1\",\"display_title\":\"x\"}]}"
  put "repos/$R/actions/runs/$2/jobs?per_page=100" \
    "{\"jobs\":[{\"name\":\"community-pg\",\"status\":\"completed\",\"conclusion\":\"$5\"}]}"
}
no_runs() { put "repos/$R/actions/workflows/test.yml/runs?head_sha=$1&per_page=100" '{"workflow_runs":[]}'; }
# commit <sha> <parents JSON> <files JSON> [message]: a release commit unless the message says otherwise.
commit() {
  put "repos/$R/commits/$1" "$(jq -cn --arg s "$1" --argjson p "$2" --argjson f "$3" --arg m "${4:-chore(release): v0.154.0}" \
    '{sha: $s, parents: $p, files: $f, commit: {message: $m}}')"
}
content() { put "repos/$R/contents/$1?ref=$2" "$3"; }
RELEASE_FILES='[
  {"status":"modified","filename":"CHANGELOG.md"},
  {"status":"modified","filename":"VERSION"},
  {"status":"modified","filename":"apps/desktop/package.json"},
  {"status":"renamed","filename":"changelog/archive/CHANGELOG-v0.1.0-to-v0.147.0.md","previous_filename":"changelog/archive/CHANGELOG-v0.1.0-to-v0.146.0.md"},
  {"status":"removed","filename":"changelog/unreleased/261214-150000-sampled-ai-traces.md"},
  {"status":"modified","filename":"docs/api/openapi.json"},
  {"status":"modified","filename":"docs/changelog-archive.mdx"},
  {"status":"modified","filename":"docs/changelog.mdx"},
  {"status":"modified","filename":"package.json"},
  {"status":"modified","filename":"packages/cli/package.json"},
  {"status":"modified","filename":"packages/cloud-api/package.json"},
  {"status":"modified","filename":"packages/connector-providers/package.json"}]'
# The world of v0.154.0: T, a release commit off P; P on main with a green push run; main at H.
fx() {
  rm -rf "$FX" && mkdir -p "$FX" && : >"$GH_LOG"
  no_runs "$T"
  runs "$P" 101 push main success
  commit "$T" "[{\"sha\":\"$P\"}]" "$RELEASE_FILES"
  for f in package.json packages/cli/package.json packages/cloud-api/package.json \
    packages/connector-providers/package.json apps/desktop/package.json; do
    content "$f" "$P" '{"name":"x","version":"0.153.3","dependencies":{"a":"1"}}'
    content "$f" "$T" '{"name":"x","version":"0.154.0","dependencies":{"a":"1"}}'
  done
  content docs/api/openapi.json "$P" '{"openapi":"3.1.0","info":{"title":"t","version":"0.153.3"},"paths":{}}'
  content docs/api/openapi.json "$T" '{"openapi":"3.1.0","info":{"title":"t","version":"0.154.0"},"paths":{}}'
  put "repos/$R/commits/main" "{\"sha\":\"$H\"}"
  put "repos/$R/compare/$P...$H?per_page=1" '{"status":"ahead"}'
  put "repos/$R/compare/$P...$H?per_page=100" \
    "{\"status\":\"ahead\",\"ahead_by\":2,\"behind_by\":0,\"commits\":[{\"sha\":\"$M\",\"parents\":[{\"sha\":\"$P\"}]},{\"sha\":\"$H\",\"parents\":[{\"sha\":\"$M\"}]}]}"
}
run() {
  out=$(SHA=${TIP:-$T} bash "$SCRIPT" 2>&1)
  code=$?
}

# --- T has its own run: unchanged ---
fx
runs "$T" 7 push main success
run
check 'own run: T tested on main passes' '0' "$code"
check 'own run: the verdict is T own run' 'PASS 7' "$out"
check 'own run: nothing about P is read' '' "$(grep -E "commits/|compare/|contents/" "$GH_LOG")"
fx
runs "$T" 8 schedule main failure
run
check 'own run: T own failing run refuses, P is never asked' '1' "$code"
contains 'own run: names the failure' "FAIL community-pg did not pass on $T (failure)" "$out"
check 'own run: a failing T run never falls back to P' '' "$(grep -E "commits/|compare/" "$GH_LOG")"

# --- the release commit T, P on main's first-parent history with a green run ---
fx
run
check 'release commit: passes on P run' '0' "$code"
contains 'release commit: says it is P run' "PASS 101 (on $P, the parent of release commit $T" "$out"
check 'release commit: every read is GET (no method, no fields)' '' "$(grep -E -- '(^| )(--method|-X|-f|-F|--field|--raw-field|--input)( |$)' "$GH_LOG")"
fx
put "repos/$R/commits/main" "{\"sha\":\"$P\"}"
put "repos/$R/compare/$P...$P?per_page=1" '{"status":"identical"}'
put "repos/$R/compare/$P...$P?per_page=100" '{"status":"identical","ahead_by":0,"behind_by":0,"commits":[]}'
run
check 'release commit: P is main head itself: passes' '0' "$code"
fx
no_runs "$P"
put "repos/$R/actions/workflows/test.yml/runs?head_sha=$P&per_page=100" \
  "{\"workflow_runs\":[{\"id\":9,\"event\":\"schedule\",\"status\":\"completed\",\"conclusion\":\"success\",\"head_branch\":\"main\",\"head_sha\":\"$P\",\"display_title\":\"x\"}]}"
put "repos/$R/actions/runs/9/jobs?per_page=100" '{"jobs":[{"name":"community-pg","status":"completed","conclusion":"success"}]}'
run
check 'release commit: P canary run counts as T own would' '0' "$code"

# --- 1. one parent ---
fx
commit "$T" "[{\"sha\":\"$P\"},{\"sha\":\"$S\"}]" "$RELEASE_FILES"
run
check 'two parents: refuses' '1' "$code"
contains 'two parents: names T and the condition' "$T has 2 parents, not the one a release commit has" "$out"
fx
commit "$T" '[]' "$RELEASE_FILES"
run
check 'no parent: refuses' '1' "$code"

# --- 2. only release files ---
fx
commit "$T" "[{\"sha\":\"$P\"}]" "$(jq -c '. + [{"status":"modified","filename":"apps/server/src/index.ts"}]' <<<"$RELEASE_FILES")"
run
check 'non-release file: refuses' '1' "$code"
contains 'non-release file: names the file' "$T changes apps/server/src/index.ts (modified), which is not a release file" "$out"
for row in 'modified:apps/server/src/services/session/new-since/agent-release-notes.ts' \
  'added:changelog/unreleased/x.md' 'added:VERSION' 'removed:CHANGELOG.md' \
  'added:scripts/ci/community-pg-green.sh' 'modified:blog/dorkos-0-154-0.mdx'; do
  fx
  commit "$T" "[{\"sha\":\"$P\"}]" "[{\"status\":\"${row%%:*}\",\"filename\":\"${row#*:}\"}]"
  run
  check "release files: $row refuses" '1' "$code"
done
fx
commit "$T" "[{\"sha\":\"$P\"}]" '[{"status":"renamed","filename":"changelog/archive/CHANGELOG-v0.1.0-to-v0.147.0.md","previous_filename":"apps/server/src/x.ts"}]'
run
check 'release files: a rename onto the archive from elsewhere refuses' '1' "$code"
fx
content packages/cli/package.json "$T" '{"name":"x","version":"0.154.0","dependencies":{"a":"2"}}'
run
check 'package.json: a dependency change refuses' '1' "$code"
contains 'package.json: names the file' "$T changes packages/cli/package.json beyond its version" "$out"
fx
content docs/api/openapi.json "$T" '{"openapi":"3.1.0","info":{"title":"u","version":"0.154.0"},"paths":{}}'
run
check 'openapi: another change refuses' '1' "$code"
fx
commit "$T" "[{\"sha\":\"$P\"}]" "$(jq -c '[range(300) | {status: "removed", filename: "changelog/unreleased/f\(.).md"}]' <<<null)"
run
check '300 files: refuses' '1' "$code"
contains '300 files: says why' 'GitHub lists 300 files' "$out"

# --- 3. P on main's first-parent history ---
fx
put "repos/$R/commits/main" "{\"sha\":\"$H2\"}"
put "repos/$R/compare/$P...$H2?per_page=1" '{"status":"ahead"}'
# Main went H2 -> M -> O (older than P); P came in only as H2's second parent.
put "repos/$R/compare/$P...$H2?per_page=100" \
  "{\"status\":\"ahead\",\"ahead_by\":2,\"behind_by\":0,\"commits\":[{\"sha\":\"$M\",\"parents\":[{\"sha\":\"$O\"}]},{\"sha\":\"$H2\",\"parents\":[{\"sha\":\"$M\"},{\"sha\":\"$P\"}]}]}"
run
check 'P a merged side commit, not first-parent: refuses' '1' "$code"
contains 'P not first-parent: names P' "its parent $P is not on main's first-parent history" "$out"
fx
put "repos/$R/compare/$P...$H?per_page=100" '{"status":"diverged","ahead_by":2,"behind_by":1,"commits":[]}'
run
check 'P not on main at all: refuses' '1' "$code"
contains 'P not on main: names P' "its parent $P is not on main" "$out"
fx
put "repos/$R/compare/$P...$H?per_page=100" \
  "{\"status\":\"ahead\",\"ahead_by\":5,\"behind_by\":0,\"commits\":[{\"sha\":\"$H\",\"parents\":[{\"sha\":\"$P\"}]}]}"
run
check 'main history read short: refuses' '1' "$code"
contains 'main history short: says it cannot read it' "cannot read main's history from P $P in full" "$out"

# --- 4. P's run, by T's rule ---
fx
runs "$P" 101 push main failure
run
check 'P run failed: refuses' '1' "$code"
contains 'P run failed: names P' "$T is a release commit on $P, but $P has no passing run: community-pg did not pass on $P (failure)" "$out"
fx
no_runs "$P"
run
check 'P has no run: refuses' '1' "$code"
contains 'P has no run: names P' "but $P has no passing run: no push or canary run of test.yml on main has tested $P" "$out"
for event in pull_request merge_group workflow_dispatch; do
  fx
  runs "$P" 101 "$event" main success
  run
  check "P run from $event: refuses" '1' "$code"
done
fx
runs "$P" 101 push release/v0.154.0 success
run
check 'P run on another branch: refuses' '1' "$code"

# --- 2b and 5. a release branch with cherry-picks: T -> C (a pick of X) -> P on main ---
C=8888888888888888888888888888888888888888 # a cherry-pick on the release branch
X=9999999999999999999999999999999999999999 # the main commit C was picked from
Q=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa # main's head at the first run that held X
F=cccccccccccccccccccccccccccccccccccccccc # a later main head (a fix X did not carry)
# pickc <sha> <parents JSON> <message>: a commit as GitHub's commits/<sha> returns it.
pickc() { put "repos/$R/commits/$1" "$(jq -cn --argjson p "$2" --arg m "$3" '{parents: $p, commit: {message: $m}}')"; }
# mainruns <id head conclusion title holds-X>...: test.yml's latest completed runs on main,
# newest first; holds-X is the status compare X...<head> reads.
mainruns() {
  local list='[]' id head concl title holds
  while [ $# -gt 0 ]; do
    id=$1 head=$2 concl=$3 title=$4 holds=$5 && shift 5
    list=$(jq -c --argjson id "$id" --arg h "$head" --arg c "$concl" --arg t "$title" \
      '. + [{id: $id, event: "push", status: "completed", conclusion: $c, head_branch: "main", head_sha: $h, display_title: $t}]' <<<"$list")
    put "repos/$R/actions/runs/$id/jobs?per_page=100" \
      "{\"jobs\":[{\"name\":\"community-pg\",\"status\":\"completed\",\"conclusion\":\"$concl\"}]}"
    for src in ${MR_SRCS:-$X}; do put "repos/$R/compare/$src...$head?per_page=1" "{\"status\":\"$holds\"}"; done
  done
  put "repos/$R/actions/workflows/test.yml/runs?branch=main&status=completed&per_page=100" "{\"workflow_runs\":$list}"
}
fx_picks() {
  fx
  commit "$T" "[{\"sha\":\"$C\"}]" "$RELEASE_FILES"
  for f in package.json packages/cli/package.json packages/cloud-api/package.json \
    packages/connector-providers/package.json apps/desktop/package.json; do
    content "$f" "$C" '{"name":"x","version":"0.153.3","dependencies":{"a":"1"}}'
  done
  content docs/api/openapi.json "$C" '{"openapi":"3.1.0","info":{"title":"t","version":"0.153.3"},"paths":{}}'
  put "repos/$R/compare/$C...$H?per_page=1" '{"status":"diverged"}'
  pickc "$C" "[{\"sha\":\"$P\"}]" "fix: a thing (#1)

(cherry picked from commit $X)"
  # The run at Q is the first to hold X; the run at O before it did not.
  mainruns 201 "$Q" success x ahead 200 "$O" success x behind
}
fx_picks
run
check 'picks: passes when the first run that held the pick passed' '0' "$code"
contains 'picks: P is the release point under the pick' "PASS 101 (on $P, the release point under 1 cherry-pick(s)" "$out"
contains 'picks: names the first run' "PASS cherry-pick of $X: test.yml run 201, the first on main that tested it" "$out"
check 'picks: every read is GET' '' "$(grep -E -- '(^| )(--method|-X|-f|-F|--field|--raw-field|--input)( |$)' "$GH_LOG")"
# Security's case: X broke community-pg, a later fix F passed, but the branch did not pick F.
fx_picks
mainruns 203 "$F" success x ahead 202 "$Q" failure x ahead 200 "$O" success x behind
run
check 'picks: a pick whose first run failed refuses, even when a later run passed' '1' "$code"
contains 'picks: names the first run' "community-pg did not pass in test.yml run 202, the first on main that tested it" "$out"
fx_picks
mainruns 203 "$F" success x ahead 202 "$M" cancelled x ahead 204 "$H" success 'bisect 1234567 for run 9' ahead \
  201 "$Q" success x ahead 200 "$O" success x behind
run
check 'picks: cancelled and bisect runs are not the first test' '0' "$code"
contains 'picks: skips to the real first run' 'test.yml run 201, the first' "$out"
fx_picks
mainruns 201 "$Q" success x behind
run
check 'picks: no run has tested the pick yet refuses' '1' "$code"
contains 'picks: says not yet tested' "no run of test.yml on main has tested yet" "$out"
fx_picks
mainruns 201 "$Q" success x ahead
run
check 'picks: first run out of sight refuses' '1' "$code"
contains 'picks: says it cannot see the first run' 'so the first run that tested it cannot be read' "$out"
fx_picks
runs "$P" 101 push main failure
run
check 'picks: P own run still decides first' '1' "$code"
for msg in 'fix: a thing (#1)' "fix (#1)
(cherry picked from commit $X)
(cherry picked from commit $Q)"; do
  fx_picks
  pickc "$C" "[{\"sha\":\"$P\"}]" "$msg"
  run
  check "picks: a branch commit with no or two pick lines refuses ($(head -n1 <<<"$msg"))" '1' "$code"
  contains 'picks: names the commit' "$C is neither on main nor a cherry-pick of one main commit with one parent" "$out"
done
fx_picks
pickc "$C" "[{\"sha\":\"$P\"},{\"sha\":\"$S\"}]" "x
(cherry picked from commit $X)"
run
check 'picks: a branch commit with two parents refuses' '1' "$code"
# 21 picks: T -> C -> b1 -> ... -> b20 -> ...
fx_picks
prev=$C
for i in $(seq 1 21); do
  next=$(printf 'b%039d' "$i")
  put "repos/$R/compare/$prev...$H?per_page=1" '{"status":"diverged"}'
  pickc "$prev" "[{\"sha\":\"$next\"}]" "x
(cherry picked from commit $X)"
  prev=$next
done
run
check 'picks: more than 20 commits off main refuses' '1' "$code"
contains 'picks: says how many' 'more than 20 commits between' "$out"
for path in "repos/$R/compare/$C...$H?per_page=1" "repos/$R/commits/$C" \
  "repos/$R/actions/workflows/test.yml/runs?branch=main&status=completed&per_page=100" \
  "repos/$R/actions/runs/201/jobs?per_page=100" "repos/$R/compare/$X...$Q?per_page=1"; do
  fx_picks
  rm -f "$FX/${path//\//%}"
  run
  check "picks: unreadable $path refuses" '1' "$code"
  contains "picks: unreadable $path says it cannot read" 'FAIL cannot read' "$out"
done

# --- 0. cherry-picks ABOVE the release commit (v0.159.0): TIP -> ... -> T, the release commit ---
A1=dddddddddddddddddddddddddddddddddddddddd # a pick above T, the tag's commit
A2=eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee # a second pick above A1
Y=abababababababababababababababababababab # the main commit A1 was picked from
Y2=cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd # the main commit A2 was picked from
export MR_SRCS="$X $Y $Y2"
# fx_above [world]: the world (fx or fx_picks) with A1, a pick of Y on T, as the tag's commit.
fx_above() {
  "${1:-fx}"
  no_runs "$A1"
  pickc "$A1" "[{\"sha\":\"$T\"}]" "fix(release-qa): a thing (#5994)

(cherry picked from commit $Y)"
  put "repos/$R/compare/$Y...$H?per_page=1" '{"status":"ahead"}'
  mainruns 201 "$Q" success x ahead 200 "$O" success x behind
  TIP=$A1
}
fx_above
run
check 'above: one pick above the release commit passes' '0' "$code"
contains 'above: steps down to the release commit' "$A1 is 1 cherry-pick(s) of main above the release commit $T" "$out"
contains 'above: P is the parent of the release commit' "PASS 101 (on $P, the release point under 1 cherry-pick(s) and release commit $T)" "$out"
contains 'above: the pick passed its first run on main' "PASS cherry-pick of $Y: test.yml run 201, the first on main that tested it" "$out"
check 'above: every read is GET' '' "$(grep -E -- '(^| )(--method|-X|-f|-F|--field|--raw-field|--input)( |$)' "$GH_LOG")"
check 'above: the release-file check reads T, not the pick' 'yes no' \
  "$(grep -qF "contents/package.json?ref=$T" "$GH_LOG" && echo yes || echo no) $(grep -qF "contents/package.json?ref=$A1" "$GH_LOG" && echo yes || echo no)"
fx_above
no_runs "$A2"
pickc "$A2" "[{\"sha\":\"$A1\"}]" "fix: another (#2)

(cherry picked from commit $Y2)"
put "repos/$R/compare/$Y2...$H?per_page=1" '{"status":"identical"}'
TIP=$A2
run
check 'above: two picks above pass' '0' "$code"
contains 'above: two picks, down to T' "$A2 is 2 cherry-pick(s) of main above the release commit $T" "$out"
contains 'above: the second source is checked too' "PASS cherry-pick of $Y2" "$out"
fx_above
commit "$A1" "[{\"sha\":\"$T\"}]" '[{"status":"modified","filename":"scripts/release-qa/rows/rows.py"}]' 'fix(release-qa): a thing (#5994)'
run
check 'above: a commit above T with no pick line refuses' '1' "$code"
contains 'above: no pick line is checked as the release commit' "$A1 changes scripts/release-qa/rows/rows.py (modified), which is not a release file" "$out"
fx_above
put "repos/$R/compare/$Y...$H?per_page=1" '{"status":"diverged"}'
run
check 'above: a pick whose source is not on main refuses' '1' "$code"
contains 'above: names the pick and the source' "$A1, above the release commit, is a cherry-pick of $Y, which is not on main" "$out"
fx_above
pickc "$A1" "[{\"sha\":\"$T\"}]" "fix (#1)
(cherry picked from commit $Y)
(cherry picked from commit $X)"
run
check 'above: a pick with two pick lines refuses' '1' "$code"
contains 'above: two lines: names the commit' "$A1, above the release commit, is not a cherry-pick of one main commit with one parent" "$out"
fx_above
pickc "$A1" "[{\"sha\":\"$T\"},{\"sha\":\"$S\"}]" "x
(cherry picked from commit $Y)"
run
check 'above: a pick with two parents refuses' '1' "$code"
contains 'above: two parents: names the commit' "$A1, above the release commit, is not a cherry-pick of one main commit with one parent" "$out"
fx_above
mainruns 202 "$Q" failure x ahead 200 "$O" success x behind
run
check 'above: a pick whose first run on main failed refuses' '1' "$code"
contains 'above: names that run' "carries a cherry-pick of $Y, but community-pg did not pass in test.yml run 202" "$out"
fx_above fx_picks
run
check 'above and below: picks on both sides of the release commit pass' '0' "$code"
contains 'above and below: steps down to T' "$A1 is 1 cherry-pick(s) of main above the release commit $T" "$out"
contains 'above and below: then to P' "$T is on 1 cherry-pick(s) of main; P is $P" "$out"
contains 'above and below: both picks counted' "release point under 2 cherry-pick(s) and release commit $T" "$out"
contains 'above and below: the pick below passed' "PASS cherry-pick of $X" "$out"
contains 'above and below: the pick above passed' "PASS cherry-pick of $Y" "$out"
# 21 picks above: TIP -> ... -> A1 -> T.
fx_above
prev=$A1
for i in $(seq 1 20); do
  next=$(printf 'a%039d' "$i")
  pickc "$next" "[{\"sha\":\"$prev\"}]" "x
(cherry picked from commit $Y)"
  prev=$next
done
no_runs "$prev"
TIP=$prev
run
check 'above: more than 20 picks above refuses' '1' "$code"
contains 'above: says how many' 'more than 20 cherry-picks above the release commit' "$out"
for path in "repos/$R/commits/$A1" "repos/$R/compare/$Y...$H?per_page=1" "repos/$R/commits/main"; do
  fx_above
  rm -f "$FX/${path//\//%}"
  run
  check "above: unreadable $path refuses" '1' "$code"
  contains "above: unreadable $path says it cannot read" 'FAIL cannot read' "$out"
done
unset TIP

# --- a read that fails refuses ---
for path in "repos/$R/actions/workflows/test.yml/runs?head_sha=$T&per_page=100" "repos/$R/commits/$T" \
  "repos/$R/contents/package.json?ref=$T" "repos/$R/contents/docs/api/openapi.json?ref=$P" \
  "repos/$R/commits/main" "repos/$R/compare/$P...$H?per_page=100" \
  "repos/$R/actions/workflows/test.yml/runs?head_sha=$P&per_page=100" "repos/$R/actions/runs/101/jobs?per_page=100"; do
  fx
  rm -f "$FX/${path//\//%}"
  run
  check "unreadable $path: refuses" '1' "$code"
  contains "unreadable $path: says it cannot read" 'FAIL cannot read' "$out"
done
fx
put "repos/$R/contents/package.json?ref=$T" 'not json'
run
check 'unparseable package.json: refuses' '1' "$code"

# --- the release-file list agrees with the proofs it is taken from ---
gate=$(cat "$SCRIPT")
window=$(cat "$repo_root/scripts/release-window-check.sh")
rules=$(cat "$repo_root/packages/cli/scripts/release-branch/rules.ts")
for name in VERSION CHANGELOG.md docs/changelog.mdx docs/changelog-archive.mdx package.json \
  packages/cli/package.json packages/cloud-api/package.json packages/connector-providers/package.json \
  apps/desktop/package.json docs/api/openapi.json; do
  check "list: $name is a release file here and in release-window-check.sh" 'yes yes' \
    "$(grep -qF "modified:$name" <<<"$gate" && echo yes || echo no) $(grep -qF "modified:$name" <<<"$window" && echo yes || echo no)"
  check "list: $name is a release file in rules.ts" yes \
    "$(grep -qF "'$name'" <<<"$rules" && echo yes || echo no)"
done
for name in "ARCHIVE_RE='^changelog/archive/CHANGELOG-v0\\.1\\.0-to-v[0-9]+\\.[0-9]+\\.[0-9]+\\.md\$'" \
  "FRAGMENT_RE='^changelog/unreleased/[A-Za-z0-9][A-Za-z0-9._-]*\\.md\$'"; do
  check "list: $name here and in release-window-check.sh" 'yes yes' \
    "$(grep -qF -- "$name" <<<"$gate" && echo yes || echo no) $(grep -qF -- "$name" <<<"$window" && echo yes || echo no)"
done
check 'list: rules.ts names the archive roll and the fragments' 'yes yes' \
  "$(grep -qF 'changelog\/archive\/CHANGELOG-v0\.1\.0-to-v\d+\.\d+\.\d+\.md' <<<"$rules" && echo yes || echo no) $(grep -qF 'changelog\/unreleased\/' <<<"$rules" && echo yes || echo no)"
# The case arms: exactly the names above, so a new arm is a new row here.
check 'list: no other file name is accepted' \
  'apps/desktop/package.json CHANGELOG.md docs/api/openapi.json docs/changelog-archive.mdx docs/changelog.mdx package.json packages/cli/package.json packages/cloud-api/package.json packages/connector-providers/package.json VERSION' \
  "$(grep -oE 'modified:[A-Za-z0-9._/-]+' "$SCRIPT" | sed 's/^modified://' | LC_ALL=C sort -f | uniq | tr '\n' ' ' | sed 's/ $//')"

echo "community-pg-green fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
