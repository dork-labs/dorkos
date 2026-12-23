#!/usr/bin/env bash
# exact-revert-check.sh — is this pull request exactly auto-revert's revert of
# a commit already on main, and nothing else?
#
#   scripts/ci/exact-revert-check.sh <pr-number> <head-sha>
#   scripts/ci/exact-revert-check.sh <pr-number> <head-sha> <merge-sha>
#
# With <merge-sha> (scripts/release-gate.sh, rule 4): the same question about a
# PR that has merged, asked again of the commit the merge queue put on main.
#
# Why: auto-revert (.github/workflows/ci-auto-revert.yml, scripts/auto-revert.sh
# `revert`) opens `auto-revert/<first 12 of sha>` with one commit made by
# `git revert --no-edit <sha>`, pushed with the dorkos-merge-tail app token.
# The required `pr-gates` check wants Security's sign-off, and the cloud
# Security review does not run on that bot PR, so the revert sat red for hours
# (PR #5451, Dec 9) while main stayed red. A pure revert puts main back to code
# that already passed review on its way in, so scripts/pr-gates-check.sh lets it
# through without a new sign-off, but only when this script proves it from git
# and GitHub. A label or a title proves nothing here.
#
# THE RULES. Every one must hold, in this order:
#   1. The PR is open, from this repository (head and base repository are
#      both $REPO; a fork never gets this pass), into `main`, from a branch
#      named `auto-revert/<12 hex>`, opened by dorkos-merge-tail[bot] (a Bot:
#      only workflows that hold the app key, all of them main's own, can open a
#      PR as it), with exactly one commit, and its head is still <head-sha>.
#   2. That commit H has exactly one parent P, and its message carries exactly
#      one line `This reverts commit <S>.` (40 hex), whose first 12 characters
#      are the branch's suffix.
#   3. S is the merge commit of a merged PR into main (repos/../commits/S/pulls
#      names a merged PR whose merge_commit_sha is S), and S has one parent.
#   4. P is on main (compare P...main is `ahead` or `identical`), and S is in P's
#      history (compare S...P is `ahead` or `identical`), so S is on main too.
#   5. THE DECISIVE ONE. Reverting S on P, as `git revert --no-commit S` would
#      with P checked out (git merge-tree --write-tree --merge-base=S P S^, the
#      same merge git revert runs), applies with no conflict, and its tree is
#      exactly H's tree. Any extra file, any extra edit, fails here; a second
#      commit fails rule 1.
#
# With <merge-sha> M, rule 1 asks instead that the PR has merged (closed, with
# merged_at) and that M is its merge commit, and two more rules hold:
#   6. M is on main, has exactly one parent M^, and S is in M^'s history.
#   7. M is checked as H was: reverting S on M^ gives exactly M's tree, and M's
#      change (git diff M^ M) is line for line the inverse of S's (git diff S
#      S^), with no context lines, hunk positions and blob ids aside. So the
#      commit on main is the precise inverse of the reverted merge, whatever
#      the queue did between H and M; a title or a trailer proves nothing.
#
# Output and exit codes (pr-gates-check.sh and release-gate.sh read them):
#   0  prints `exact-revert <S> pr=<merged PR> head=<head-sha>` (with
#      <merge-sha>, then ` merge=<merge-sha>`) and nothing else on stdout. The
#      merged PR is S's, the reverted one;
#   1  not an exact revert: prints `not-exact-revert: <why>` on stdout, or
#      nothing at all when the branch is not an auto-revert branch, so every
#      other PR's pr-gates log stays as it was;
#   2  usage, or something could not be read (a GitHub read, the fetch, git).
# pr-gates-check.sh passes a PR only on 0 with a matching line. On 1 or 2 the
# usual rule applies unchanged, so this can never turn a failed read into a
# pass; and a failed read here never fails a PR that has its sign-off.
#
# Reads only. GitHub through `gh api` (GH overrides the binary; REPO defaults to
# $GITHUB_REPOSITORY, then dork-labs/dorkos). Git in a throwaway repository in
# a temp directory, never the caller's checkout: blobless, depth-1 fetches of
# H, P, S and S^ (four commits and their trees) from EXACT_REVERT_REMOTE
# (default https://github.com/$REPO.git; the fixtures point it at a local
# repository). Parents are read from the commit objects, never from the cut
# history, and only the blobs the merge needs are fetched, lazily. With GH_TOKEN set and a
# github.com remote, the fetch sends it as an HTTP header through the
# environment (never argv, never a file); the job's token is read-only.
# Nothing from the PR is checked out or run: merge-tree works on objects, with
# no work tree, no hooks and no user or system git config.
#
# Fixtures: scripts/test-exact-revert-check.sh. Ledger:
# ci/ledger/261209-180000-auto-revert-exact-revert-pass.md.

set -uo pipefail

GH=${GH:-gh}
REPO=${REPO:-${GITHUB_REPOSITORY:-dork-labs/dorkos}}
REMOTE=${EXACT_REVERT_REMOTE:-https://github.com/$REPO.git}
APP_LOGIN='dorkos-merge-tail[bot]'
BRANCH_RE='^auto-revert/([0-9a-f]{12})$'

err() {
  echo "exact-revert-check: $*" >&2
  exit 2
}
no() {
  echo "not-exact-revert: $*"
  exit 1
}

{ [ $# -eq 2 ] || { [ $# -eq 3 ] && [[ "$3" =~ ^[0-9a-f]{40}$ ]]; }; } &&
  [[ "$1" =~ ^[1-9][0-9]*$ ]] && [[ "$2" =~ ^[0-9a-f]{40}$ ]] ||
  err "usage: exact-revert-check.sh <pr-number> <head-sha> [<merge-sha>]"
pr=$1
want=$2
merge=${3:-}
[[ "$REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || err "unexpected REPO '$REPO'"

# --- rule 1: the pull request itself ---
pull=$("$GH" api "repos/$REPO/pulls/$pr" --jq '{state, commits, head: .head.sha, ref: .head.ref,
  headRepo: .head.repo.full_name, baseRepo: .base.repo.full_name, base: .base.ref,
  login: .user.login, type: .user.type, merged: (.merged_at != null), merge: .merge_commit_sha} | tojson') ||
  err "could not read #$pr"
field() { jq -r --arg k "$1" '.[$k] // "" | tostring' <<<"$pull" 2>/dev/null; }
ref=$(field ref) || err "could not read #$pr"
# Not an auto-revert branch: say nothing, the usual rule applies.
[[ "$ref" =~ $BRANCH_RE ]] || exit 1
suffix=${BASH_REMATCH[1]}
[ "$(field headRepo)" = "$REPO" ] && [ "$(field baseRepo)" = "$REPO" ] ||
  no "#$pr does not come from this repository"
[ "$(field base)" = main ] || no "#$pr is not into main"
if [ -z "$merge" ]; then
  [ "$(field state)" = open ] || no "#$pr is not open"
else
  [ "$(field state)" = closed ] && [ "$(field merged)" = true ] || no "#$pr has not merged"
  [ "$(field merge)" = "$merge" ] || no "#$pr's merge commit is not ${merge:0:10}"
fi
[ "$(field login)" = "$APP_LOGIN" ] && [ "$(field type)" = Bot ] ||
  no "#$pr was not opened by $APP_LOGIN"
[ "$(field commits)" = 1 ] || no "#$pr has $(field commits) commits, not exactly one"
[ "$(field head)" = "$want" ] || no "#$pr's head is now $(field head | cut -c1-10), not ${want:0:10}"

# --- a throwaway repository (never checked out), with no user or system config
# and no prompts ---
w=$(mktemp -d) || err "no temp dir"
trap 'rm -rf "$w"' EXIT
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES
if [ -n "${GH_TOKEN:-}" ] && [[ "$REMOTE" == https://github.com/* ]]; then
  auth=$(printf 'x-access-token:%s' "$GH_TOKEN" | base64 | tr -d '\n')
  export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=http.https://github.com/.extraheader \
    GIT_CONFIG_VALUE_0="AUTHORIZATION: basic $auth"
fi
g() { git -C "$w/r" -c core.hooksPath=/dev/null -c gc.auto=0 -c maintenance.auto=false "$@"; }
git init -q "$w/r" 2>/dev/null || err "could not make a scratch repository"
if ! { g remote add origin "$REMOTE" && g config remote.origin.promisor true &&
  g config remote.origin.partialclonefilter blob:none; }; then
  err "could not set up the scratch repository"
fi
# fetch <sha>...: each commit and its tree, no history and no blobs. Parents are
# read from the commit objects themselves (`parent` lines), never from history,
# which a shallow fetch cuts. A commit already here is not fetched again.
fetch() {
  g fetch -q --no-tags --no-write-fetch-head --depth=1 --filter=blob:none origin "$@" 2>"$w/fetch.err" ||
    err "could not fetch $(printf '%.10s ' "$@"): $(tail -n 1 "$w/fetch.err")"
}
# parents_of <sha> <file>: the commit object to <file>.commit, its parents to <file>.
parents_of() {
  g cat-file commit "$1" >"$2.commit" 2>/dev/null || err "could not read ${1:0:10}"
  sed -n '1,/^$/p' "$2.commit" | sed -n -E 's/^parent ([0-9a-f]{40})$/\1/p' >"$2"
}
count() { wc -l <"$1" | tr -d ' '; }
fetch "$want"

# --- rule 2: one commit, one parent, one reverted sha that the branch names ---
parents_of "$want" "$w/head"
[ "$(count "$w/head")" = 1 ] || no "${want:0:10} does not have exactly one parent"
p=$(cat "$w/head")
# The message is everything after the header's first blank line.
sed '1,/^$/d' "$w/head.commit" | grep -E '^This reverts commit [0-9a-f]{40}\.$' >"$w/reverts"
[ "$(count "$w/reverts")" = 1 ] ||
  no "${want:0:10}'s message does not name exactly one reverted commit"
s=$(sed -E 's/^This reverts commit ([0-9a-f]{40})\.$/\1/' "$w/reverts")
[ "${s:0:12}" = "$suffix" ] || no "${want:0:10} reverts ${s:0:12}, not the branch's $suffix"

# --- rule 3: S is a merged PR's commit on main ---
merged=$("$GH" api "repos/$REPO/commits/$s/pulls" \
  --jq "[.[] | select(.merged_at != null and .merge_commit_sha == \"$s\" and .base.ref == \"main\") | .number] | first // empty") ||
  err "could not read the PRs of ${s:0:10}"
[[ "$merged" =~ ^[1-9][0-9]*$ ]] || no "${s:0:10} is not the merge commit of a PR merged into main"

# --- rule 4: P on main, S in P's history ---
on() { # <base> <head>: is <base> in <head>'s history?
  local st
  st=$("$GH" api "repos/$REPO/compare/$1...$2?per_page=1" --jq .status) ||
    err "could not compare ${1:0:10} with ${2:0:10}"
  [ "$st" = ahead ] || [ "$st" = identical ]
}
on "$p" main || no "${want:0:10}'s parent ${p:0:10} is not on main"
on "$s" "$p" || no "${s:0:10} is not in the history of ${p:0:10}"

# --- rule 5: reverting S on P gives exactly H's tree ---
fetch "$p" "$s"
parents_of "$s" "$w/reverted"
[ "$(count "$w/reverted")" = 1 ] || no "${s:0:10} does not have exactly one parent"
sp=$(cat "$w/reverted")
fetch "$sp"
headtree=$(g rev-parse "$want^{tree}" 2>/dev/null) || err "could not read ${want:0:10}'s tree"
g merge-tree --write-tree --no-messages --merge-base="$s" "$p" "$sp" >"$w/merge" 2>"$w/merge.err"
case $? in
  0) ;;
  1) no "reverting ${s:0:10} on ${p:0:10} conflicts" ;;
  *) err "could not revert ${s:0:10} on ${p:0:10}: $(tail -n 1 "$w/merge.err")" ;;
esac
tree=$(head -n 1 "$w/merge")
[[ "$tree" =~ ^[0-9a-f]{40}$ ]] || err "could not revert ${s:0:10} on ${p:0:10}"
[ "$tree" = "$headtree" ] ||
  no "${want:0:10} is not exactly the revert of ${s:0:10} on ${p:0:10} (its tree differs)"

if [ -z "$merge" ]; then
  echo "exact-revert $s pr=$merged head=$want"
  exit 0
fi

# --- rule 6: the merge commit M on main, one parent, S in its history ---
on "$merge" main || no "#$pr's merge commit ${merge:0:10} is not on main"
fetch "$merge"
parents_of "$merge" "$w/merge-parents"
[ "$(count "$w/merge-parents")" = 1 ] || no "${merge:0:10} does not have exactly one parent"
mp=$(cat "$w/merge-parents")
on "$s" "$mp" || no "${s:0:10} is not in the history of ${mp:0:10}"
fetch "$mp"

# --- rule 7: M is exactly the revert of S on M^, and its change is S's inverse ---
mtree=$(g rev-parse "$merge^{tree}" 2>/dev/null) || err "could not read ${merge:0:10}'s tree"
g merge-tree --write-tree --no-messages --merge-base="$s" "$mp" "$sp" >"$w/merge-m" 2>"$w/merge.err"
case $? in
  0) ;;
  1) no "reverting ${s:0:10} on ${mp:0:10} conflicts" ;;
  *) err "could not revert ${s:0:10} on ${mp:0:10}: $(tail -n 1 "$w/merge.err")" ;;
esac
tree=$(head -n 1 "$w/merge-m")
[[ "$tree" =~ ^[0-9a-f]{40}$ ]] || err "could not revert ${s:0:10} on ${mp:0:10}"
[ "$tree" = "$mtree" ] ||
  no "${merge:0:10} is not exactly the revert of ${s:0:10} on ${mp:0:10} (its tree differs)"
# change <from> <to> <file>: the diff, no context, with each hunk's line numbers
# and each file's blob ids dropped (they move as main moves; the lines may not).
change() {
  g diff --no-color --no-ext-diff --no-textconv --no-renames -U0 "$1" "$2" >"$3.raw" 2>"$w/diff.err" ||
    err "could not diff ${1:0:10} and ${2:0:10}: $(tail -n 1 "$w/diff.err")"
  sed -E -e '/^index [0-9a-f]+\.\.[0-9a-f]+( [0-7]+)?$/d' -e 's/^@@ -[0-9,]+ \+[0-9,]+ @@.*$/@@/' "$3.raw" >"$3" ||
    err "could not read the diff of ${1:0:10} and ${2:0:10}"
}
change "$s" "$sp" "$w/inverse"
change "$mp" "$merge" "$w/merged"
cmp -s "$w/inverse" "$w/merged" ||
  no "${merge:0:10}'s change is not line for line the inverse of ${s:0:10}'s"

echo "exact-revert $s pr=$merged head=$want merge=$merge"
