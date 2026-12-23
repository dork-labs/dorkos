#!/usr/bin/env bash
# Fixture suite for scripts/ci/exact-revert-check.sh: does `pr-gates` see an
# exact auto-revert of a commit on main, and nothing else? A throwaway git
# repository made here stands in for GitHub's (EXACT_REVERT_REMOTE points the
# script's blobless fetch at it, over file://), and a stubbed `gh` (GH=...)
# answers the GitHub reads: the PR from canned JSON, a commit's merged PRs from
# MERGED, and `compare` from the same repository's real history. Reverts are
# made with git's own `git revert`, as scripts/auto-revert.sh makes them.
# Needs bash, git (2.40+, for merge-tree --merge-base) and jq.
#
#   bash scripts/test-exact-revert-check.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SCRIPT=$repo_root/scripts/ci/exact-revert-check.sh
tmp=$(mktemp -d -t exact-revert-test.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
pass=0
fail=0
# No user or system git config here either: the suite is the same on any machine.
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1

# --- the stand-in for GitHub's repository ---
srv=$tmp/srv
G() { git -C "$srv" -c user.name=Test -c user.email=test@example.invalid -c core.hooksPath=/dev/null "$@"; }
git init -q -b main "$srv" || exit 1
G config uploadpack.allowFilter true
G config uploadpack.allowAnySHA1InWant true
put() { printf '%s\n' "${@:2}" >"$srv/$1"; }
commit() { G add -A && G commit -q -m "$1" && G rev-parse HEAD; }

put a.txt 1 2 3
put c.txt x
A=$(commit 'feat: base')
put a.txt one 2 3
put b.txt new
S=$(commit 'feat(server): the merge that turned main red (#70)')
put c.txt y
M=$(commit 'fix(client): main moved on (#71)')
put a.txt one two 3
S2=$(commit 'feat(server): a second merge (#72)')
put a.txt one TWO 3
M2=$(commit 'fix(server): a later edit to the same line (#73)')

# The revert, as auto-revert.sh makes it: a branch off main (here off M, a main
# that has since moved on, as rolling-bisect's ANYWHERE=1 does), `git revert`.
G switch -q -c "auto-revert/${S:0:12}" "$M"
G revert --no-edit "$S" >/dev/null || exit 1
H=$(G rev-parse HEAD)
# The same revert made right after the merge, so its parent is S itself.
G switch -q -c at-s "$S"
G revert --no-edit "$S" >/dev/null || exit 1
H_AT_S=$(G rev-parse HEAD)
# The revert with one more file, and with one more edit, each still one commit.
G switch -q -c extra-file "$H"
put sneaky.sh 'echo hi'
G add -A && G commit -q --amend --no-edit
H_EXTRA_FILE=$(G rev-parse HEAD)
G switch -q -c extra-edit "$H"
put c.txt z
G add -A && G commit -q --amend --no-edit
H_EXTRA_EDIT=$(G rev-parse HEAD)
# A second commit on top of the revert, its message copied from the revert's.
G switch -q -c two "$H"
put d.txt more
H_TWO=$(commit "$(G log -1 --format=%B "$H")")
# A message that names two reverted commits (the tree is the true revert's).
G switch -q -c two-names "$H"
G commit -q --amend -m "Revert \"x\"

This reverts commit $S.
This reverts commit $S2."
H_TWO_NAMES=$(G rev-parse HEAD)
# A commit that never reached main, and a "revert" of it on main.
G switch -q -c side "$A"
put a.txt 1 2 three
X=$(commit 'feat: never merged')
G switch -q -c revert-side "$M"
put c.txt reverted
H_SIDE=$(commit "Revert \"feat: never merged\"

This reverts commit $X.")
# A revert that conflicts: S2's line was edited again by M2. Resolved by hand.
G switch -q -c conflict "$M2"
put a.txt one 2 3
H_CONFLICT=$(commit "Revert \"feat(server): a second merge (#72)\"

This reverts commit $S2.")
# With a merge commit (release-gate.sh): S3 merged, main moved on (M3),
# auto-revert's head H3 off M3, and the queue's commit for it R3 on a main that
# moved again (Q1). R3_EXTRA is that commit plus one more line in another file.
G switch -q main
put e.txt e1 e2 e3
S3=$(commit 'feat(server): a third merge (#74)')
put c.txt w
M3=$(commit 'fix(client): main moved on again (#75)')
G switch -q -c "auto-revert/${S3:0:12}" "$M3"
G revert --no-edit "$S3" >/dev/null || exit 1
H3=$(G rev-parse HEAD)
G switch -q -c q-exact "$M3"
put f.txt f
Q1=$(commit 'fix: queued ahead of the revert (#76)')
G revert --no-edit "$S3" >/dev/null || exit 1
R3=$(G rev-parse HEAD)
G switch -q -c q-extra "$Q1"
G revert --no-edit "$S3" >/dev/null || exit 1
put c.txt w extra
G add -A && G commit -q --amend --no-edit
R3_EXTRA=$(G rev-parse HEAD)
# S4 edits two far-apart lines; Q2 puts one back by hand. Reverting S4 on Q2 is
# clean and undoes only the other line, so H4 (here also the queue's commit) is
# the tree git revert makes there, yet not the inverse of S4's change.
G switch -q main
put g.txt 1 2 3 4 5 6 7 8 9
commit 'feat: g (#77)' >/dev/null
put g.txt one 2 3 4 5 6 7 8 nine
S4=$(commit 'feat: g edits (#78)')
put g.txt one 2 3 4 5 6 7 8 9
Q2=$(commit 'fix: line 9 put back by hand (#79)')
G switch -q -c "auto-revert/${S4:0:12}" "$Q2"
G revert --no-edit "$S4" >/dev/null || exit 1
H4=$(G rev-parse HEAD)
G switch -q main
export EXACT_REVERT_REMOTE="file://$srv"

# --- the stubbed gh ---
fx=$tmp/fx
mkdir -p "$fx"
cat >"$tmp/gh" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$GH_LOG"
[ "$1" = api ] || { echo "stub gh: unexpected $*" >&2; exit 1; }
url=$2 filter=.
[ "${3:-}" = --jq ] && filter=$4
gh_jq() { jq -rc "($filter
) | if . == null then \"\" else . end"; }
case "$url" in
  */pulls/*) f=pull ;;
  */commits/*/pulls) f=pulls ;;
  */compare/*) f=compare ;;
  *) echo "stub gh: unexpected $url" >&2; exit 1 ;;
esac
[ "${FAKE_FAIL:-}" = "$f" ] && exit 1
case "$f" in
  pull) gh_jq <"$FX/pull" ;;
  pulls)
    sha=${url%/pulls}; sha=${sha##*/}
    if [[ " $MERGED " == *" $sha "* ]]; then
      jq -n --arg s "$sha" '[{number: 3, merged_at: null, merge_commit_sha: null, base: {ref: "main"}},
        {number: 70, merged_at: "2026-12-09T10:00:00Z", merge_commit_sha: $s, base: {ref: "main"}}]'
    else echo '[]'; fi | gh_jq
    ;;
  compare)
    range=${url##*/compare/}; range=${range%%\?*}
    a=${range%%...*} b=${range##*...}
    # MAIN_REF stands in for where main is, for the merge-commit cases.
    [ "$b" = main ] && b=${MAIN_REF:-main}
    a=$(git -C "$SRV" rev-parse "$a^{commit}") && b=$(git -C "$SRV" rev-parse "$b^{commit}") || exit 1
    if [ "$a" = "$b" ]; then st=identical
    elif git -C "$SRV" merge-base --is-ancestor "$a" "$b"; then st=ahead
    elif git -C "$SRV" merge-base --is-ancestor "$b" "$a"; then st=behind
    else st=diverged; fi
    jq -n --arg st "$st" '{status: $st}' | gh_jq
    ;;
esac
EOF
chmod +x "$tmp/gh"
export GH="$tmp/gh" GH_LOG="$tmp/gh.log" REPO=made-up/repo FX=$fx SRV=$srv

# pull [field=value]...: the PR, an exact auto-revert of S at H by default.
pull() {
  jq -n --arg h "$H" --arg ref "auto-revert/${S:0:12}" '{state: "open", commits: 1,
      head: {sha: $h, ref: $ref, repo: {full_name: "made-up/repo"}},
      base: {ref: "main", repo: {full_name: "made-up/repo"}},
      user: {login: "dorkos-merge-tail[bot]", type: "Bot"}}' >"$fx/pull"
  local kv
  for kv in "$@"; do
    jq --arg v "${kv#*=}" "${kv%%=*} = (\$v | if . == \"null\" then null elif test(\"^[0-9]{1,3}\$\") then tonumber else . end)" \
      "$fx/pull" >"$fx/pull.new" && mv "$fx/pull.new" "$fx/pull"
  done
}

out=""
rc=0
run() {
  : >"$GH_LOG"
  out=$(MERGED=${MERGED-"$S $S2"} FAKE_FAIL=${FAKE_FAIL:-} bash "$SCRIPT" "$@" 2>&1)
  rc=$?
}
check() { # name, expected, actual
  if [ "$2" = "$3" ]; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    printf 'FAIL  %s\n        expected: %s\n        actual:   %s\n        output:   %s\n' \
      "$1" "$2" "$3" "$out" >&2
  fi
}
has() { grep -qF -- "$2" <<<"$1" && echo yes || echo no; }

# --- the exact revert passes ---
pull
run 12 "$H"
check 'an exact revert of a merged commit on main, on a main that moved on: passes' 0 "$rc"
check 'it prints the one line pr-gates reads' "exact-revert $S pr=70 head=$H" "$out"
check 'it makes no write call' no "$(grep -qE -- '-X|--method|-f |--field|--input' "$GH_LOG" && echo yes || echo no)"
check 'it asks GitHub whether the parent is on main' yes "$(has "$(cat "$GH_LOG")" "compare/$M...main")"

pull ".head.sha=$H_AT_S"
run 12 "$H_AT_S"
check 'the revert made right after the merge (its parent is the reverted commit): passes' 0 "$rc"

# --- anything more than the revert fails ---
pull ".head.sha=$H_EXTRA_FILE"
run 12 "$H_EXTRA_FILE"
check 'the revert plus an extra file, amended into the one commit: fails' 1 "$rc"
check 'and says the tree differs' yes "$(has "$out" 'its tree differs')"

pull ".head.sha=$H_EXTRA_EDIT"
run 12 "$H_EXTRA_EDIT"
check 'the revert plus an edit to another file: fails' 1 "$rc"

pull ".head.sha=$H_TWO" .commits=2
run 12 "$H_TWO"
check 'a second commit on top of the revert: fails' 1 "$rc"
check 'and says how many commits' yes "$(has "$out" 'has 2 commits')"

pull ".head.sha=$H_TWO"
run 12 "$H_TWO"
check 'the same, even if GitHub counted one: its parent is not on main' 1 "$rc"
check 'and says so' yes "$(has "$out" "parent ${H:0:10} is not on main")"

pull ".head.sha=$H_TWO_NAMES"
run 12 "$H_TWO_NAMES"
check 'a message naming two reverted commits: fails' 1 "$rc"

# --- the branch, the repository, the author, the base ---
pull '.head.ref=feat/x'
run 12 "$H"
check 'not an auto-revert branch: fails' 1 "$rc"
check 'and prints nothing, so other PRs read as before' '' "$out"
check 'after one read' 1 "$(grep -c '^api ' "$GH_LOG")"

pull '.head.ref=auto-revert/ABCDEF123456'
run 12 "$H"
check 'an auto-revert branch with uppercase hex: not an auto-revert branch' 1 "$rc"

pull ".head.ref=auto-revert/${S:0:12}x"
run 12 "$H"
check 'an auto-revert branch with a longer suffix: not an auto-revert branch' 1 "$rc"

pull ".head.ref=auto-revert/${S2:0:12}"
run 12 "$H"
check "a reverted sha whose prefix is not the branch's: fails" 1 "$rc"
check 'and names both' yes "$(has "$out" "reverts ${S:0:12}, not the branch's ${S2:0:12}")"

pull '.head.repo.full_name=someone/fork'
run 12 "$H"
check 'a fork PR: fails' 1 "$rc"
check 'and says so' yes "$(has "$out" 'does not come from this repository')"

pull '.head.repo=null'
run 12 "$H"
check 'a head repository that no longer exists: fails' 1 "$rc"

pull '.base.ref=release/v1.2.3'
run 12 "$H"
check 'a PR into another branch: fails' 1 "$rc"

pull '.state=closed'
run 12 "$H"
check 'a closed PR: fails' 1 "$rc"

pull '.user.login=someone'
run 12 "$H"
check 'opened by someone other than the merge-tail app: fails' 1 "$rc"
check 'and says who it needed' yes "$(has "$out" 'not opened by dorkos-merge-tail[bot]')"

pull '.user.type=User'
run 12 "$H"
check 'a user named like the app: fails' 1 "$rc"

pull ".head.sha=$H_EXTRA_FILE"
run 12 "$H"
check 'a head that moved since pr-gates read it: fails' 1 "$rc"

# --- what was reverted ---
pull
MERGED='' run 12 "$H"
check 'a reverted commit that is no merged PR'"'"'s: fails' 1 "$rc"
check 'and says so' yes "$(has "$out" 'is not the merge commit of a PR merged into main')"

pull ".head.sha=$H_SIDE" ".head.ref=auto-revert/${X:0:12}"
MERGED="$X" run 12 "$H_SIDE"
check 'a "revert" of a commit that is not on main: fails' 1 "$rc"
check 'and says it is not in the history' yes "$(has "$out" "${X:0:10} is not in the history")"

pull ".head.sha=$H_CONFLICT" ".head.ref=auto-revert/${S2:0:12}"
run 12 "$H_CONFLICT"
check 'a revert that conflicts on its parent, resolved by hand: fails' 1 "$rc"
check 'and says it conflicts' yes "$(has "$out" 'conflicts')"

# --- with the merge commit: a merged PR, checked again at the commit on main ---
# merged_pull <head> <merge commit> [field=value]...: S3's revert, merged.
merged_pull() {
  pull ".head.sha=$1" ".head.ref=auto-revert/${S3:0:12}" .state=closed \
    .merged_at=2026-12-23T09:00:00Z ".merge_commit_sha=$2" "${@:3}"
}
merged_pull "$H3" "$R3"
MAIN_REF=q-exact MERGED="$S3" run 12 "$H3" "$R3"
check 'merged, and the commit on main is the exact revert on a main that moved: passes' 0 "$rc"
check 'it prints the line release-gate.sh reads' "exact-revert $S3 pr=70 head=$H3 merge=$R3" "$out"
check 'it asks GitHub whether the merge commit is on main' yes "$(has "$(cat "$GH_LOG")" "compare/$R3...main")"
pull ".head.sha=$H3" ".head.ref=auto-revert/${S3:0:12}"
MAIN_REF=q-exact MERGED="$S3" run 12 "$H3" "$R3"
check 'with a merge commit, a PR still open: fails' 1 "$rc"
check 'and says it has not merged' yes "$(has "$out" 'has not merged')"
merged_pull "$H3" "$R3" .merged_at=null
MAIN_REF=q-exact MERGED="$S3" run 12 "$H3" "$R3"
check 'closed without merging: fails' 1 "$rc"
merged_pull "$H3" "$Q1"
MAIN_REF=q-exact MERGED="$S3" run 12 "$H3" "$R3"
check 'a merge commit that is not the PR'"'"'s: fails' 1 "$rc"
check 'and says so' yes "$(has "$out" "merge commit is not ${R3:0:10}")"
merged_pull "$H3" "$R3"
MERGED="$S3" run 12 "$H3" "$R3"
check 'a merge commit that is not on main: fails' 1 "$rc"
check 'and says so' yes "$(has "$out" "${R3:0:10} is not on main")"
# The near-revert: exact at the head, one more line in the commit on main.
merged_pull "$H3" "$R3_EXTRA"
MAIN_REF=q-extra MERGED="$S3" run 12 "$H3" "$R3_EXTRA"
check 'an exact head, but the commit on main is the revert plus one line: fails' 1 "$rc"
check 'and says its tree differs' yes "$(has "$out" "${R3_EXTRA:0:10} is not exactly the revert")"
# The tree git revert makes, but only part of the inverse: the change check.
pull ".head.sha=$H4" ".head.ref=auto-revert/${S4:0:12}" .state=closed \
  .merged_at=2026-12-23T09:00:00Z ".merge_commit_sha=$H4"
MAIN_REF="auto-revert/${S4:0:12}" MERGED="$S4" run 12 "$H4" "$H4"
check 'a clean revert that undoes only part of the reverted change: fails' 1 "$rc"
check 'and says it is not the inverse' yes "$(has "$out" 'is not line for line the inverse')"
merged_pull "$H3" "$R3"
MAIN_REF=q-exact MERGED="$S3" FAKE_FAIL=compare run 12 "$H3" "$R3"
check 'with a merge commit, an unreadable compare is exit 2' 2 "$rc"
FAKE_FAIL=

# --- reads that fail are exit 2, never a pass ---
for f in pull pulls compare; do
  pull
  FAKE_FAIL=$f run 12 "$H"
  check "an unreadable $f is exit 2" 2 "$rc"
done
FAKE_FAIL=
pull
EXACT_REVERT_REMOTE="file://$tmp/nowhere" run 12 "$H"
check 'a fetch that fails is exit 2' 2 "$rc"
pull
run 12 "$(tr 0-9 a <<<"$M" | cut -c1-40)"
check 'a head GitHub does not have: fails (it is not the PR'"'"'s head)' 1 "$rc"

# --- usage ---
run
check 'no arguments is a usage error' 2 "$rc"
run 12
check 'no head is a usage error' 2 "$rc"
run 0 "$H"
check 'PR 0 is a usage error' 2 "$rc"
run 12 "${H:0:39}"
check 'a short head is a usage error' 2 "$rc"
run 12 "$H" extra
check 'a third argument is a usage error' 2 "$rc"
REPO='bad repo' run 12 "$H"
check 'a malformed REPO is exit 2' 2 "$rc"

# --- the workflow fetches only through this script, read-only ---
wf=$repo_root/.github/workflows/pr-gates.yml
check 'pr-gates.yml sparse-checks-out scripts/ci/exact-revert-check.sh' yes \
  "$(grep -qE '^ +scripts/ci/exact-revert-check\.sh$' "$wf" && echo yes || echo no)"
check 'pr-gates.yml keeps persist-credentials off' yes \
  "$(grep -qE '^ +persist-credentials: false$' "$wf" && echo yes || echo no)"
check 'pr-gates.yml asks for no write permission' no \
  "$(grep -qE '^ +[a-z-]+: write$' "$wf" && echo yes || echo no)"

echo "exact-revert-check fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
