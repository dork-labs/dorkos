#!/usr/bin/env bash
# Fixture suite for scripts/daily-sweep.sh (DOR-5120). `render` runs on
# hand-built sweep folders through the real design-ok.sh, qa-real-data.sh and
# security gate (.github/scripts/security-gate.mjs and its path lists);
# `since` and `collect` run against a stubbed `gh` (GH=...) that answers from fixture files
# and logs every call. Needs bash, jq and node.
#
#   bash scripts/test-daily-sweep.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SCRIPT=$repo_root/scripts/daily-sweep.sh
tmp=$(mktemp -d -t daily-sweep-test.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
pass=0
fail=0
out=""
rc=0
check() {
  if [ "$2" = "$3" ]; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    printf 'FAIL  %s\n        expected: %s\n        actual:   %s\n        output:   %s\n' "$1" "$2" "$3" "$out" >&2
  fi
}
has() { grep -qF -- "$2" <<<"$1" && echo yes || echo no; }

# pr <dir> <n> <title> <files...>: one collected PR with no labels and no patches
pr() {
  local d=$1/$2 num=$2 title=$3
  shift 3
  mkdir -p "$d"
  jq -n --argjson n "$num" --arg t "$title" '{number: $n, title: $t, author: "dev1"}' >"$d/meta.json"
  : >"$d/labels.txt"
  printf '%s\n' "$@" >"$d/files.txt"
  : >"$d/patches.txt"
  for f in "$@"; do printf '@@FILE@@ %s\n+x\n' "$f" >>"$d/patches.txt"; done
}

S=$tmp/s1
mkdir -p "$S"
printf '%s\n' 11 12 13 14 15 16 17 >"$S/prs.txt"
pr "$S" 11 'feat(ui): a new button' apps/client/src/layers/features/chat/ui/Thing.tsx
pr "$S" 12 'ci: a workflow tweak' .github/workflows/x.yml
pr "$S" 13 'feat(db): a column' packages/db/drizzle/20261124000000_x.sql
mkdir -p "$S/14"
: >"$S/14/unreadable"
pr "$S" 15 'docs: a typo' docs/guides/x.md
pr "$S" 16 'fix(marketplace): a fetch check' apps/server/src/services/marketplace/b.ts apps/server/src/services/marketplace/a.ts
pr "$S" 17 'fix(auth): a session check' apps/server/src/services/core/auth/session.ts

out=$("$SCRIPT" render "$S" v1.2.3 2>&1)
rc=$?
check 'render exits 0' 0 "$rc"
check 'it names the release it counts from' yes "$(has "$out" 'merged since v1.2.3')"
check 'it counts every merged PR' yes "$(has "$out" '7 PR(s) merged')"
check 'a UI change is on the design list' yes "$(has "$(sed -n '/### Design/,/### QA/p' <<<"$out")" '#11 feat(ui)')"
# shellcheck disable=SC2016 # the backticks are literal markdown
check 'with its path' yes "$(has "$out" '`apps/client/src/layers/features/chat/ui/Thing.tsx`')"
check 'a migration is on the QA list' yes "$(has "$(sed -n '/### QA/,$p' <<<"$out")" '#13 feat(db)')"
design=$(sed -n '/### Design/,/### QA/p' <<<"$out")
qa=$(sed -n '/### QA/,/### Security/p' <<<"$out")
security=$(sed -n '/### Security/,$p' <<<"$out")
check 'a CI-only change is not on the design list' no "$(has "$design" '#12 ')"
check 'nor the QA list' no "$(has "$qa" '#12 ')"
# shellcheck disable=SC2016 # the backticks are literal markdown
check 'but a workflow is a security path, on the deep-review list' yes "$(has "$security" '#12 ci: a workflow tweak (by dev1): `.github/workflows/x.yml` (P0, deep-review list)')"
# shellcheck disable=SC2016 # the backticks are literal markdown
check 'a marketplace change is on the Security list with its first path and count' yes "$(grep -qxF -- '- [ ] #16 fix(marketplace): a fetch check (by dev1): `apps/server/src/services/marketplace/a.ts` and 1 more' <<<"$security" && echo yes || echo no)"
# shellcheck disable=SC2016 # the backticks are literal markdown
check 'a sign-in change is on the Security list as P0' yes "$(has "$security" '#17 fix(auth): a session check (by dev1): `apps/server/src/services/core/auth/session.ts` (P0, deep-review list)')"
check 'a UI change is not on the Security list' no "$(has "$security" '#11 ')"
check 'a migration is on the Security list (drizzle is a security path)' yes "$(has "$security" '#13 feat(db)')"
check 'a docs-only change is on no list' no "$(has "$out" '#15 ')"
check 'and is counted as needing none' yes "$(has "$out" '1 other PR(s) need none of these reviews.')"
check 'the Security section counts its PRs' yes "$(has "$out" '### Security (the Security agent): 5')"
check 'an unreadable PR is on the design list' yes "$(has "$design" '#14')"
check 'and on the QA list' yes "$(has "$qa" '#14')"
check 'and on the Security list' yes "$(has "$security" '#14 ? (by ?): could not read this PR')"
check 'items start unticked' yes "$(has "$out" '- [ ] #11 ')"
check 'no @-mention reaches GitHub' no "$(grep -qE '(^|[^a-zA-Z0-9`])@[a-zA-Z]' <<<"$out" && echo yes || echo no)"

printf '%s\n' '## old' '### Design (the designer agent): 1' '- [x] #11 feat(ui): a new button (by dev1): whatever' \
  '### QA (the QA agent): 2' '- [ ] #13 feat(db)' '- [ ] #14 ?' \
  '### Security (the Security agent): 2' '- [x] #13 feat(db)' '- [X] #14 ?' >"$tmp/prev.md"
out=$("$SCRIPT" render "$S" v1.2.3 "$tmp/prev.md" 2>&1)
check 'a tick from the previous body survives' yes "$(has "$out" '- [x] #11 ')"
check 'an unticked one stays unticked' yes "$(has "$out" '- [ ] #13 ')"
design=$(sed -n '/### Design/,/### QA/p' <<<"$out")
qa=$(sed -n '/### QA/,/### Security/p' <<<"$out")
security=$(sed -n '/### Security/,$p' <<<"$out")
check 'a Security tick stays in the Security section' yes "$(has "$security" '- [x] #13 ')"
check 'and does not tick the QA item' yes "$(has "$qa" '- [ ] #13 ')"
check 'an unreadable PR keeps its tick by section too' 'yes yes yes' "$(has "$security" '- [x] #14 ') $(has "$design" '- [ ] #14 ') $(has "$qa" '- [ ] #14 ')"

E=$tmp/empty
mkdir -p "$E"
: >"$E/prs.txt"
out=$("$SCRIPT" render "$E" v1.2.3 2>&1)
check 'a quiet day says so for design' yes "$(has "$out" 'Nothing a person sees changed.')"
check 'and for QA' yes "$(has "$out" 'No config, migration or upgrade-floor change.')"
check 'and for Security' yes "$(has "$out" 'No security path changed.')"

# A rename out of a security path is still a security change (the gate checks both sides).
R=$tmp/rename
mkdir -p "$R/31"
echo 31 >"$R/prs.txt"
pr "$R" 31 'refactor: move a file' docs/moved.md
echo '{"filename":"docs/moved.md","previous_filename":"apps/server/src/services/relay/x.ts","status":"renamed"}' >"$R/31/files.jsonl"
out=$("$SCRIPT" render "$R" v1 2>&1)
check 'a rename out of a security path is listed for Security' yes "$(has "$out" 'apps/server/src/services/relay/x.ts -> docs/moved.md')"

# A change to a file that decides the lists is P0, even off the deep-review list.
J=$tmp/judge
mkdir -p "$J"
echo 51 >"$J/prs.txt"
pr "$J" 51 'chore(ci): a path list edit' .github/scripts/fixtures/security-path-pattern.regex
out=$("$SCRIPT" render "$J" v1 2>&1)
# shellcheck disable=SC2016 # the backticks are literal markdown
check 'a path list edit is on the Security list as P0' yes "$(has "$out" '#51 chore(ci): a path list edit (by dev1): `.github/scripts/fixtures/security-path-pattern.regex` (P0, deep-review list)')"

# A file list the gate cannot read is listed for Security, never dropped.
B=$tmp/bad
mkdir -p "$B/41"
echo 41 >"$B/prs.txt"
pr "$B" 41 'chore: odd' docs/a.md
echo 'not json' >"$B/41/files.jsonl"
out=$("$SCRIPT" render "$B" v1 2>&1)
check 'an unclassifiable PR is on the Security list' yes "$(has "$(sed -n '/### Security/,$p' <<<"$out")" '#41 chore: odd (by dev1): could not classify')"

"$SCRIPT" render "$tmp/missing" v1 >/dev/null 2>&1
check 'no collected sweep is exit 2' 2 "$?"
"$SCRIPT" >/dev/null 2>&1
check 'no arguments is a usage error' 2 "$?"
"$SCRIPT" collect yesterday "$tmp/c" >/dev/null 2>&1
check 'a bad since is a usage error' 2 "$?"

# --- collect, through a stubbed gh ---
cat >"$tmp/gh" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$GH_LOG"
[ -n "${FAIL_ON:-}" ] && [[ "$*" == *"$FAIL_ON"* ]] && exit 1
# Print a --jq result the way gh does: a string raw, a null as an empty line
# (`jq -r` alone prints "null"), anything else as compact JSON.
gh_jq() {
  jq -rc "($1
) | if . == null then \"\" else . end" "${@:2}"
}
filter=.
args=("$@")
for ((i = 0; i < ${#args[@]}; i++)); do [ "${args[$i]}" = --jq ] && filter=${args[$((i + 1))]}; done
case "$*" in
  *search/issues*) f=${SEARCH:-search} ;;
  *labels=daily-sweep*) f=${SWEEPS:-sweeps} ;;
  *"/pulls/22"* | *"/pulls/23"* | *"/pulls/24"*)
    n=$*
    n=${n#*/pulls/}
    n=${n:0:2}
    case "$*" in *"/files"*) f=files ;; *) f=pull$n ;; esac
    ;;
  *"/issues/22/labels"* | *"/issues/23/labels"* | *"/issues/24/labels"*) f=labels ;;
  *"/compare/main..."*) f=$* && f=compare-${f#*/compare/main...} && f=${f%% *} ;;
  *"/pulls/21/files"*) f=files ;;
  *"/pulls/21"*) f=pull ;;
  *"/issues/21/labels"*) f=labels ;;
  *) exit 1 ;;
esac
gh_jq "$filter" "$FX/$f"
EOF
chmod +x "$tmp/gh"
mkdir -p "$tmp/fx"
export GH="$tmp/gh" GH_LOG="$tmp/gh.log" REPO=made-up/repo FX=$tmp/fx
echo '{"items":[{"number":21}]}' >"$tmp/fx/search"
echo '{"number":21,"title":"feat(ui): x","user":{"login":"dev1"},"merged_at":"2026-11-24T01:00:00Z","base":{"ref":"main"},"merge_commit_sha":null}' >"$tmp/fx/pull"
echo '[{"name":"needs-design"}]' >"$tmp/fx/labels"
echo '[{"filename":"apps/client/src/a.tsx","status":"added","additions":1,"deletions":0,"patch":"+x"}]' >"$tmp/fx/files"
: >"$GH_LOG"
"$SCRIPT" collect 2026-11-23T14:03:51Z "$tmp/c" >/dev/null 2>&1
check 'collect exits 0' 0 "$?"
check 'it searches merged PRs of every base since the release' yes "$(grep -qF 'is:pr is:merged merged:>=2026-11-23T14:03:51Z' "$GH_LOG" && echo yes || echo no)"
check 'a PR based on main needs no compare' no "$(grep -qF '/compare/' "$GH_LOG" && echo yes || echo no)"
check 'it writes the labels' needs-design "$(cat "$tmp/c/21/labels.txt" 2>/dev/null)"
check 'it writes the files' apps/client/src/a.tsx "$(cat "$tmp/c/21/files.txt" 2>/dev/null)"
check 'it writes the patches in qa-real-data form' yes "$(grep -qF '@@FILE@@ apps/client/src/a.tsx' "$tmp/c/21/patches.txt" 2>/dev/null && echo yes || echo no)"
check 'collect makes no write call' no "$(grep -qE -- '--method|-X (POST|PATCH|PUT|DELETE)' "$GH_LOG" && echo yes || echo no)"
out=$("$SCRIPT" render "$tmp/c" v1 2>&1)
check 'collect feeds render end to end' yes "$(has "$out" '#21 feat(ui): x')"
check 'it keeps renames for the security rule' yes "$(grep -qF '"previous_filename"' "$tmp/c/21/files.jsonl" 2>/dev/null && echo yes || echo no)"

FAIL_ON='/pulls/21/files' "$SCRIPT" collect 2026-11-23T14:03:51Z "$tmp/c2" >/dev/null 2>&1
check 'one unreadable PR does not stop collect' 0 "$?"
check 'it is marked unreadable' yes "$([ -e "$tmp/c2/21/unreadable" ] && echo yes || echo no)"

# A stacked PR's base is the branch below it, on main or not: its merge commit decides.
sha() { printf "$1%.0s" {1..40}; }
echo '{"items":[{"number":21},{"number":22},{"number":23},{"number":24}]}' >"$tmp/fx/search-stack"
for n in 22 23 24; do
  jq -n --argjson n "$n" --arg m "$(sha "${n:1}")" '{number: $n, title: "feat(ui): layer \($n)", user: {login: "dev1"},
    merged_at: "2026-11-24T01:00:00Z", base: {ref: "feat/below"}, merge_commit_sha: $m}' >"$tmp/fx/pull$n"
done
echo '{"status":"behind"}' >"$tmp/fx/compare-$(sha 2)"
echo '{"status":"diverged"}' >"$tmp/fx/compare-$(sha 3)"
SEARCH=search-stack "$SCRIPT" collect 2026-11-23T14:03:51Z "$tmp/c4" >/dev/null 2>&1
check 'a stack collects' 0 "$?"
out=$("$SCRIPT" render "$tmp/c4" v1 2>&1)
check 'a stacked PR whose merge commit is on main is listed' yes "$(has "$out" '#22 feat(ui): layer 22')"
check 'one merged only into another branch is not' no "$(has "$out" '#23 ')"
check 'one whose merge commit cannot be checked is listed by hand' yes "$(has "$out" '#24 feat(ui): layer 24 (by dev1): could not read this PR')"
check 'the count leaves out the one not on main' yes "$(has "$out" '3 PR(s) merged')"

FAIL_ON='search/issues' "$SCRIPT" collect 2026-11-23T14:03:51Z "$tmp/c3" >/dev/null 2>&1
check 'a failed search is exit 2' 2 "$?"

# --- since: where the sweep starts ---
# sweep <title> <updated> [login]: one sweep issue as the API returns it.
sweep() {
  jq -n --arg t "$1" --arg u "$2" --arg l "${3:-github-actions[bot]}" '{title: $t, user: {login: $l},
    body: "- [ ] #9 Updated 2099-01-01T00:00Z by a title\n\nUpdated \($u) by review-daily-sweep.yml. Close this issue when every item is ticked.\n"}'
}
start() { SWEEPS=$1 "$SCRIPT" since "$2" "Daily sweep: merged since v2.0.0" 2>/dev/null; }
old=$(sweep 'Daily sweep: merged since v1.9.0' 2026-12-31T17:55Z)
older=$(sweep 'Daily sweep: merged since v1.8.0' 2026-12-30T18:25Z)
own=$(sweep 'Daily sweep: merged since v2.0.0' 2027-01-01T17:14Z)
jq -s . <<<"$old$older" >"$tmp/fx/sweeps"
jq -s . <<<"$own$old$older" >"$tmp/fx/sweeps-own"
echo '[]' >"$tmp/fx/sweeps-none"
jq -s . <<<"$old$(sweep 'Daily sweep: merged since v1.0.0' 2027-06-01T00:00Z someone)" >"$tmp/fx/sweeps-other"
: >"$GH_LOG"
check 'a release newer than the last sweep starts an hour before that sweep' 2026-12-31T16:55:00Z "$(start sweeps 2027-01-01T12:45:10Z)"
check 'a second sweep of the same release starts at the same place' 2026-12-31T16:55:00Z "$(start sweeps-own 2027-01-01T12:45:10Z)"
check 'a release older than the last sweep starts at the release' 2026-12-31T09:00:10Z "$(start sweeps 2026-12-31T09:00:10Z)"
check 'the first sweep ever starts at the release' 2027-01-01T12:45:10Z "$(start sweeps-none 2027-01-01T12:45:10Z)"
check 'an issue the workflow did not open is ignored' 2026-12-31T16:55:00Z "$(start sweeps-other 2027-07-01T00:00:00Z)"
check 'since reads closed sweeps too' yes "$(grep -qF 'state=all' "$GH_LOG" && echo yes || echo no)"
FAIL_ON='labels=daily-sweep' "$SCRIPT" since 2027-01-01T12:45:10Z t >/dev/null 2>&1
check 'a failed read of the sweeps is exit 2, never a shorter list' 2 "$?"
"$SCRIPT" since yesterday t >/dev/null 2>&1
check 'since with a bad time is a usage error' 2 "$?"

echo "daily-sweep fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
