#!/usr/bin/env bash
# Fixture suite for scripts/after-merge-alert.sh (DOR-5121). A stubbed `gh`
# (GH=...) answers reads from fixture files, applies the script's own --jq
# filter, and logs every call, so writes can be asserted. Needs bash and jq.
#
#   bash scripts/test-after-merge-alert.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SCRIPT=$repo_root/scripts/after-merge-alert.sh
tmp=$(mktemp -d -t after-merge-alert-test.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
fx=$tmp/fx
mkdir -p "$fx"
pass=0
fail=0

# Reads map to fixture files; writes are logged and answer {"number": 900}.
# FAIL_ON=<substring> fails any call whose arguments contain it.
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
for ((i = 0; i < ${#args[@]}; i++)); do
  [ "${args[$i]}" = --jq ] && filter=${args[$((i + 1))]}
done
# Writes change the fixtures the way GitHub would, so a later run reads them:
# opening an issue appends it to $FX/issues (numbered from 900), and a PATCH
# with a body replaces that issue's body.
if [[ "$*" == *"--method"* ]]; then
  method= path= title= body= have_body=
  for ((i = 0; i < ${#args[@]}; i++)); do
    case "${args[$i]}" in
      --method) method=${args[$((i + 1))]} ;;
      repos/*) [ -n "$path" ] || path=${args[$i]} ;;
      -f)
        v=${args[$((i + 1))]}
        case "$v" in
          title=*) title=${v#title=} ;;
          body=*) body=${v#body=}; have_body=1 ;;
        esac
        ;;
    esac
  done
  num=900
  if [ "$method" = POST ] && [[ "$path" =~ ^repos/[^/]+/[^/]+/issues$ ]] && [ -f "$FX/issues" ]; then
    num=$((900 + $(jq '[.[] | select(.number >= 900)] | length' "$FX/issues")))
    jq --argjson n "$num" --arg t "$title" --arg b "$body" '. + [{number: $n, title: $t, body: $b}]' \
      "$FX/issues" >"$FX/issues.new" && mv "$FX/issues.new" "$FX/issues"
  elif [ "$method" = PATCH ] && [[ "$path" =~ /issues/([0-9]+)$ ]] && [ -n "$have_body" ]; then
    jq --argjson n "${BASH_REMATCH[1]}" --arg b "$body" 'map(if .number == $n then .body = $b else . end)' \
      "$FX/issues" >"$FX/issues.new" && mv "$FX/issues.new" "$FX/issues"
  fi
  echo "{\"number\":$num}" | gh_jq "$filter"
  exit 0
fi
case "$*" in
  *"/actions/jobs/"*"/logs"*)
    id=$(sed -n 's#.*/actions/jobs/\([0-9]*\)/logs.*#\1#p' <<<"$*")
    [ -f "$FX/log-$id" ] || { echo 'gh: Not Found (HTTP 404)' >&2; exit 1; }
    # The real gh refuses a response with terminal escapes without this flag.
    if [[ " $* " != *" --allow-escape-sequences "* ]] && grep -q $'\x1b' "$FX/log-$id"; then
      echo 'the response contains terminal escape sequences; pass --allow-escape-sequences to output it anyway' >&2
      exit 1
    fi
    cat "$FX/log-$id"
    exit 0
    ;;
  *"/actions/runs/77 "*|*"/actions/runs/77") f=run ;;
  *"/actions/workflows/"*) f=wfruns ;;
  *"/compare/"*) f=compare ;;
  *"/commits/"*"/pulls"*)
    c=$(sed -n 's#.*/commits/\([0-9a-f]*\)/pulls.*#\1#p' <<<"$*")
    if [ -f "$FX/pulls-$c" ]; then f=pulls-$c; else f=pulls; fi
    ;;
  *"/actions/runs/"*"/jobs"*) f=jobs ;;
  *"/issues/"*"/comments"*) f=comments ;;
  *"/issues?"*) f=issues ;;
  *"/labels/"*) f=label ;;
  *) echo "stub gh: unexpected $*" >&2; exit 1 ;;
esac
[ -f "$FX/$f" ] || exit 1
gh_jq "$filter" "$FX/$f"
EOF
chmod +x "$tmp/gh"
export GH="$tmp/gh" GH_LOG="$tmp/gh.log" REPO=made-up/repo FX=$fx

S=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
URL=https://example.invalid/run/77
reset() {
  echo '[{"number":12,"merged_at":"2026-11-23T10:00:00Z","user":{"login":"dev1"}}]' >"$fx/pulls"
  echo '{"jobs":[{"id":1,"name":"Unit tests","conclusion":"failure"},{"id":2,"name":"Lint","conclusion":"success"}]}' >"$fx/jobs"
  rm -f "$fx"/log-*
  echo '[]' >"$fx/comments"
  echo '[]' >"$fx/issues"
  echo '{"name":"after-merge-failure"}' >"$fx/label"
}
out=""
rc=0
run() {
  : >"$GH_LOG"
  out=$("$SCRIPT" "$@" 2>&1)
  rc=$?
}
check() {
  if [ "$2" = "$3" ]; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    printf 'FAIL  %s\n        expected: %s\n        actual:   %s\n        output:   %s\n' "$1" "$2" "$3" "$out" >&2
  fi
}
has() { grep -qF -- "$2" <<<"$1" && echo yes || echo no; }
log() { cat "$GH_LOG"; }
count() { grep -cF -- "$1" "$GH_LOG"; }

reset
run failed 77 $S scripts-test $URL
check 'a failure exits 0' 0 "$rc"
check 'it comments on the merged PR' yes "$(has "$(log)" 'api --method POST repos/made-up/repo/issues/12/comments')"
check 'the comment names the author' yes "$(has "$(log)" '@dev1')"
check 'the comment carries the run marker' yes "$(has "$(log)" '<!-- after-merge-alert run=77 -->')"
check 'the comment names the failed job only' no "$(has "$(log)" 'Lint')"
check 'it opens one group issue' 1 "$(count 'repos/made-up/repo/issues -f title=')"
check 'titled by workflow and job' yes "$(has "$(log)" 'title=After merge: scripts-test / Unit tests fails on main')"
check 'assigned to the author' yes "$(has "$(log)" 'assignees[]=dev1')"
check 'labelled' yes "$(has "$(log)" 'labels[]=after-merge-failure')"

reset
printf '%s\n' '[{"id":5,"user":{"login":"github-actions[bot]"},"body":"<!-- after-merge-alert run=77 --> old"}]' >"$fx/comments"
run failed 77 $S scripts-test $URL
check 'a re-run of the alert does not comment twice' 0 "$(count 'issues/12/comments -f body')"

reset
# DOR-5648 step 2: issues are found by key, not title. An issue from before
# the key (same title, no marker) is left alone; the keyed issue opens.
echo '[{"number":40,"title":"After merge: scripts-test / Unit tests fails on main"}]' >"$fx/issues"
run failed 77 $S scripts-test $URL
check 'a pre-key issue with the same title is not commented on' no "$(has "$(log)" 'issues/40')"
check 'and the keyed issue opens' 1 "$(count 'repos/made-up/repo/issues -f title=')"

reset
echo '[{"number":41,"title":"After merge: scripts-test / Unit tests fails on main","pull_request":{}}]' >"$fx/issues"
run failed 77 $S scripts-test $URL
check 'a PR with the same title is not a group issue' 1 "$(count 'repos/made-up/repo/issues -f title=')"

reset
echo '{"jobs":[{"name":"A","conclusion":"failure"},{"name":"B","conclusion":"timed_out"}]}' >"$fx/jobs"
run failed 77 $S scripts-test $URL
check 'each failed job is its own group' 2 "$(count 'repos/made-up/repo/issues -f title=')"

reset
echo '{"jobs":[]}' >"$fx/jobs"
run failed 77 $S scripts-test $URL
# DOR-5648 step 2 (plan item 6): a run with no failed job files nothing.
check 'no failed job: exits 0' 0 "$rc"
check 'no failed job: nothing is written' 0 "$(count '--method')"
check 'and it says why' yes "$(has "$out" 'no failed or timed-out job')"

reset
echo '[]' >"$fx/pulls"
run failed 77 $S scripts-test $URL
check 'no merged PR: still exits 0' 0 "$rc"
check 'no merged PR: no PR comment' 0 "$(count 'comments -f body')"
check 'no merged PR: the issue still opens' 1 "$(count 'repos/made-up/repo/issues -f title=')"
check 'no merged PR: no assignee' no "$(has "$(log)" 'assignees')"

reset
echo '[{"number":12,"merged_at":"2026-11-23T10:00:00Z","user":{"login":"dependabot[bot]"}}]' >"$fx/pulls"
run failed 77 $S scripts-test $URL
check 'a bot author is not assigned' no "$(has "$(log)" 'assignees')"

reset
FAIL_ON='assignees' run failed 77 $S scripts-test $URL
check 'an unassignable author still gets the issue' 0 "$rc"
check 'retried without the assignee' yes "$(has "$(log)" 'labels[]=after-merge-failure --jq .number')"

reset
FAIL_ON='/pulls' run failed 77 $S scripts-test $URL
check 'an unreadable PR lookup is exit 2' 2 "$rc"

reset
run failed 77 abc scripts-test $URL
check 'a bad sha is a usage error' 2 "$rc"
run failed x $S scripts-test $URL
check 'a bad run id is a usage error' 2 "$rc"
run
check 'no arguments is a usage error' 2 "$rc"

reset
echo '[{"number":40,"title":"After merge: scripts-test / Unit tests fails on main"},{"number":42,"title":"After merge: db-check / db fails on main"}]' >"$fx/issues"
run passed scripts-test $URL
check 'green again closes that workflow s groups' yes "$(has "$(log)" 'api --method PATCH repos/made-up/repo/issues/40 -f state=closed')"
check 'and leaves other workflows open' no "$(has "$(log)" 'issues/42')"

reset
run passed scripts-test $URL
check 'green with nothing open is quiet' 0 "$rc"
check 'and writes nothing' 0 "$(count '--method')"


# --- ROLLING=1: a run that covers several merges (DOR-5130) ---
P1=1111111111111111111111111111111111111111
P2=2222222222222222222222222222222222222222
rolling() {
  reset
  echo '{"workflow_id":9,"created_at":"2026-11-24T05:00:00Z"}' >"$fx/run"
  echo "{\"workflow_runs\":[{\"id\":70,\"head_sha\":\"$P1\",\"created_at\":\"2026-11-24T04:00:00Z\"},{\"id\":77,\"head_sha\":\"$S\",\"created_at\":\"2026-11-24T05:00:00Z\"}]}" >"$fx/wfruns"
}
rolling
echo "{\"commits\":[{\"sha\":\"$P2\"},{\"sha\":\"$S\"}]}" >"$fx/compare"
echo '[{"number":30,"merged_at":"2026-11-24T04:30:00Z","user":{"login":"dev2"}}]' >"$fx/pulls-$P2"
ROLLING=1 run failed 77 $S browser-test $URL
check 'a rolling run over two merges exits 0' 0 "$rc"
check 'it comments on neither PR' 0 "$(count 'comments -f body=<!--')"
check 'the issue names both merges' yes "$(has "$(log)" '#12 (dev1), #30 (dev2)')"
check 'and the range' yes "$(has "$(log)" "${P1:0:7}..${S:0:7}")"
check 'it assigns nobody' no "$(has "$(log)" 'assignees')"
check 'it diffs from the previous push run' yes "$(has "$(log)" "compare/$P1...$S")"

rolling
echo "{\"commits\":[{\"sha\":\"$S\"}]}" >"$fx/compare"
ROLLING=1 run failed 77 $S browser-test $URL
check 'a rolling run over one merge comments on that PR' yes "$(has "$(log)" 'issues/12/comments -f body=<!--')"
check 'and assigns its author' yes "$(has "$(log)" 'assignees[]=dev1')"

rolling
echo '{"workflow_runs":[]}' >"$fx/wfruns"
ROLLING=1 run failed 77 $S browser-test $URL
check 'no previous run: exits 0' 0 "$rc"
check 'no previous run: blames nobody' 0 "$(count 'comments -f body=<!--')"
check 'and says so in the issue' yes "$(has "$(log)" 'Could not list the merges')"

reset
run failed 77 $S scripts-test $URL
check 'without ROLLING nothing reads the range' no "$(has "$(log)" '/compare/')"

# --- blame / note: a rolling failure bisected (DOR-5122) ---
reset
echo '[{"number":40,"title":"After merge: browser-test / browser-shard (3/6) fails on main"},{"number":42,"title":"After merge: db-check / db fails on main"}]' >"$fx/issues"
run blame 77 $S browser-test $URL
check 'blame exits 0' 0 "$rc"
check 'it comments on the culprit PR' yes "$(has "$(log)" 'api --method POST repos/made-up/repo/issues/12/comments')"
# shellcheck disable=SC2016 # the backticks are the comment's Markdown
check 'naming its author' yes "$(has "$(log)" '@dev1 `browser-test` failed on main in a rolling run')"
check 'with one marker per culprit' yes "$(has "$(log)" "<!-- after-merge-alert bisect=$S -->")"
# DOR-5648 step 2: the group gets a Culprit line in its body, not a comment.
check 'it edits the workflow s group' yes "$(has "$(log)" 'api --method PATCH repos/made-up/repo/issues/40 -f body=')"
check 'with the Culprit line' yes "$(has "$(log)" "Culprit: #12 by @dev1 (bisect of run $URL)")"
check 'and no comment on the group' no "$(has "$(log)" 'issues/40/comments')"
check 'and assigns the author there' yes "$(has "$(log)" 'issues/40/assignees -f assignees[]=dev1')"
check 'other workflows groups are untouched' no "$(has "$(log)" 'issues/42')"

reset
echo '[{"number":40,"title":"After merge: browser-test / browser-shard (3/6) fails on main"}]' >"$fx/issues"
printf '%s\n' "[{\"id\":5,\"user\":{\"login\":\"github-actions[bot]\"},\"body\":\"<!-- after-merge-alert bisect=$S -->\\nold\"}]" >"$fx/comments"
run blame 77 $S browser-test $URL
check 'a second blame of the same merge says nothing' 0 "$(count 'comments -f body')"

reset
echo '[]' >"$fx/pulls"
run blame 77 $S browser-test $URL
check 'no merged PR behind the culprit: exit 2' 2 "$rc"
run blame 77 abc browser-test $URL
check 'blame: a bad sha is a usage error' 2 "$rc"

reset
echo '[{"number":40,"title":"After merge: browser-test / first-run fails on main"}]' >"$fx/issues"
run note 77 browser-test $URL 'Bisect stopped without naming a merge (flaky).'
check 'note exits 0' 0 "$rc"
# DOR-5648 step 2: the note is a Bisect line edited into the body.
check 'note edits the group' yes "$(has "$(log)" 'api --method PATCH repos/made-up/repo/issues/40 -f body=')"
check 'with a Bisect line' yes "$(has "$(log)" 'Bisect: Bisect stopped without naming a merge')"
check 'note comments nowhere' 0 "$(count 'comments -f body')"
check 'with the reason' yes "$(has "$(log)" '(flaky)')"
check 'note blames nobody' no "$(has "$(log)" 'issues/12')"
run note 77 browser-test $URL 'Bisect stopped without naming a merge (flaky).'
check 'the same note again edits nothing' 0 "$(count '--method')"
reset
run note 77 browser-test $URL 'nothing open'
check 'note with no open group is quiet' 0 "$(count '--method')"
run note 77 browser-test $URL
check 'note: missing text is a usage error' 2 "$rc"

# --- outside: the merge before the suspect fails now too (Jan 1) ---
reset
echo '[{"number":40,"title":"After merge: browser-test / first-run fails on main"}]' >"$fx/issues"
run outside 77 $S browser-test $URL
check 'outside exits 0' 0 "$rc"
check 'outside edits the Bisect line' yes "$(has "$(log)" 'Bisect: No merge can be blamed, so nothing is reverted')"
check 'outside names the commit that passed before' yes "$(has "$(log)" "${S:0:7}, the merge before the suspect, passed earlier and fails now")"
check 'outside comments once on the issue' 1 "$(count 'issues/40/comments -f body')"
check 'outside marks the comment by run' yes "$(has "$(log)" '<!-- after-merge-alert outside=77 -->')"
check 'outside comments on no PR' no "$(has "$(log)" 'issues/12')"
printf '%s\n' '[{"id":5,"user":{"login":"github-actions[bot]"},"body":"<!-- after-merge-alert outside=77 -->\nold"}]' >"$fx/comments"
run outside 77 $S browser-test $URL
check 'outside again for the same run comments nowhere' 0 "$(count 'comments -f body')"
printf '%s\n' '[{"id":5,"user":{"login":"dev2"},"body":"<!-- after-merge-alert outside=77 --> old"}]' >"$fx/comments"
run outside 77 $S browser-test $URL
check 'outside: its own comment is what counts' 1 "$(count 'issues/40/comments -f body')"
reset
run outside 77 $S browser-test $URL
check 'outside with no open issue is quiet' 0 "$(count '--method')"
run outside 77 abc browser-test $URL
check 'outside: a bad sha is a usage error' 2 "$rc"

# --- once per run, by its own comment ---
reset
printf '%s\n' '[{"id":5,"user":{"login":"dev2"},"body":"<!-- after-merge-alert run=77 --> old"}]' >"$fx/comments"
run failed 77 $S scripts-test $URL
check 'failed: its own comment is what counts' 1 "$(count 'issues/12/comments -f body')"

# --- superseded: a re-run of an older commit does not speak for main ---
echo '{"workflow_id":5}' >"$fx/run"
echo '{"workflow_runs":[{"id":77,"created_at":"2026-11-23T10:00:00Z"},{"id":78,"created_at":"2026-11-23T11:00:00Z"}]}' >"$fx/wfruns"
run superseded 77
check 'superseded: a newer push run exists' 'yes 0' "$out $rc"
echo '{"workflow_runs":[{"id":77,"created_at":"2026-11-23T10:00:00Z"},{"id":76,"created_at":"2026-11-23T09:00:00Z"}]}' >"$fx/wfruns"
run superseded 77
check 'superseded: this is the newest' 'no 0' "$out $rc"
check 'superseded writes nothing' 0 "$(count '--method')"
rm "$fx/wfruns"
run superseded 77
check 'superseded: unreadable runs are exit 2' 2 "$rc"
run superseded x
check 'superseded: a bad run id is a usage error' 2 "$rc"
alert_wf=$repo_root/.github/workflows/ci-after-merge-alert.yml
check 'the workflow asks before it alerts on a re-run' yes "$(grep -qF 'after-merge-alert.sh superseded "$RUN_ID"' "$alert_wf" && echo yes || echo no)"

# --- DOR-5648 step 2: one issue per failure key, repeats edit it in place ---
# A Vitest failure log for job <id>: test file <1>, title <2>.
vlog() {
  printf '%s\n' "##[group]Run pnpm vitest" "##[endgroup]" " FAIL  $1 > $2" 'Error: boom secret-ish 4242' \
    '##[error]Process completed with exit code 1.' >"$fx/log-$3"
}
body900() { jq -r '.[] | select(.number == 900) | .body' "$fx/issues"; }
reset
vlog src/a.test.ts connects 1
opened=0 issue_comments=0 pr_comments=0 patches=0
for r in 101 102 103 104 105; do
  run failed $r $S scripts-test "https://example.invalid/run/$r"
  opened=$((opened + $(count 'repos/made-up/repo/issues -f title=')))
  issue_comments=$((issue_comments + $(count 'issues/900/comments')))
  pr_comments=$((pr_comments + $(count 'issues/12/comments -f body')))
  patches=$((patches + $(count 'PATCH repos/made-up/repo/issues/900 -f body=')))
done
check '5 hits of one key: exactly 1 issue' 1 "$opened"
check '5 hits of one key: its body says Hits: 5' 'Hits: 5' "$(body900 | grep '^Hits:')"
check '5 hits of one key: 0 comments on the issue' 0 "$issue_comments"
check '5 hits of one key: 4 in-place edits' 4 "$patches"
check '5 hits of one key: the PR is told once, by the run that opened it' 1 "$pr_comments"
check 'the issue carries the key marker' yes "$(has "$(body900)" '<!-- ci-failure-key v1 k=')"
# shellcheck disable=SC2016 # the backticks are the body's Markdown
check 'and the test id' yes "$(has "$(body900)" 'Test: `src/a.test.ts > connects`')"
check 'and the first run' yes "$(has "$(body900)" 'First: aaaaaaa after #12 at ')"
check 'and the last run' yes "$(has "$(body900)" 'run https://example.invalid/run/105')"
check 'never the error line' no "$(has "$(body900)" 'boom')"
check 'a test key has no Class line' no "$(has "$(body900)" 'Class:')"

run failed 105 $S scripts-test "https://example.invalid/run/105"
check 're-running the same run: Hits unchanged' 'Hits: 5' "$(body900 | grep '^Hits:')"
check 're-running the same run: writes nothing' 0 "$(count '--method')"

echo '[{"number":13,"merged_at":"2026-11-23T11:00:00Z","user":{"login":"dev3"}}]' >"$fx/pulls"
run failed 106 $S scripts-test "https://example.invalid/run/106"
check 'an open key after a new single-PR merge: no comment to that PR' 0 "$(count 'issues/13/comments')"
check 'it says why' yes "$(has "$out" 'already open before #13 merged')"
check 'and the Last line names the new merge' yes "$(has "$(body900)" 'after #13 at ')"
check 'and Hits: 6' 'Hits: 6' "$(body900 | grep '^Hits:')"

vlog src/a.test.ts disconnects 1
run failed 107 $S scripts-test "https://example.invalid/run/107"
check 'a different test on the same job: a second issue' 1 "$(count 'repos/made-up/repo/issues -f title=')"
check 'a brand-new key on a single-PR merge: the PR comment' 1 "$(count 'issues/13/comments -f body')"
check 'the old key is untouched' 'Hits: 6' "$(body900 | grep '^Hits:')"

# A new key next to an open one: the PR comment names only the new job.
reset
echo '{"jobs":[{"id":1,"name":"Unit tests","conclusion":"failure"},{"id":2,"name":"Lint","conclusion":"failure"}]}' >"$fx/jobs"
vlog src/a.test.ts connects 1
vlog src/l.test.ts lints 2
run failed 201 $S scripts-test "https://example.invalid/run/201"
jq 'map(select(.title | contains("/ Lint ") | not))' "$fx/issues" >"$fx/i2" # the Lint issue is gone: its next hit is new
mv "$fx/i2" "$fx/issues"
echo '[{"number":14,"merged_at":"2026-11-23T12:00:00Z","user":{"login":"dev4"}}]' >"$fx/pulls"
run failed 202 $S scripts-test "https://example.invalid/run/202"
check 'one open key and one new: the PR comment goes out' 1 "$(count 'issues/14/comments -f body')"
check 'naming the new job' yes "$(has "$(log)" 'Failed: Lint.')"

reset
printf '%s\n' '##[group]Run pnpm test' '##[endgroup]' 'The operation was canceled.' >"$fx/log-1"
run failed 77 $S scripts-test $URL
check 'a cancelled job exits 0' 0 "$rc"
check 'a cancelled job: no issue, no comment' 0 "$(count '--method')"
check 'and it says why' yes "$(has "$out" 'was cancelled, not failed')"

echo '{"jobs":[{"id":1,"name":"Unit tests","conclusion":"timed_out"}]}' >"$fx/jobs"
run failed 77 $S scripts-test $URL
check 'the same log from a job that timed out: files' 1 "$(count 'repos/made-up/repo/issues -f title=')"

reset
echo '{"jobs":[{"id":1,"name":"Scripts-Test","conclusion":"failure"},{"id":2,"name":"Unit tests","conclusion":"failure"}]}' >"$fx/jobs"
vlog src/a.test.ts connects 2
run failed 77 $S scripts-test $URL
check 'summary job + one failing sibling: 1 issue' 1 "$(count 'repos/made-up/repo/issues -f title=')"
check 'the sibling s' yes "$(has "$(log)" 'title=After merge: scripts-test / Unit tests fails on main')"
check 'none for the summary job' no "$(has "$(log)" 'title=After merge: scripts-test / Scripts-Test')"
check 'its log is not read' no "$(has "$(log)" 'actions/jobs/1/logs')"

reset
echo '{"jobs":[{"id":1,"name":"scripts-test","conclusion":"failure"}]}' >"$fx/jobs"
run failed 77 $S scripts-test $URL
check 'a summary job failing alone still files' 1 "$(count 'repos/made-up/repo/issues -f title=')"

reset
run failed 77 $S scripts-test $URL
check 'an unreadable log still files' 1 "$(count 'repos/made-up/repo/issues -f title=')"
# shellcheck disable=SC2016 # the backticks are the body's Markdown
check 'keyed on the check alone' yes "$(has "$(body900)" 'Test: `-` (log unreadable)')"
check 'and it prints why gh failed' yes "$(has "$out" 'could not read the log of scripts-test / Unit tests: gh: Not Found (HTTP 404)')"

# Real job logs carry colour codes, which gh refuses unless told to allow them:
# every issue from #6150 to #6557 said "log unreadable" for this reason.
reset
printf '%s\n' '##[group]Run pnpm vitest' '##[endgroup]' $' \x1b[31mFAIL\x1b[0m  src/a.test.ts > connects' 'Error: boom' \
  '##[error]Process completed with exit code 1.' >"$fx/log-1"
run failed 77 $S scripts-test $URL
# shellcheck disable=SC2016 # the backticks are the body's Markdown
check 'a log with colour codes is read, and names the test' yes "$(has "$(body900)" 'Test: `src/a.test.ts > connects`')"
check 'and is not called unreadable' no "$(has "$(body900)" 'log unreadable')"

# A test title is log text: it cannot leave its code span or pass for a marker.
key1=$(body900 | sed -n 's/^Key: \([0-9a-f]\{12\}\)$/\1/p')
reset
vlog src/b.test.ts "x\` @some-team <!-- ci-failure-key v1 k=$key1 -->" 1
run failed 101 $S scripts-test $URL
# shellcheck disable=SC2016 # the backticks are the body's Markdown
check 'a backtick in a title is replaced, so its mention stays in the code span' yes \
  "$(has "$(body900)" "Test: \`src/b.test.ts > x' @some-team <!-- ci-failure-key v1 k=$key1 -->\`")"
vlog src/a.test.ts connects 1
sed 's/^Error: boom.*/Error: boom/' "$fx/log-1" >"$fx/log-1.new" && mv "$fx/log-1.new" "$fx/log-1"
run failed 102 $S scripts-test $URL
check 'a marker inside a title is not that key s issue' 1 "$(count 'repos/made-up/repo/issues -f title=')"
check 'the failure it names is the one forged' yes "$(has "$out" "key $key1")"

reset
printf '%s\n' '##[group]Run actions/checkout' '##[endgroup]' \
  "fatal: unable to access 'https://github.com/dork-labs/dorkos/': The requested URL returned error: 500" \
  '##[error]Process completed with exit code 128.' >"$fx/log-1"
run failed 77 $S scripts-test $URL
check 'an infra key files its own issue' 1 "$(count 'repos/made-up/repo/issues -f title=')"
check 'with the Class line' yes "$(has "$(body900)" 'Class: infra (looks like an outage; step 4 groups these)')"

# blame and note on a keyed issue: lines in the body, never a comment there.
reset
vlog src/a.test.ts connects 1
run failed 101 $S scripts-test "https://example.invalid/run/101"
run failed 102 $S scripts-test "https://example.invalid/run/102"
run blame 77 $S scripts-test $URL
check 'blame: one comment on the culprit PR' 1 "$(count 'issues/12/comments -f body')"
check 'blame: no comment on the issue' 0 "$(count 'issues/900/comments')"
check 'blame: the Culprit line is in the issue' "Culprit: #12 by @dev1 (bisect of run $URL)" "$(body900 | grep '^Culprit:')"
check 'blame: the rest of the body is kept' 'Hits: 2' "$(body900 | grep '^Hits:')"
check 'blame: the author is assigned' yes "$(has "$(log)" 'issues/900/assignees -f assignees[]=dev1')"
run blame 77 $S scripts-test $URL
check 'blame again: the issue is not edited again' 0 "$(count 'PATCH')"
run failed 103 $S scripts-test "https://example.invalid/run/103"
check 'a later hit keeps the Culprit line' "Culprit: #12 by @dev1 (bisect of run $URL)" "$(body900 | grep '^Culprit:')"
check 'and counts on' 'Hits: 3' "$(body900 | grep '^Hits:')"
run note 78 scripts-test $URL 'Bisect stopped without naming a merge (budget).'
check 'note: a Bisect line is edited in' yes "$(has "$(body900)" 'Bisect: Bisect stopped without naming a merge (budget).')"
check 'note: no comment' 0 "$(count 'comments -f body')"
check 'note: the Culprit line is kept' yes "$(has "$(body900)" 'Culprit: #12')"
run note 79 scripts-test $URL 'Bisect stopped without naming a merge (flaky).'
check 'a newer note replaces the Bisect line' 1 "$(body900 | grep -c '^Bisect:')"

echo "after-merge-alert fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
