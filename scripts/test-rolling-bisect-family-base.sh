#!/usr/bin/env bash
# Fixture suite for scripts/rolling-bisect.sh's base and failure families
# (DOR-5579): G is the newest push run before H in which H's failure families
# all passed, and a run that failed only in other families is a good point.
# `decide` is walked through whole bisections; `facts` runs against a stubbed
# `gh` (GH=...) that answers from fixture files and logs every call. The rest
# of the bisect is pinned in scripts/test-rolling-bisect.sh. Needs bash and jq.
#
#   bash scripts/test-rolling-bisect-family-base.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SCRIPT=$repo_root/scripts/rolling-bisect.sh
tmp=$(mktemp -d -t rolling-bisect-family.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
pass=0
fail=0
G=9999999999999999999999999999999999999999
c() { printf '%040d' "$1"; } # merge i of the range, oldest first
check() {
  if [ "$2" = "$3" ]; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    printf 'FAIL  %s\n        expected: %s\n        actual:   %s\n' "$1" "$2" "$3" >&2
  fi
}

# --- decide: H failed in community-pg and test-shard; community-pg was
# already red at G, so test-shard is the family bisected ---
# Facts for N merges, H the last; points are added with pt.
N=8
POINTS='[]'
FAM='["test-shard"]'
pt() { # sha kind status conclusion attempt failed-json [passed-json] [id]
  POINTS=$(jq --arg s "$1" --arg k "$2" --arg st "$3" --arg co "$4" --argjson a "$5" --argjson f "$6" \
    --argjson p "${7:-null}" --argjson id "${8:-500}" \
    '. + [{sha: $s, kind: $k, id: $id, status: $st, conclusion: (if $co == "null" then null else $co end),
      attempt: $a, families: $f}
      + (if $k == "bisect" then {of: 77} else {} end) + (if $p == null then {} else {passed: $p} end)]' <<<"$POINTS")
}
d() {
  local range='[]' i
  for ((i = 0; i < N; i++)); do
    range=$(jq --arg s "$(c $i)" --argjson pr $((100 + i)) '. + [{sha: $s, subject: "feat: merge \($pr) (#\($pr))", pr: $pr}]' <<<"$range")
  done
  jq -n --arg h "$(c $((N - 1)))" --arg g "$G" --argjson range "$range" --argjson pts "$POINTS" --argjson fam "$FAM" \
    --argjson orig '["community-pg","test-shard"]' \
    '{origin: 77, workflow: "test", workflowFile: "test.yml", url: "u", event: "push",
      branch: "main", sha: $h, conclusion: "failure", attempt: 1, good: $g, goodKind: "family", newerGreen: false,
      workflowChanged: false, originFamilies: $orig, bisectFamilies: $fam, range: $range,
      points: ([{sha: $h, kind: "push", id: 77, status: "completed", conclusion: "failure", attempt: 1}] + $pts)}' >"$tmp/f.json"
  out=$("$SCRIPT" decide "$tmp/f.json" 2>&1)
}
reset() { # [N]: H re-tested, failing in both families
  N=${1:-8}
  FAM='["test-shard"]'
  POINTS='[]'
  pt "$(c $((N - 1)))" bisect completed failure 1 '["community-pg","test-shard"]' '[]' 590
}

reset
pt "$(c 3)" bisect completed failure 1 '["community-pg"]' '["test-shard","test-binary"]' 601
d
check 'a run red only in another family, the bisected one passed: good at its first attempt' "dispatch $(c 5)" "$out"
reset
pt "$(c 3)" bisect completed failure 1 '["community-pg"]' null 601
d
check 'without the passed families, a failure elsewhere is re-run as before' 'rerun 601' "$out"
reset
pt "$(c 3)" bisect completed failure 2 '["community-pg"]' null 601
d
check '... and after its re-run is still a different failure' 'inconclusive different-failure' "$out"
reset
pt "$(c 3)" bisect completed failure 1 '["community-pg"]' '["test-binary"]' 601
d
check 'the bisected family skipped or cancelled there: not good, re-run' 'rerun 601' "$out"
reset
FAM='["test-shard","test-binary"]'
pt "$(c 3)" bisect completed failure 1 '["community-pg"]' '["test-shard"]' 601
d
check 'one of two bisected families passed: not good' 'rerun 601' "$out"
reset
pt "$(c 3)" bisect completed failure 1 '["community-pg","test-shard"]' '[]' 601
d
check 'red in the bisected family and another: re-run first' 'rerun 601' "$out"
reset
pt "$(c 3)" bisect completed failure 2 '["community-pg","test-shard"]' '[]' 601
d
check '... then bad' "dispatch $(c 1)" "$out"
reset 8
POINTS='[]'
pt "$(c 7)" bisect completed failure 1 '["community-pg"]' '["test-shard"]' 590
d
check 'the probe of H red only in the older family: H was a flake' 'inconclusive head-passed-on-re-test' "$out"
reset 8
pt "$(c 2)" push completed failure 1 '["community-pg"]' '["test-shard"]' 70
d
check 'a push run in the range red only elsewhere narrows the range' "dispatch $(c 4)" "$out"

# A whole bisection with the older family red at every merge: 8 merges, merge 5 broke test-shard.
reset 8
pt "$(c 3)" bisect completed failure 1 '["community-pg"]' '["test-shard"]' 601
d
check 'Nov 26-28 shape: good at 3 though red' "dispatch $(c 5)" "$out"
pt "$(c 5)" bisect completed failure 1 '["community-pg","test-shard"]' '[]' 602
d
check 'Nov 26-28 shape: 5 red in test-shard, re-run' 'rerun 602' "$out"
POINTS=$(jq 'map(if .id == 602 then .attempt = 2 else . end)' <<<"$POINTS")
d
check 'Nov 26-28 shape: bad at 5, look at 4' "dispatch $(c 4)" "$out"
pt "$(c 4)" bisect completed failure 1 '["community-pg"]' '["test-shard"]' 603
d
check 'Nov 26-28 shape: the new break is named, not the older one' "culprit $(c 5) 105" "$out"

# THE CONTROL: G was red in the older family when it became the base. Tested
# again, it counts as passing when the bisected family passes.
reset 1
d
check 'a red base is tested again before the merge after it is named' "dispatch $G" "$out"
pt "$G" bisect completed failure 1 '["community-pg"]' '["test-shard"]' 604
d
check '... red only in the older family: a pass' "culprit $(c 0) 100" "$out"
reset 1
pt "$G" bisect completed failure 2 '["community-pg","test-shard"]' '[]' 604
d
check '... red in the bisected family too: no merge is the cause' "inconclusive parent-fails-now $G" "$out"

# --- facts, through a stubbed gh ---
cat >"$tmp/gh" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$GH_LOG"
gh_jq() {
  jq -rc "($1
) | if . == null then \"\" else . end" "${@:2}"
}
filter=.
args=("$@")
for ((i = 0; i < ${#args[@]}; i++)); do [ "${args[$i]}" = --jq ] && filter=${args[$((i + 1))]}; done
case "$*" in
  *"/actions/artifacts?name="*)
    f=artifacts-$(sed -n 's#.*/actions/artifacts?name=\([^&]*\).*#\1#p' <<<"$*")
    [ -f "$FX/$f" ] || f=artifacts-none
    ;;
  *"/actions/runs/"*"/jobs"*) f=jobs-$(sed -n 's#.*/actions/runs/\([0-9]*\)/jobs.*#\1#p' <<<"$*") ;;
  *"/actions/runs/"*) f=run-$(sed -n 's#.*/actions/runs/\([0-9]*\).*#\1#p' <<<"$*") ;;
  *"event=push"*) f=pushes ;;
  *"event=workflow_dispatch"*) f=bisects ;;
  *"/compare/"*"...main"*) f=compare-main ;;
  *"/compare/"*) f=compare ;;
  *"/commits/"*"/pulls"*) f=pulls-$(sed -n 's#.*/commits/\([0-9a-f]*\)/pulls.*#\1#p' <<<"$*") ;;
  *) echo "stub gh: unexpected $*" >&2; exit 1 ;;
esac
[ -f "$FX/$f" ] || { echo "stub gh: no fixture $f" >&2; exit 1; }
gh_jq "$filter" "$FX/$f"
EOF
chmod +x "$tmp/gh"
fx=$tmp/fx
mkdir -p "$fx"
export GH="$tmp/gh" GH_LOG="$tmp/gh.log" REPO=made-up/repo REPO_ID=42 FX=$fx
echo '{"total_count":0,"artifacts":[]}' >"$fx/artifacts-none"
H=$(c 3)
jq -n --arg h "$H" '{id: 77, run_attempt: 1, status: "completed", conclusion: "failure", event: "push",
  head_branch: "main", head_sha: $h, workflow_id: 9, name: "test", path: ".github/workflows/test.yml",
  html_url: "https://example.invalid/run/77", display_title: "feat: merge 103 (#103)", created_at: "2026-11-28T05:00:00Z"}' >"$fx/run-77"
jobs() { # id, then "name conclusion" pairs
  local id=$1 j='[]' n co
  shift
  while [ $# -gt 0 ]; do
    n=$1 co=$2
    shift 2
    j=$(jq --arg n "$n" --arg c "$co" '. + [{name: $n, conclusion: $c}]' <<<"$j")
  done
  jq -n --argjson j "$j" '{jobs: $j}' >"$fx/jobs-$id"
}
push() { # id sha conclusion created [attempt]
  jq --argjson id "$1" --arg s "$2" --arg co "$3" --arg c "$4" --argjson a "${5:-1}" \
    '.workflow_runs += [{id: $id, head_sha: $s, status: "completed", conclusion: $co, run_attempt: $a, created_at: $c}]' \
    "$fx/pushes" >"$fx/p2" && mv "$fx/p2" "$fx/pushes"
}
bisect() { # id sha conclusion [attempt]
  jq --argjson id "$1" --arg s "$2" --arg co "$3" --argjson a "${4:-1}" \
    '.workflow_runs += [{id: $id, display_title: "bisect \($s) for run 77", status: "completed", conclusion: $co, run_attempt: $a}]' \
    "$fx/bisects" >"$fx/b2" && mv "$fx/b2" "$fx/bisects"
}
# Merges 0..3 after G, first-parent, each with its PR.
range_fx() { # base-sha
  jq -n --arg g "$1" --arg a "$(c 0)" --arg b "$(c 1)" --arg x "$(c 2)" --arg h "$H" '{status: "ahead", commits: [
    {sha: $a, parents: [{sha: $g}], commit: {message: "feat: merge 100 (#100)"}},
    {sha: $b, parents: [{sha: $a}], commit: {message: "feat: merge 101 (#101)"}},
    {sha: $x, parents: [{sha: $b}], commit: {message: "feat: merge 102 (#102)"}},
    {sha: $h, parents: [{sha: $x}], commit: {message: "feat: merge 103 (#103)"}}]}' >"$fx/compare"
}
for i in 0 1 2 3; do echo "[{\"number\":$((100 + i)),\"merged_at\":\"2026-11-28T04:00:00Z\"}]" >"$fx/pulls-$(c $i)"; done
echo '{"files":[]}' >"$fx/compare-main"
facts() {
  : >"$GH_LOG"
  "$SCRIPT" facts 77 >"$tmp/facts.json" 2>"$tmp/err"
  rc=$?
  cat "$tmp/err" >&2
  out=$("$SCRIPT" decide "$tmp/facts.json" 2>&1)
}
read_jobs() { grep -o 'runs/[0-9]*/jobs' "$GH_LOG" | sed 's#runs/##; s#/jobs##' | sort -n | paste -sd' ' -; }

# Nov 26-28: community-pg red since long ago (no green run in the window),
# test-shard breaks at merge 2.
echo '{"workflow_runs": []}' >"$fx/pushes"
echo '{"workflow_runs": []}' >"$fx/bisects"
push 40 "8888888888888888888888888888888888888888" failure 2026-11-28T01:00:00Z
push 50 "$G" failure 2026-11-28T02:00:00Z
push 55 "7777777777777777777777777777777777777777" cancelled 2026-11-28T03:00:00Z
push 77 "$H" failure 2026-11-28T05:00:00Z
jobs 77 'test-shard (3/10)' failure 'test-shard (1/10)' success 'community-pg' failure 'test' failure
jobs 50 'test-shard (1/10)' success 'test-shard (2/10)' success 'community-pg' failure 'test' failure
jobs 40 'test-shard (1/10)' success 'community-pg' failure 'test' failure
range_fx "$G"
facts
check 'family base: facts exits 0' 0 "$rc"
check 'G is the newest red run in which a family of H passed' "$G family" "$(jq -r '"\(.good) \(.goodKind)"' "$tmp/facts.json")"
check 'H failed in both families' '["community-pg","test-shard"]' "$(jq -c .originFamilies "$tmp/facts.json")"
check 'only the one that passed at G is bisected' '["test-shard"]' "$(jq -c .bisectFamilies "$tmp/facts.json")"
check 'the cancelled run is passed over unread; nothing older is read' '50 77' "$(read_jobs)"
check 'the range runs from that run' "$(c 0) $(c 1) $(c 2) $H" "$(jq -r '[.range[].sha] | join(" ")' "$tmp/facts.json")"
check 'first failure: re-test H' "dispatch $H" "$out"
bisect 590 "$H" failure
jobs 590 'test-shard (5/10)' failure 'community-pg' failure 'test' failure
facts
check 'H red again in test-shard: the bisect starts' "dispatch $(c 1)" "$out"
bisect 601 "$(c 1)" failure
jobs 601 'test-shard (1/10)' success 'test-shard (2/10)' success 'community-pg' failure 'test' failure
facts
check 'a merge red only in community-pg carries its passed families' '["community-pg"] ["test-shard"]' \
  "$(jq -c '.points[] | select(.id == 601) | .families, .passed' "$tmp/facts.json" | paste -sd' ' -)"
check '... and is good: look at 2' "dispatch $(c 2)" "$out"
bisect 602 "$(c 2)" failure 2
jobs 602 'test-shard (4/10)' failure 'community-pg' failure 'test' failure
facts
check 'Nov 26-28 end to end: the merge that broke test-shard is named' "culprit $(c 2) 102" "$out"
check 'facts makes no write call' no "$(grep -qE -- '--method|-X ' "$GH_LOG" && echo yes || echo no)"

# The same family already red before H: no base, never a later merge blamed.
echo '{"workflow_runs": []}' >"$fx/pushes"
echo '{"workflow_runs": []}' >"$fx/bisects"
push 40 "8888888888888888888888888888888888888888" failure 2026-11-28T01:00:00Z
push 50 "$G" failure 2026-11-28T02:00:00Z 2
push 77 "$H" failure 2026-11-28T05:00:00Z
jobs 50 'test-shard (2/10)' failure 'community-pg' failure 'test' failure
jobs 40 'test-shard (1/10)' skipped 'test-build' failure 'test' failure
facts
check 'test-shard red or never run before H: no base' 'null null' "$(jq -r '"\(.good) \(.goodKind)"' "$tmp/facts.json")"
check '... stays inconclusive' 'inconclusive no-green-run-before' "$out"
# A base further back, the same family red at a merge in the range: the bisect
# stays at or below that red run.
push 30 "6666666666666666666666666666666666666666" failure 2026-11-28T00:00:00Z
jobs 30 'test-shard (1/10)' success 'community-pg' failure 'test' failure
jq --arg s "$(c 1)" '.workflow_runs |= map(if .id == 50 then .head_sha = $s else . end)' "$fx/pushes" >"$fx/p2" && mv "$fx/p2" "$fx/pushes"
range_fx 6666666666666666666666666666666666666666
bisect 590 "$H" failure
jobs 590 'test-shard (5/10)' failure 'test' failure
facts
check 'the base is the run before the family went red' "6666666666666666666666666666666666666666 family" \
  "$(jq -r '"\(.good) \(.goodKind)"' "$tmp/facts.json")"
check 'the earlier red run bounds the search: merge 0 next, never past merge 1' "dispatch $(c 0)" "$out"
bisect 600 "$(c 0)" success
facts
check '... and the earlier merge is named, not a later one' "culprit $(c 1) 101" "$out"

# A green run is still a base, without reading its jobs; at most SCAN red runs are read.
echo '{"workflow_runs": []}' >"$fx/pushes"
echo '{"workflow_runs": []}' >"$fx/bisects"
push 10 "$G" success 2026-11-27T00:00:00Z
for i in $(seq 11 35); do
  push "$i" "$(printf '%040d' $((900 + i)))" failure "2026-11-27T$(printf '%02d' $((i - 11))):30:00Z"
  jobs "$i" 'test-shard (1/10)' failure 'test' failure
done
range_fx "$G"
facts
check 'past SCAN red runs, a green run further back is still the base' "$G green" "$(jq -r '"\(.good) \(.goodKind)"' "$tmp/facts.json")"
check 'at most 20 red runs are read, plus H' 21 "$(read_jobs | wc -w | tr -d ' ')"
push 36 "5555555555555555555555555555555555555555" success 2026-11-28T04:00:00Z
facts
check 'the newest green run needs no read' 77 "$(read_jobs)"
check '... and is the base' '5555555555555555555555555555555555555555 green' "$(jq -r '"\(.good) \(.goodKind)"' "$tmp/facts.json")"
check 'a green base bisects every family of H' '["community-pg","test-shard"]' "$(jq -c .bisectFamilies "$tmp/facts.json")"

rm "$fx/jobs-50"
echo '{"workflow_runs": []}' >"$fx/pushes"
push 50 "$G" failure 2026-11-28T02:00:00Z
push 77 "$H" failure 2026-11-28T05:00:00Z
"$SCRIPT" facts 77 >/dev/null 2>&1
check 'unreadable jobs while looking for the base: exit 2' 2 "$?"

echo "rolling-bisect family-base fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
