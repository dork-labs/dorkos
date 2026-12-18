#!/usr/bin/env bash
# Fixture suite for Security's pre-open read marker (Dec 16): the listing and
# its hash (scripts/ci/security-read.sh), signing and verifying it, the
# refusal scope (ci/security/lens-refused-paths), pr-gates accepting it in
# place of the cloud verdict only on a PR the cloud review refuses
# (scripts/pr-gates-check.sh), and scripts/open-pr.sh requiring and embedding
# it. Real git repositories in a temp dir, a stubbed `gh` that answers from
# canned JSON and never reaches GitHub, and real signatures from throwaway
# ed25519 keys made here (never Security's key). Needs bash, git, jq, node
# and ssh-keygen.
#
#   bash scripts/test-security-read.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
READ=$repo_root/scripts/ci/security-read.sh
GATES=$repo_root/scripts/pr-gates-check.sh
OPEN=$repo_root/scripts/open-pr.sh
tmp=$(mktemp -d -t security-read-test.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
pass=0
fail=0

export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=Fixture GIT_AUTHOR_EMAIL=fixture@example.invalid
export GIT_COMMITTER_NAME=Fixture GIT_COMMITTER_EMAIL=fixture@example.invalid
unset GIT_DIR GIT_WORK_TREE LENS_REFUSED_PATHS SECURITY_READ SECURITY_READ_REMOTE GH_TOKEN
export REPO=made-up/repo

out=""
rc=0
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

# --- keys: `key` is Security's, `other` is not --------------------------------
keys=$tmp/keys
mkdir -p "$keys"
ssh-keygen -q -t ed25519 -N '' -C test-security -f "$keys/key" || exit 1
ssh-keygen -q -t ed25519 -N '' -C test-other -f "$keys/other" || exit 1
signers_for() { # <namespaces> <key>
  printf '# a comment\nsecurity@dorkos namespaces="%s" %s\n' "$1" "$(cat "$2.pub")"
}
signers_for dorkos-security-review,dorkos-security-read "$keys/key" >"$keys/ok"
signers_for dorkos-security-review "$keys/key" >"$keys/no-read-ns"

# --- a repository ------------------------------------------------------------
R=$tmp/repo
git init -q -b main "$R"
g() { git -C "$R" "$@"; }
mkdir -p "$R/dir" "$R/.github/workflows" "$R/ci/security"
echo a >"$R/a.txt"
echo 'echo b' >"$R/b.sh"
printf '\000\001\002binary' >"$R/bin.dat"
echo old >"$R/dir/old.txt"
echo review >"$R/.github/workflows/claude-code-review.yml"
echo unrelated >"$R/z.txt"
cp "$keys/ok" "$R/ci/security/allowed_signers"
g add -A && g commit -qm base
BASE0=$(g rev-parse HEAD)

# The topic: modify, chmod, rename, add, delete, binary edit.
g checkout -qb topic
echo a2 >>"$R/a.txt"
chmod +x "$R/b.sh"
g mv dir/old.txt dir/new.txt
echo c >"$R/c.txt"
g rm -q z.txt
printf '\003more' >>"$R/bin.dat"
echo review2 >>"$R/.github/workflows/claude-code-review.yml"
g add -A && g commit -qm topic
TOPIC=$(g rev-parse HEAD)

lst() { (cd "$R" && "$READ" listing "$@"); }
out=$(lst "$BASE0" "$TOPIC")
rc=$?
check 'listing: exit 0' 0 "$rc"
check 'listing: one line per path, a rename as two' 8 "$(wc -l <<<"$out" | tr -d ' ')"
blob() { g rev-parse "$1:$2"; }
Z=0000000000000000000000000000000000000000
check 'listing: a modified file, both blobs' yes \
  "$(has "$out" "100644 100644 $(blob "$BASE0" a.txt) $(blob "$TOPIC" a.txt) a.txt")"
check 'listing: a mode change keeps the blob' yes \
  "$(has "$out" "100644 100755 $(blob "$BASE0" b.sh) $(blob "$TOPIC" b.sh) b.sh")"
check 'listing: a rename is a delete' yes "$(has "$out" "100644 000000 $(blob "$BASE0" dir/old.txt) $Z dir/old.txt")"
check 'listing: ... plus an add' yes "$(has "$out" "000000 100644 $Z $(blob "$TOPIC" dir/new.txt) dir/new.txt")"
check 'listing: an added file' yes "$(has "$out" "000000 100644 $Z $(blob "$TOPIC" c.txt) c.txt")"
check 'listing: a deleted file' yes "$(has "$out" "100644 000000 $(blob "$BASE0" z.txt) $Z z.txt")"
check 'listing: a binary file' yes \
  "$(has "$out" "100644 100644 $(blob "$BASE0" bin.dat) $(blob "$TOPIC" bin.dat) bin.dat")"
check 'listing: sorted by path in byte order' 0 \
  "$(LC_ALL=C sort -c -t ' ' -k5 <<<"$out" 2>/dev/null; echo $?)"
check 'listing: the dotted path sorts first' .github/workflows/claude-code-review.yml "$(head -1 <<<"$out" | cut -d' ' -f5)"
sha256() { if command -v sha256sum >/dev/null; then sha256sum; else shasum -a 256; fi | cut -d' ' -f1; }
SET1=$(printf '%s\n' "$out" | sha256)

# Order independence: the same end tree from commits made in another order.
g checkout -q -b topic-b "$BASE0"
printf '\003more' >>"$R/bin.dat"
echo review2 >>"$R/.github/workflows/claude-code-review.yml"
g rm -q z.txt
g add -A && g commit -qm one
echo c >"$R/c.txt"
g mv dir/old.txt dir/new.txt
g add -A && g commit -qm two
echo a2 >>"$R/a.txt"
chmod +x "$R/b.sh"
g add -A && g commit -qm three
check 'order independence: same tree, other commit order, same listing' \
  "$(lst "$BASE0" "$TOPIC")" "$(lst "$BASE0" "$(g rev-parse HEAD)")"

out=$(lst "$BASE0" "$BASE0" 2>&1)
rc=$?
check 'listing: an empty change is exit 2' 2 "$rc"
out=$(lst "$BASE0" deadbeef 2>&1)
rc=$?
check 'listing: an unknown commit is exit 2' 2 "$rc"

# --- payload, sign and verify, locally ---------------------------------------
# origin/main for the local modes: a bare clone of this repo.
git clone -q --bare "$R" "$tmp/origin.git"
g remote add origin "$tmp/origin.git"
g fetch -q origin
g checkout -q topic
loc() { (cd "$R" && "$READ" "$@"); }

out=$(loc payload 2>&1)
rc=$?
check 'payload: exit 0' 0 "$rc"
check 'payload: the text to sign binds repo, base, scope, set and n' yes \
  "$(has "$out" "dorkos-security-read v1 repo=made-up/repo base=main scope=all set=$SET1 n=8")"
check 'payload: tells Security which diff to read' yes "$(has "$out" "read: git diff $BASE0 $TOPIC")"

loc sign --key "$keys/key" >"$tmp/m.ok" 2>"$tmp/sign.err"
rc=$?
out=$(cat "$tmp/m.ok" "$tmp/sign.err")
check 'sign: exit 0' 0 "$rc"
check 'sign: a fenced block' '```dorkos-security-read' "$(head -1 "$tmp/m.ok")"
check 'sign: the signed line second' "dorkos-security-read v1 repo=made-up/repo base=main scope=all set=$SET1 n=8" "$(sed -n 2p "$tmp/m.ok")"
check 'sign: with the listing' yes "$(grep -qF "000000 100644 $Z $(blob "$TOPIC" c.txt) c.txt" "$tmp/m.ok" && echo yes || echo no)"
out=$(loc sign 2>&1)
rc=$?
check 'sign: needs --key' 2 "$rc"
loc sign --key "$keys/key" --repo other/repo >"$tmp/m.otherrepo" 2>/dev/null
loc sign --key "$keys/key" --base-ref release/v1 >"$tmp/m.otherbase" 2>/dev/null
loc sign --key "$keys/other" >"$tmp/m.other" 2>/dev/null
# A marker signed under the review namespace: the same text, the wrong namespace.
{
  sed -n 1,2p "$tmp/m.ok"
  sed -n 2p "$tmp/m.ok" | tr -d '\n' | ssh-keygen -q -Y sign -f "$keys/key" -n dorkos-security-review
  sed -n '/^files:$/,$p' "$tmp/m.ok"
} >"$tmp/m.wrongns"

vfy() { out=$(loc verify "$@" 2>&1); rc=$?; }
vfy "$tmp/m.ok" --allowed-signers "$keys/ok"
check 'verify: a good marker passes' 0 "$rc"
check 'verify: prints the canonical block' yes "$(has "$out" '```dorkos-security-read')"
vfy "$tmp/m.ok"
check "verify: by default reads origin/main's allowed_signers" 0 "$rc"
vfy "$tmp/m.ok" --allowed-signers "$keys/no-read-ns"
check 'verify: no dorkos-security-read line, no pass' 1 "$rc"
check 'verify: ... and says Security adds the line' yes "$(has "$out" 'has no security@dorkos key for dorkos-security-read yet')"
vfy "$tmp/m.wrongns" --allowed-signers "$keys/ok"
check 'verify: the review namespace is refused' 1 "$rc"
check 'verify: ... as a signature that does not verify' yes "$(has "$out" 'does not verify as security@dorkos in namespace dorkos-security-read')"
vfy "$tmp/m.other" --allowed-signers "$keys/ok"
check 'verify: a signer not in allowed_signers is refused' 1 "$rc"
vfy "$tmp/m.otherrepo" --allowed-signers "$keys/ok"
check 'verify: another repo is refused' 1 "$rc"
check 'verify: ... by name' yes "$(has "$out" 'the marker is for other/repo, not made-up/repo')"
vfy "$tmp/m.otherbase" --allowed-signers "$keys/ok"
check 'verify: another base is refused' 1 "$rc"
sed "2s/n=8/n=9/" "$tmp/m.ok" >"$tmp/m.tampered"
vfy "$tmp/m.tampered" --allowed-signers "$keys/ok"
check 'verify: a tampered signed line is refused' 1 "$rc"
# The unsigned files: copy only names files; editing it changes nothing that counts.
sed "s/ c\.txt$/ cc.txt/" "$tmp/m.ok" >"$tmp/m.files-edited"
vfy "$tmp/m.files-edited" --allowed-signers "$keys/ok"
check 'verify: an edited files: list still verifies (it is not what counts)' 0 "$rc"
check 'verify: ... and the block printed carries the real listing' no "$(has "$out" ' cc.txt')"
cat "$tmp/m.ok" "$tmp/m.ok" >"$tmp/m.twice"
vfy "$tmp/m.twice" --allowed-signers "$keys/ok"
check 'verify: two markers count as none' 1 "$rc"
printf 'no marker here\n' >"$tmp/m.none"
vfy "$tmp/m.none" --allowed-signers "$keys/ok"
check 'verify: no marker' 1 "$rc"
tr -d '\r' <"$tmp/m.ok" | sed 's/$/\r/' >"$tmp/m.crlf"
vfy "$tmp/m.crlf" --allowed-signers "$keys/ok"
check 'verify: CRLF line ends (a body edited on GitHub) still verify' 0 "$rc"

# Rebase onto a main that moved without touching the changed files: the read stands.
g checkout -q main
echo more >"$R/unrelated-on-main.txt"
g add -A && g commit -qm 'main moves'
g push -q origin main
g checkout -q topic
g rebase -q main
g fetch -q origin
vfy "$tmp/m.ok" --allowed-signers "$keys/ok"
check 'rebase with no content change keeps the read' 0 "$rc"

# A content change after the read breaks it and names the file.
echo a3 >>"$R/a.txt"
g commit -qam 'more'
vfy "$tmp/m.ok" --allowed-signers "$keys/ok"
check 'a content change breaks the read' 1 "$rc"
check '... and names the file' yes "$(has "$out" 'a.txt (content changed since Security read it)')"
check '... and only that file' no "$(has "$out" 'c.txt (')"
g reset -q --hard HEAD~1
chmod +x "$R/a.txt"
g commit -qam 'mode'
vfy "$tmp/m.ok" --allowed-signers "$keys/ok"
check 'a mode change breaks the read, by name' yes "$(has "$out" 'a.txt (mode changed since Security read it)')"
g reset -q --hard HEAD~1
echo d >"$R/d.txt"
g add d.txt && g commit -qm 'add d'
vfy "$tmp/m.ok" --allowed-signers "$keys/ok"
check 'a file added to the change breaks the read, by name' yes "$(has "$out" 'd.txt (added to the change since Security read it)')"
g reset -q --hard HEAD~1
# Main changes a file the branch also changes; after the rebase its base side differs.
g checkout -q main
echo onmain >>"$R/a.txt"
g commit -qam 'main edits a.txt'
g push -q origin main
g checkout -q -b topic-conflict topic
g rebase -q -X theirs main 2>/dev/null || { echo "rebase failed" >&2; exit 1; }
g fetch -q origin
vfy "$tmp/m.ok" --allowed-signers "$keys/ok"
check 'main changing a signed file breaks the read' 1 "$rc"
check '... naming the file and why' yes "$(has "$out" 'a.txt (main changed it since Security read it; its base side differs)')"
g checkout -q topic

# --- scope -------------------------------------------------------------------
scope() { printf '%s\n' "$@" | "$READ" scope; }
check 'scope: the review workflow is refused' .github/workflows/claude-code-review.yml \
  "$(scope apps/x.ts .github/workflows/claude-code-review.yml)"
check 'scope: by case-folded name too' .GitHub/Workflows/Claude-Code-Review.yml "$(scope .GitHub/Workflows/Claude-Code-Review.yml)"
check 'scope: claude.yml is reviewed normally' '' "$(scope .github/workflows/claude.yml)"
check 'scope: the review helpers are reviewed normally' '' "$(scope scripts/review-gh.sh ci/security/review-lens.md)"
check 'scope: nothing is nothing' '' "$(scope apps/server/src/x.ts)"
printf '# only comments\n\n' >"$tmp/empty-list"
check 'scope: an empty list matches nothing' '' "$(printf 'a\n' | LENS_REFUSED_PATHS=$tmp/empty-list "$READ" scope)"
out=$(printf 'a\n' | LENS_REFUSED_PATHS=$tmp/missing "$READ" scope 2>&1)
rc=$?
check 'scope: a missing list is exit 2' 2 "$rc"
check 'namespace-allowed: yes with the read line' 0 "$("$READ" namespace-allowed "$keys/ok"; echo $?)"
check 'namespace-allowed: no without it' 1 "$("$READ" namespace-allowed "$keys/no-read-ns"; echo $?)"
printf 'other@x ssh-ed25519 AAAA\n' >"$tmp/s.other"
check 'namespace-allowed: another principal does not count' 1 "$("$READ" namespace-allowed "$tmp/s.other"; echo $?)"

# --- pr-gates ----------------------------------------------------------------
# The PR is `topic` at HEAD in $R; GitHub's answers come from $fx, and the
# change is fetched from $R itself (SECURITY_READ_REMOTE).
HEAD_SHA=$(g rev-parse topic)
MB=$(g merge-base main topic)
g checkout -q main
g branch -q -f topic-pushed topic
fx=$tmp/fx
mkdir -p "$fx"
export SECURITY_READ_REMOTE=$R FX=$fx GH_LOG=$tmp/gh.log ALLOWED_SIGNERS=$keys/ok
cat >"$tmp/gh" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$GH_LOG"
[ "$1" = api ] || { echo "stub gh: unexpected $*" >&2; exit 1; }
url= filter=.
args=("$@")
for ((i = 1; i < ${#args[@]}; i++)); do
  case "${args[$i]}" in
    --jq) filter=${args[$((i + 1))]}; i=$((i + 1)) ;;
    --paginate) ;;
    *) [ -z "$url" ] && url=${args[$i]} ;;
  esac
done
case "$url" in
  */pulls/*/files*) f=files ;;
  */pulls/*) f=pull ;;
  */compare/*) f=compare ;;
  */commits/*/statuses*) f=statuses ;;
  */commits/*/check-runs*) f=checkruns ;;
  */commits/*) f=commit ;;
  */actions/runs*) f=runs ;;
  */issues/*/events*) f=events ;;
  */issues/*/labels*) f=labels ;;
  */issues/*/comments*) f=comments ;;
  *) echo "stub gh: unexpected $url" >&2; exit 1 ;;
esac
[ "${FAKE_FAIL:-}" = "$f" ] && exit 1
if jq -e 'type == "array"' "$FX/$f" >/dev/null; then
  jq -c '.[]' "$FX/$f" | while IFS= read -r item; do
    jq -rc "[.] | ($filter) | if . == null then \"\" else . end" <<<"$item"
  done
  exit 0
fi
jq -rc "($filter) | if . == null then \"\" else . end" "$FX/$f"
EOF
chmod +x "$tmp/gh"
export GH=$tmp/gh

# pr <body-file> [assoc] [head repo]: the PR as GitHub shows it.
pr() {
  jq -n --rawfile body "$1" --arg a "${2:-OWNER}" --arg hr "${3:-made-up/repo}" --arg h "$HEAD_SHA" \
    '{head: {sha: $h, ref: "topic", repo: {full_name: $hr}}, base: {ref: "main", repo: {full_name: "made-up/repo"}},
      body: $body, author_association: $a, user: {login: "made-up-dev"}, title: "ci(review): x", changed_files: 2}' >"$fx/pull"
}
files() { printf '%s\n' "$@" | jq -R '{filename: ., status: "modified", additions: 1, deletions: 0, patch: "@@ -1 +1 @@\n-a\n+b"}' | jq -s . >"$fx/files"; }
reset_pr() {
  { echo 'What changed.'; echo; cat "$tmp/m.ok"; } >"$tmp/body"
  pr "$tmp/body"
  files .github/workflows/claude-code-review.yml a.txt
  jq -n --arg mb "$MB" '{merge_base_commit: {sha: $mb}}' >"$fx/compare"
  echo '[]' >"$fx/statuses"
  echo '[]' >"$fx/comments"
  echo '{"commit":{"committer":{"date":"2026-12-16T10:00:00Z"}}}' >"$fx/commit"
  echo '{"workflow_runs":[{"path":".github/workflows/typecheck.yml","head_branch":"topic","head_repository":{"full_name":"made-up/repo"},"created_at":"2026-12-16T10:01:00Z"}]}' >"$fx/runs"
  echo '{"check_runs":[]}' >"$fx/checkruns"
  echo '[]' >"$fx/events"
  echo '[{"name":"review:deep"}]' >"$fx/labels"
  FAKE_FAIL=
}
# changed_files must match the file list for outside_review's completeness check.
fix_count() { jq --argjson n "$(jq length "$fx/files")" '.changed_files = $n' "$fx/pull" >"$fx/p" && mv "$fx/p" "$fx/pull"; }
gate() { : >"$GH_LOG"; out=$(FAKE_FAIL=${FAKE_FAIL:-} "$GATES" signoff 12 "$HEAD_SHA" 2>&1); rc=$?; }
gate_run() { : >"$GH_LOG"; out=$(FAKE_FAIL=${FAKE_FAIL:-} "$GATES" run 12 2>&1); rc=$?; }

reset_pr
fix_count
gate
check 'pr-gates: in scope, a valid marker passes' 0 "$rc"
check 'pr-gates: ... as the pre-open read' yes "$(has "$out" "SIGNOFF pass: Security's pre-open read covers #12")"
check 'pr-gates: ... after saying the review refuses this PR' yes "$(has "$out" 'The cloud review refuses this PR')"
check 'pr-gates: ... reading the merge base from GitHub' yes "$(grep -q "compare/main...$HEAD_SHA" "$GH_LOG" && echo yes || echo no)"

gate_run
check 'pr-gates run: in scope, a valid marker passes end to end' 0 "$rc"
check 'pr-gates run: says it counts in place of the cloud verdict' yes "$(has "$out" 'counts in place of the cloud verdict')"

reset_pr
echo '[{"filename":".github/workflows/review.yml","previous_filename":".github/workflows/claude-code-review.yml","status":"renamed"}]' >"$fx/files"
fix_count
gate
check 'pr-gates: a rename away from a refused path is in scope (old name)' yes "$(has "$out" 'The cloud review refuses this PR')"

reset_pr
{ echo 'x'; cat "$tmp/m.wrongns"; } >"$tmp/body"
pr "$tmp/body"
fix_count
gate
check 'pr-gates: in scope, wrong namespace fails' 1 "$rc"
check 'pr-gates: ... and says why' yes "$(has "$out" 'does not verify as security@dorkos in namespace dorkos-security-read')"

reset_pr
{ echo 'x'; cat "$tmp/m.other"; } >"$tmp/body"
pr "$tmp/body"
fix_count
gate
check 'pr-gates: a signer not in allowed_signers fails' 1 "$rc"

reset_pr
{ echo 'x'; cat "$tmp/m.tampered"; } >"$tmp/body"
pr "$tmp/body"
fix_count
gate
check 'pr-gates: a tampered payload fails' 1 "$rc"
check 'pr-gates: ... as a different change' yes "$(has "$out" 'Security read a different change')"

reset_pr
fix_count
ALLOWED_SIGNERS=$keys/no-read-ns gate
check "pr-gates: inert until main's allowed_signers has the read line" 1 "$rc"
check 'pr-gates: ... and says so' yes "$(has "$out" 'has no security@dorkos key for dorkos-security-read yet')"

reset_pr
files apps/server/src/x.ts a.txt
fix_count
gate
check 'pr-gates: out of scope, a valid marker is ignored' 1 "$rc"
check 'pr-gates: ... silently: nothing about a pre-open read' no "$(has "$out" 'pre-open read')"
check 'pr-gates: ... and no extra reads' no "$(grep -q 'compare/' "$GH_LOG" && echo yes || echo no)"
echo '[{"context":"security-verdict","state":"success","creator":{"login":"github-actions[bot]"},"created_at":"2026-12-16T10:05:00Z","id":1}]' >"$fx/statuses"
gate
check 'pr-gates: out of scope, the lens verdict still decides' 0 "$rc"
check 'pr-gates: ... as the cloud lens' yes "$(has "$out" 'SIGNOFF pass: the cloud Security lens')"

reset_pr
pr "$tmp/body" OWNER someone/fork
fix_count
gate
check 'pr-gates: a fork PR never counts a marker' 1 "$rc"
check 'pr-gates: ... and says so' yes "$(has "$out" 'never counts for a pull request from another repository')"

reset_pr
pr "$tmp/body" CONTRIBUTOR
fix_count
gate
check 'pr-gates: an author outside the repository never counts a marker' 1 "$rc"
check 'pr-gates: ... and says so' yes "$(has "$out" 'never counts for an author outside the repository (CONTRIBUTOR)')"

reset_pr
echo 'no marker' >"$tmp/body"
pr "$tmp/body"
fix_count
gate
check 'pr-gates: in scope, no marker fails' 1 "$rc"
check 'pr-gates: ... and says how to get one' yes "$(has "$out" 'the PR body has none')"

reset_pr
fix_count
FAKE_FAIL=compare gate
check 'pr-gates: a failed merge-base read fails closed (exit 2)' 2 "$rc"
reset_pr
fix_count
SECURITY_READ_REMOTE=$tmp/nowhere gate
check 'pr-gates: a failed fetch fails closed (exit 2)' 2 "$rc"

# The PR's head content moved after the read: the check names the file.
g checkout -q topic-pushed
echo a4 >>"$R/a.txt"
g commit -qam 'after the read'
HEAD_SHA=$(g rev-parse HEAD)
g checkout -q main
reset_pr
fix_count
gate
check 'pr-gates: a content change after the read fails' 1 "$rc"
check 'pr-gates: ... naming the file' yes "$(has "$out" 'a.txt (content changed since Security read it)')"
HEAD_SHA=$(g rev-parse topic)

wf=$repo_root/.github/workflows/pr-gates.yml
check 'pr-gates.yml sparse-checks-out scripts/ci/security-read.sh' yes \
  "$(grep -qE '^ +scripts/ci/security-read\.sh$' "$wf" && echo yes || echo no)"
check 'pr-gates.yml sparse-checks-out ci/security/lens-refused-paths' yes \
  "$(grep -qE '^ +ci/security/lens-refused-paths$' "$wf" && echo yes || echo no)"

# --- open-pr.sh --------------------------------------------------------------
# A clone of $R with origin = a bare copy; branch `topic` pushed. A stub gh
# records the body; the cap and provenance are stubbed.
unset ALLOWED_SIGNERS SECURITY_READ_REMOTE FX
mkdir -p "$tmp/bin"
cat >"$tmp/bin/gh" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$GH_LOG"
case "$1 $2" in
  "pr create")
    shift 2
    : >"$GH_STATE.labels"
    while [ $# -gt 0 ]; do
      case "$1" in
        --label) printf '%s\n' "$2" >>"$GH_STATE.labels"; shift 2 ;;
        --body-file) cp "$2" "$GH_STATE.body"; shift 2 ;;
        *) shift ;;
      esac
    done
    echo "https://github.com/made-up/repo/pull/42"
    ;;
  "pr comment" | "pr merge") ;;
  "pr view")
    jq -cn --arg head "$(git rev-parse HEAD)" --rawfile l "$GH_STATE.labels" \
      '{headRefOid: $head, labels: [$l | split("\n")[] | select(. != "") | {name: .}]}' ;;
  *) echo "stub gh: unexpected $*" >&2; exit 1 ;;
esac
EOF
printf '#!/usr/bin/env bash\nexit 0\n' >"$tmp/bin/cap"
printf '#!/usr/bin/env bash\necho %q\n' '<!-- agent:provenance {"v":2} -->' >"$tmp/bin/tsx"
chmod +x "$tmp/bin/gh" "$tmp/bin/cap" "$tmp/bin/tsx"
export GH=$tmp/bin/gh OPEN_PR_CAP=$tmp/bin/cap OPEN_PR_TSX=$tmp/bin/tsx GH_STATE=$tmp/gh-state OPEN_PR_DORKOS=
unset DORKOS_AGENT_TOKEN DORKOS_API_URL DORKOS_API_KEY OPEN_PR_BASE OPEN_PR_REMOTE CI

# repo_with <allowed_signers file>: a fresh origin and clone at $W, `topic`
# changing the review workflow and a.txt, pushed.
repo_with() {
  rm -rf "$tmp/o.git" "$tmp/w"
  git init -q --bare -b main "$tmp/o.git"
  git clone -q "$tmp/o.git" "$tmp/w" 2>/dev/null
  W=$tmp/w
  mkdir -p "$W/.github/workflows" "$W/ci/security"
  echo review >"$W/.github/workflows/claude-code-review.yml"
  echo a >"$W/a.txt"
  cp "$1" "$W/ci/security/allowed_signers"
  git -C "$W" add -A && git -C "$W" commit -qm seed && git -C "$W" push -q origin main
  git -C "$W" checkout -qb topic
  echo review2 >>"$W/.github/workflows/claude-code-review.yml"
  echo a2 >>"$W/a.txt"
  git -C "$W" commit -qam 'ci(review): x' && git -C "$W" push -q origin topic 2>/dev/null
}
printf 'What changed and why.\n' >"$tmp/pr-body.md"
op() { : >"$tmp/gh-log"; rm -f "$GH_STATE.body"; out=$(cd "$W" && GH_LOG=$tmp/gh-log "$OPEN" --title 'ci(review): x' --body-file "$tmp/pr-body.md" "$@" 2>&1); rc=$?; }
created() { grep -q '^pr create' "$tmp/gh-log" && echo yes || echo no; }

repo_with "$keys/ok"
(cd "$W" && "$READ" sign --key "$keys/key") >"$tmp/w-marker" 2>/dev/null

op --dry-run
check 'open-pr: a refused-review change without a marker is refused' 1 "$rc"
check 'open-pr: ... telling the author to send Security the diff first' yes "$(has "$out" 'Security reads it before the PR opens')"
op
check 'open-pr: ... and opens nothing' no "$(created)"

op --dry-run --security-read "$tmp/w-marker"
check 'open-pr: with a valid marker it would open' 0 "$rc"
check 'open-pr: ... and says the marker covers it' yes "$(has "$out" 'security-read: the marker covers this change')"
op --security-read "$tmp/w-marker"
check 'open-pr: with a valid marker it opens' 0 "$rc"
check 'open-pr: the body carries the marker' yes "$(grep -q '^dorkos-security-read v1 repo=made-up/repo base=main scope=all ' "$GH_STATE.body" && echo yes || echo no)"
check 'open-pr: the provenance line stays last' '<!-- agent:provenance {"v":2} -->' "$(awk 'NF { l = $0 } END { print l }' "$GH_STATE.body")"
check 'open-pr: the body text comes first' 'What changed and why.' "$(head -1 "$GH_STATE.body")"
check 'open-pr: the body marker verifies as pr-gates reads it' 0 \
  "$(cd "$W" && "$READ" verify "$GH_STATE.body" --allowed-signers "$keys/ok" >/dev/null 2>&1; echo $?)"

{ cat "$tmp/pr-body.md"; echo; echo '<!-- agent:provenance {"v":2} -->'; } >"$tmp/pr-body-signed.md"
: >"$tmp/gh-log"
out=$(cd "$W" && GH_LOG=$tmp/gh-log "$OPEN" --title 'ci(review): x' --body-file "$tmp/pr-body-signed.md" --security-read "$tmp/w-marker" 2>&1)
rc=$?
check 'open-pr: a body already signed keeps its provenance line last' '<!-- agent:provenance {"v":2} -->' "$(awk 'NF { l = $0 } END { print l }' "$GH_STATE.body")"
check 'open-pr: ... with the marker before it' yes "$(grep -q '^dorkos-security-read v1 ' "$GH_STATE.body" && echo yes || echo no)"

{ cat "$tmp/pr-body.md"; cat "$tmp/w-marker"; } >"$tmp/pr-body-marked.md"
out=$(cd "$W" && GH_LOG=$tmp/gh-log "$OPEN" --title 'ci(review): x' --body-file "$tmp/pr-body-marked.md" --dry-run 2>&1)
rc=$?
check 'open-pr: a marker pasted into --body-file is refused' 2 "$rc"

echo a3 >>"$W/a.txt"
git -C "$W" commit -qam 'ci(review): more' && git -C "$W" push -q origin topic 2>/dev/null
op --dry-run --security-read "$tmp/w-marker"
check 'open-pr: a stale marker is refused' 1 "$rc"
check 'open-pr: ... naming the changed file' yes "$(has "$out" 'a.txt (content changed since Security read it)')"

repo_with "$keys/no-read-ns"
op --dry-run
check 'open-pr: before the allowed_signers line lands, it only warns' 0 "$rc"
check 'open-pr: ... saying it is not enforced yet' yes "$(has "$out" 'not enforced')"

repo_with "$keys/ok"
git -C "$W" reset -q --hard main
echo b >"$W/b.txt"
git -C "$W" add b.txt && git -C "$W" commit -qm 'ci: b' && git -C "$W" push -qf origin topic 2>/dev/null
op --dry-run
check 'open-pr: a reviewed change needs no marker' 0 "$rc"
check 'open-pr: ... and says so' yes "$(has "$out" 'security-read: not needed')"
op --security-read "$tmp/w-marker"
check 'open-pr: a marker for a reviewed change is not added' no "$(grep -q '^dorkos-security-read v1 ' "$GH_STATE.body" && echo yes || echo no)"

echo
echo "security-read: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
