#!/usr/bin/env bash
# shellcheck disable=SC2016 # the checks look for literal ${{ }} and $VAR text
# Fixtures for .github/workflows/release-postpub.yml and
# scripts/release/release-postpub.sh: the workflow's shape (triggers, the
# permissions of each job, no secrets, pinned actions, event data only through
# env) read from the YAML; then `due` and `check` run for real against a
# stubbed gh, curl and postpub.sh, and the record step is pulled out of the
# YAML and run against the same stubbed gh. Needs bash, awk and jq.
#
#   bash scripts/test-release-postpub.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
wf=$repo_root/.github/workflows/release-postpub.yml
script=$repo_root/scripts/release/release-postpub.sh
tmp=$(mktemp -d -t release-postpub-test.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
pass=0
fail=0

check() {
  if [ "$2" = "$3" ]; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    printf 'FAIL  %s\n        expected: %s\n        actual:   %s\n' "$1" "$2" "$3" >&2
  fi
}
contains() {
  if [[ "$3" == *"$2"* ]]; then pass=$((pass + 1)); else
    fail=$((fail + 1))
    printf 'FAIL  %s\n        missing: %s\n' "$1" "$2" >&2
  fi
}
yn() { if "$@"; then echo yes; else echo no; fi; }

[ -f "$wf" ] || { echo "release-postpub.yml is missing" >&2; exit 1; }
[ -f "$script" ] || { echo "release-postpub.sh is missing" >&2; exit 1; }

# job <id>: that job's lines, up to the next job.
job() { awk -v j="  $1:" '$0 == j {on = 1; print; next} on && /^  [A-Za-z0-9_-]+:$/ {exit} on' "$wf"; }
# block <key> <indent>: the lines under `<indent><key>:` that are indented deeper.
block() {
  awk -v k="$2$1:" -v n="${#2}" '
    $0 == k {on = 1; next}
    on && /^[[:space:]]*$/ {next}
    on && /^[[:space:]]*#/ {next}
    on { match($0, /^ */); if (RLENGTH <= n) exit; print }'
}
# step_run <name>: the `run: |` body of the step with that name, dedented.
step_run() {
  awk -v want="- name: $1" '
    !on { line = $0; sub(/^ +/, "", line); if (line == want) on = 1; next }
    on && !body && /^ +run: \|$/ { match($0, /^ */); ind = RLENGTH; body = 1; next }
    on && body { if ($0 ~ /^[[:space:]]*$/) {print ""; next}
                 match($0, /^ */); if (RLENGTH <= ind) exit; print substr($0, ind + 3) }' "$wf"
}

# --- name and triggers ---
check 'the file stem is its name' 'release-postpub' "$(sed -n 's/^name: *//p' "$wf")"
check 'four triggers: release, workflow_run, schedule, workflow_dispatch' 'release workflow_run schedule workflow_dispatch' \
  "$(block on '' <"$wf" | grep -E '^  [a-z_]+:' | sed 's/[ :]//g' | paste -sd' ' -)"
check 'release: published only' '    types: [published]' "$(block release '  ' <"$wf")"
wr=$(block workflow_run '  ' <"$wf")
check 'workflow_run follows the five publish workflows' \
  'Release Publish|Desktop Release|Publish Docker Image|Update Homebrew Formula|Publish Community Image' \
  "$(block workflows '    ' <<<"$wr" | sed 's/^ *- //' | paste -sd'|' -)"
check 'workflow_run on completion' '    types: [completed]' "$(grep 'types:' <<<"$wr")"
check "workflow_run only for runs on main or a v* tag" "    branches: [main, 'v*']" "$(grep 'branches:' <<<"$wr")"
names=$(sed -n 's/^name: *//p' "$repo_root"/.github/workflows/*.yml)
for n in 'Release Publish' 'Desktop Release' 'Publish Docker Image' 'Update Homebrew Formula' 'Publish Community Image'; do
  check "a workflow named '$n' exists" yes "$(yn grep -qxF -- "$n" <<<"$names")"
done
check 'the hourly net is off minute 0' "    - cron: '43 * * * *'" "$(block schedule '  ' <"$wf")"
check 'workflow_dispatch takes no inputs' '' "$(block workflow_dispatch '  ' <"$wf")"
check 'no top-level permission' 'permissions: {}' "$(grep '^permissions:' "$wf")"
check 'one group, never cancelled midway' '  group: release-postpub|  cancel-in-progress: false' \
  "$(block concurrency '' <"$wf" | paste -sd'|' -)"
check 'no job sends analytics (top-level env)' "  DO_NOT_TRACK: '1'" "$(block env '' <"$wf" | grep DO_NOT_TRACK)"

# --- jobs and permissions ---
check 'three jobs: due, check and record' 'due check record' \
  "$(block jobs '' <"$wf" | grep -E '^  [A-Za-z0-9_-]+:$' | sed 's/[ :]//g' | paste -sd' ' -)"
check 'due reads contents, issues and the marker artifacts' '      contents: read|      issues: read|      actions: read' \
  "$(job due | block permissions '    ' | paste -sd'|' -)"
check 'check reads contents, actions and attestations, and writes nothing' \
  '      contents: read|      actions: read|      attestations: read' "$(job check | block permissions '    ' | paste -sd'|' -)"
check 'record writes issues and nothing else' '      issues: write' "$(job record | block permissions '    ')"
check 'three permissions blocks, one per job' 3 "$(grep -c '^    permissions:$' "$wf")"
check 'only record can write anything' 1 "$(grep -c ': write$' "$wf")"
check 'record checks out nothing and runs no action' 0 "$(job record | grep -c 'uses:')"
check 'a hand run counts only from main' "    if: github.event_name != 'workflow_dispatch' || github.ref == 'refs/heads/main'" \
  "$(job due | grep '^    if:')"
check 'check runs only when due' "    if: needs.due.outputs.due == 'true'" "$(job check | grep '^    if:')"
check 'record runs after a pass or a fail, even when check went red, or for a lost record' \
  "    if: \${{ always() && (needs.check.outputs.result == 'pass' || needs.check.outputs.result == 'fail' || needs.due.outputs.due == 'record') }}" \
  "$(job record | grep '^    if:')"
check 'due hands on the tag commit and a stored verdict' 'due version issue sha result run_id hash rows' \
  "$(job due | block outputs '    ' | sed 's/:.*//; s/ //g' | paste -sd' ' -)"
contains "record takes a check's verdict, else the one due stored" \
  '      RESULT: ${{ needs.check.outputs.result || needs.due.outputs.result }}' "$(job record)"
contains '... its rows too' '      ROWS: ${{ needs.check.outputs.rows || needs.due.outputs.rows }}' "$(job record)"
contains '... and the tag commit from due' '      SHA: ${{ needs.due.outputs.sha }}' "$(job record)"
contains '... and the run that checked' '      VERDICT_RUN: ${{ needs.due.outputs.run_id }}' "$(job record)"
check 'every job has a time limit' 3 "$(grep -c '^    timeout-minutes:' "$wf")"

# --- secrets, the event payload and actions ---
check 'no secrets anywhere' 0 "$(grep -c 'secrets\.' "$wf")"
check 'no environment' 0 "$(grep -cE '^\s*environment:' "$wf")"
check 'nothing reads the event payload (the version comes from releases/latest)' 0 "$(grep -c 'github\.event\.' "$wf")"
check 'the token is only ever the workflow token' 3 "$(grep -cxE ' +GH_TOKEN: \$\{\{ github\.token \}\}' "$wf")"
check 'GH_TOKEN is set three times' 3 "$(grep -c 'GH_TOKEN:' "$wf")"
uses=$(grep -E '^\s*(- )?uses:' "$wf")
check 'five actions: two checkouts, setup-node and two uploads' 5 "$(grep -c . <<<"$uses")"
check 'every action is pinned by full SHA with a version comment' 0 \
  "$(grep -cvE 'uses: [a-z0-9-]+/[a-z0-9/_.-]+@[0-9a-f]{40} # v[0-9]' <<<"$uses")"
check "both checkouts are main's, without stored credentials" '2 2' \
  "$(grep -cxF '          ref: main' "$wf") $(grep -cxF '          persist-credentials: false' "$wf")"
check 'check sets up Node 24' yes "$(yn grep -qxF "          node-version: '24'" <<<"$(job check)")"
runs=$(awk '/^ +run: \|$/ {match($0, /^ */); ind = RLENGTH; on = 1; next}
  on { if ($0 !~ /^[[:space:]]*$/) { match($0, /^ */); if (RLENGTH <= ind) on = 0 } }
  on {print} /^ +(- )?run: [^|]/ {print}' "$wf")
check 'no ${{ }} inside any run' 0 "$(grep -c '\${{' <<<"$runs")"
check 'due runs the script' '        run: bash scripts/release/release-postpub.sh due' "$(job due | grep 'run:')"
contains 'check runs postpub through the script, out under RUNNER_TEMP' \
  'run: bash scripts/release/release-postpub.sh check "$VERSION" "$RUNNER_TEMP/postpub"' "$(job check)"
upload=$(awk '/name: Upload the summary/ {on = 1} on && /^      - / && seen {exit} on {seen = 1; print}' <<<"$(job check)")
contains 'the upload runs even after a failure' '        if: always()' "$upload"
contains 'the upload is the --out folder' '          path: ${{ runner.temp }}/postpub/' "$upload"
marker=$(awk '/name: Upload the verdict marker/ {on = 1} on && /^      - / && seen {exit} on {seen = 1; print}' <<<"$(job check)")
contains 'the verdict marker uploads after a pass or a fail only' \
  "        if: steps.check.outputs.result == 'pass' || steps.check.outputs.result == 'fail'" "$marker"
contains '... named for the version and the result, as due looks it up' \
  '          name: release-postpub-v${{ env.VERSION }}-${{ steps.check.outputs.result }}' "$marker"
contains '... replacing an earlier attempt of the same run' '          overwrite: true' "$marker"
contains 'the evidence artifact never takes a marker name' \
  '          name: release-postpub-evidence-v${{ env.VERSION }}-${{ github.run_id }}-${{ github.run_attempt }}' "$upload"
contains 'due is told the event, which decides the FAIL re-check' '          EVENT: ${{ github.event_name }}' "$(job due)"
contains 'a queued run that a newer one replaced shows as cancelled, by design' 'shows as cancelled: by design' \
  "$(awk '/^# One check at a time/ {on = 1} on && /^concurrency:/ {exit} on' "$wf")"
contains 'a failed row turns the run red' "        if: steps.check.outputs.result == 'fail'" "$(job check)"

# --- stubs ---
mkdir -p "$tmp/bin" "$tmp/fx"
cat >"$tmp/bin/gh" <<'EOF'
#!/usr/bin/env bash
all="$*"
printf '%s\n' "${all//$'\n'/ }" >>"$GH_LOG"
filter=.
args=("$@")
for ((i = 0; i < ${#args[@]}; i++)); do
  [ "${args[$i]}" = --jq ] && filter=${args[$((i + 1))]}
  [ "${args[$i]}" = -f ] && printf '%s\n' "${args[$((i + 1))]}" >>"$FX/posted"
done
case "$*" in
  *"/actions/artifacts/"*"/zip"*)
    id=${all#*artifacts/}
    id=${id%%/*}
    [ -f "$FX/zip-$id.zip" ] || exit 1
    cat "$FX/zip-$id.zip"
    exit 0
    ;;
  *"/git/ref/tags/"*) f=ref ;;
  *"/git/tags/"*) f="tagobj-${all##*/git/tags/}" f=${f%% *} ;;
  *"/actions/artifacts?name="*)
    [ -f "$FX/artifacts-broken" ] && exit 1
    name=${all#*artifacts?name=}
    name=${name%%&*}
    if [ -f "$FX/art-$name" ]; then jq -r "$filter" "$FX/art-$name"; else jq -rn '{artifacts: []}' | jq -r "$filter"; fi
    exit 0
    ;;
  *"/actions/workflows/"*"/runs"*)
    # runs-<workflow file>, cut to the runs created at or after a created=>= filter.
    wfn=${all#*actions/workflows/}
    wfn=${wfn%%/*}
    since=''
    if [[ "$all" == *"created=%3E%3D"* ]]; then since=${all#*created=%3E%3D} since=${since%%[& ]*}; fi
    [ -f "$FX/runs-$wfn" ] || exit 1
    jq --arg s "$since" '.workflow_runs |= map(select($s == "" or .created_at >= $s))' "$FX/runs-$wfn" | jq -r "$filter"
    exit 0
    ;;
  *"--method POST"*"/comments"*) f=comment ;;
  *"/releases/latest"*) f=latest ;;
  *"/issues?labels=release-ok&state=all"*) f=issues ;;
  *"/issues/"*"/comments"*) f=comments ;;
  *) exit 1 ;;
esac
[ -f "$FX/$f" ] || exit 1
jq -r "$filter" "$FX/$f"
EOF
cat >"$tmp/bin/curl" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$GH_LOG"
[ -f "$FX/npm" ] || exit 22
cat "$FX/npm"
EOF
# The stub postpub writes the summary FAKE_SUMMARY names and exits FAKE_RC.
cat >"$tmp/postpub.sh" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >"$FX/postpub-args"
out=$4
mkdir -p "$out"
[ -n "${FAKE_SUMMARY:-}" ] && cp "$FX/$FAKE_SUMMARY.json" "$out/summary.json" && cp "$FX/$FAKE_SUMMARY.txt" "$out/summary.txt"
exit "$FAKE_RC"
EOF
chmod +x "$tmp/bin/gh" "$tmp/bin/curl" "$tmp/postpub.sh"
export FX=$tmp/fx GH_LOG=$tmp/gh.log
calls() { grep -c . "$GH_LOG" | tr -d ' '; }
NOW=1766300000 # a made-up "now"
iso() { jq -rn --argjson t "$1" '$t | todateiso8601'; }

# --- due ---
latest() { jq -n --arg t "$1" --arg p "$(iso "$2")" '{tag_name: $t, published_at: $p}' >"$FX/latest"; }
npm() { jq -n --arg v "$1" '{latest: $v, next: "9.9.9"}' >"$FX/npm"; }
due() {
  : >"$GH_LOG"
  : >"$tmp/due.gho"
  PATH="$tmp/bin:$PATH" REPO=made-up/repo NOW=$NOW EVENT="${EVENT:-workflow_run}" GITHUB_OUTPUT="$tmp/due.gho" \
    bash "$script" due >"$tmp/due.out" 2>&1
  echo "$? $(paste -sd' ' - <"$tmp/due.gho")"
}
jq -n '[{number: 7, title: "QA GO needed: v0.150.0 at aaaa"}, {number: 12, title: "QA GO needed: v0.150.0 at bbbb"},
  {number: 13, title: "QA GO needed: v0.150.0 at cccc", pull_request: {}}, {number: 14, title: "QA GO needed: v0.150.01 at dddd"},
  {number: 15, title: "Release watch: v0.150.0"}]' >"$FX/issues"
echo '[]' >"$FX/comments"
SHA=a7b66fd0c0ffee00000000000000000000000001 # made up
jq -n --arg s "$SHA" '{object: {type: "commit", sha: $s}}' >"$FX/ref"
latest v0.150.0 $((NOW - 3600))
npm 0.150.0
check 'due: a release an hour old, npm agreeing, no PASS yet' "0 due=true version=0.150.0 issue=12 sha=$SHA" "$(due)"
check '... reads releases/latest' yes "$(yn grep -qF 'repos/made-up/repo/releases/latest' "$GH_LOG")"
check '... the issue is the newest QA GO issue for exactly this version, never a PR' yes \
  "$(yn grep -qF 'repos/made-up/repo/issues/12/comments' "$GH_LOG")"
latest v0.150.0 $((NOW - 86400 + 60))
check 'due: 23h59m old is still due' "0 due=true version=0.150.0 issue=12 sha=$SHA" "$(due)"
latest v0.150.0 $((NOW - 90000))
check 'due: 25 hours old is quietly over' '0 due=false' "$(due | cut -d' ' -f1-2)"
contains '... and says why' 'over 25 hours ago' "$(cat "$tmp/due.out")"
check '... reading nothing after the release' 1 "$(calls)"
latest v0.150.0 $((NOW - 86400))
check 'due: 24 hours with no verdict at all fails the run' '1 due=false' "$(due | cut -d' ' -f1-2)"
contains '... loudly, naming the version' '::error::v0.150.0 was not checked within 24 h' "$(cat "$tmp/due.out")"
latest v0.150.0 $((NOW - 90000 + 60))
check 'due: still red at 24h59m' 1 "$(due | cut -d' ' -f1)"
latest v0.150.0 $((NOW - 86400))
art() { # <name> <created epoch> [expired] [id] [head repository id]: a run of this repo (id 9) unless told
  jq -n --arg t "$(iso "$2")" --argjson x "${3:-false}" --argjson id "${4:-1}" --argjson h "${5:-9}" \
    '{artifacts: [{id: $id, name: "x", created_at: $t, expired: $x,
      workflow_run: {id: 5, repository_id: 9, head_repository_id: $h, head_branch: "main"}}]}' >"$FX/art-$1"
}
art release-postpub-v0.150.0-pass $((NOW - 80000))
check 'due: 24 hours with a PASS artifact is quietly over' '0 due=false' "$(due | cut -d' ' -f1-2)"
rm -f "$FX/art-release-postpub-v0.150.0-pass"
art release-postpub-v0.150.0-fail $((NOW - 80000))
check 'due: 24 hours with a FAIL artifact is quietly over (the FAIL was the alarm)' '0 due=false' "$(due | cut -d' ' -f1-2)"
rm -f "$FX/art-release-postpub-v0.150.0-fail"
jq -n '[{user: {login: "github-actions[bot]"}, body: "FAIL.\r\n\r\n<!-- dorkos-postpub v1 version=0.150.0 state=fail hash=0123456789ab -->\r\n"}]' >"$FX/comments"
check 'due: 24 hours with a FAIL comment (CRLF too) is quietly over' '0 due=false' "$(due | cut -d' ' -f1-2)"
jq -n '[{user: {login: "github-actions[bot]"}, body: "quoting <!-- dorkos-postpub v1 version=0.150.0 state=pass --> inline"}]' >"$FX/comments"
check 'due: a marker that is not on a line of its own does not count' 1 "$(due | cut -d' ' -f1)"
echo '[]' >"$FX/comments"
latest v0.150.0 $((NOW - 600))
npm 0.149.0
check 'due: npm still on the older version waits' '0 due=false' "$(due | cut -d' ' -f1-2)"
contains '... and says why' "npm's latest dorkos is 0.149.0" "$(cat "$tmp/due.out")"
npm 0.151.0
check 'due: npm ahead of the GitHub release waits' '0 due=false' "$(due | cut -d' ' -f1-2)"
npm 0.150.0
jq -n '[{user: {login: "github-actions[bot]"}, body: "Post-publish check of v0.150.0: PASS.\n\n<!-- dorkos-postpub v1 version=0.150.0 state=pass -->"}]' >"$FX/comments"
check 'due: a PASS already recorded stands down' '0 due=false' "$(due | cut -d' ' -f1-2)"
contains '... and says so' 'already has a PASS' "$(cat "$tmp/due.out")"
check '... without asking npm' 0 "$(grep -c registry.npmjs.org "$GH_LOG")"
jq -n '[{user: {login: "made-up-person"}, body: "<!-- dorkos-postpub v1 version=0.150.0 state=pass -->"}]' >"$FX/comments"
check "due: a person's copy of the PASS marker does not count" "0 due=true version=0.150.0 issue=12 sha=$SHA" "$(due)"
jq -n '[{user: {login: "github-actions[bot]"}, body: "<!-- dorkos-postpub v1 version=0.150.0 state=fail hash=0123456789ab -->"},
  {user: {login: "github-actions[bot]"}, body: "<!-- dorkos-postpub v1 version=0.149.0 state=pass -->"}]' >"$FX/comments"
check "due: a FAIL, or another version's PASS, keeps it due" "0 due=true version=0.150.0 issue=12 sha=$SHA" "$(due)"
echo '[]' >"$FX/comments"
jq -n '[{number: 7, title: "QA GO needed: v0.149.0 at aaaa"}]' >"$FX/issues"
check 'due: no release-ok issue is still due, with no issue' "0 due=true version=0.150.0 issue= sha=$SHA" "$(due)"
art release-postpub-v0.150.0-pass $((NOW - 600))
check 'due: with no issue, a PASS artifact stands down (no full check every hour)' '0 due=false' "$(due | cut -d' ' -f1-2)"
art release-postpub-v0.150.0-pass $((NOW - 600)) true
check 'due: an expired PASS artifact does not count' "0 due=true version=0.150.0 issue= sha=$SHA" "$(due)"
art release-postpub-v0.150.0-pass $((NOW - 600)) false 1 31
check "due: a PASS artifact from a fork's run does not count" "0 due=true version=0.150.0 issue= sha=$SHA" "$(due)"
jq '.artifacts[0].workflow_run = null' "$FX/art-release-postpub-v0.150.0-pass" >"$FX/a" && mv "$FX/a" "$FX/art-release-postpub-v0.150.0-pass"
check '... nor one whose run is not named' "0 due=true version=0.150.0 issue= sha=$SHA" "$(due)"
rm -f "$FX/art-release-postpub-v0.150.0-pass"
art release-postpub-v0.150.0-fail $((NOW - 3600))
check 'due: the hourly net leaves a FAIL an hour old alone' '0 due=false' "$(EVENT=schedule due | cut -d' ' -f1-2)"
contains '... and says when it re-checks' 're-checks a FAIL every 6 hours' "$(cat "$tmp/due.out")"
check 'due: an event re-checks a FAIL at once' "0 due=true version=0.150.0 issue= sha=$SHA" "$(EVENT=workflow_run due)"
check 'due: so does a hand run' "0 due=true version=0.150.0 issue= sha=$SHA" "$(EVENT=workflow_dispatch due)"
art release-postpub-v0.150.0-fail $((NOW - 6 * 3600))
check 'due: the hourly net re-checks a FAIL 6 hours old' "0 due=true version=0.150.0 issue= sha=$SHA" "$(EVENT=schedule due)"
rm -f "$FX/art-release-postpub-v0.150.0-fail"
touch "$FX/artifacts-broken"
check 'due: unreadable marker artifacts fail' 1 "$(due | cut -d' ' -f1)"
rm -f "$FX/artifacts-broken"
rm -f "$FX/issues"
check 'due: unreadable issues fail' 1 "$(due | cut -d' ' -f1)"
jq -n '[{number: 12, title: "QA GO needed: v0.150.0 at bbbb"}]' >"$FX/issues"
rm -f "$FX/comments"
check 'due: unreadable comments fail' 1 "$(due | cut -d' ' -f1)"
echo '[]' >"$FX/comments"
for bad in 0.150.0 v0.150 v0.150.00 v0.150.0-rc.1 'v0.150.0 ' 'v0.150.0;id' ''; do
  latest "$bad" $((NOW - 60))
  check "due: tag '$bad' fails before npm or any issue is read" '1  1' "$(due) $(calls)"
done
latest v0.150.0 $((NOW - 60))
jq '.published_at = "yesterday"' "$FX/latest" >"$FX/l" && mv "$FX/l" "$FX/latest"
check 'due: an unreadable published_at fails' 1 "$(due | cut -d' ' -f1)"
rm -f "$FX/latest"
check 'due: an unreadable latest release fails' 1 "$(due | cut -d' ' -f1)"
latest v0.150.0 $((NOW - 60))
rm -f "$FX/npm"
check 'due: an unreadable npm fails' 1 "$(due | cut -d' ' -f1)"
npm 0.150.0
jq -n '{action: "published", release: {tag_name: "v0.999.0", published_at: "2026-12-21T00:00:00Z"},
  workflow_run: {head_branch: "v0.999.0", display_title: "Publish Docker Image v0.999.0"}}' >"$tmp/event.json"
check 'due: the version never comes from the event payload, even one naming another version' \
  "0 due=true version=0.150.0 issue=12 sha=$SHA" "$(GITHUB_EVENT_PATH="$tmp/event.json" GITHUB_EVENT_NAME=release due)"
check '... which is never read' 0 "$(grep -c '0.999.0' "$GH_LOG")"

# --- check: postpub's exit codes ---
summary() { # <fixture> <version> <result> [<row status> <row id> <name> <detail>]...
  local f=$1 v=$2 r=$3 rows='[]' txt=''
  shift 3
  while [ $# -ge 4 ]; do
    rows=$(jq -c --arg s "$1" --arg i "$2" --arg n "$3" --arg d "$4" '. + [{row: $i, name: $n, status: $s, detail: $d}]' <<<"$rows")
    txt+=$(printf '%-8s %-18s %s' "$1" "$2 $3" "$4")$'\n'
    shift 4
  done
  jq -n --arg v "$v" --arg r "$r" --argjson rows "$rows" '{version: $v, result: $r, rows: $rows}' >"$FX/$f.json"
  printf 'DorkOS %s post-publish check\n%sRESULT %s\n' "$v" "$txt" "$r" >"$FX/$f.txt"
}
run_check() { # <rc> <summary fixture or ""> [version]
  : >"$tmp/check.gho"
  rm -rf "$tmp/out"
  FAKE_RC=$1 FAKE_SUMMARY=$2 POSTPUB="$tmp/postpub.sh" GITHUB_OUTPUT="$tmp/check.gho" \
    bash "$script" check "${3:-0.150.0}" "$tmp/out" >"$tmp/check.out" 2>&1
  echo "$? $(grep '^result=' "$tmp/check.gho")"
}
out_hash() { sed -n 's/^hash=//p' "$tmp/check.gho"; }
out_rows() { awk '/^rows<<POSTPUB_ROWS_END$/ {on = 1; next} /^POSTPUB_ROWS_END$/ {on = 0} on' "$tmp/check.gho"; }

summary ok 0.150.0 PASS PASS 1 npm 'latest 0.150.0' PASS 5 release 'ok'
summary bad 0.150.0 FAIL PASS 1 npm 'ok' FAIL 3 docker 'hub manifest 404 `x`' FAIL 5 release 'missing assets: a.dmg <!-- hide --> <!<!---->-- x'
summary bad2 0.150.0 FAIL FAIL 3 docker 'hub manifest 500, run 99' FAIL 5 release 'missing assets: b.exe' PASS 1 npm 'ok'
summary bad3 0.150.0 FAIL FAIL 3 docker 'hub manifest 404'
summary wait 0.150.0 PENDING PASS 1 npm 'ok' PENDING 2 homebrew 'run 5 in_progress'
summary other 0.149.0 PASS PASS 1 npm 'ok'

check 'check: exit 0 is pass' '0 result=pass' "$(run_check 0 ok)"
check '... postpub got --version and --out' "--version 0.150.0 --out $tmp/out" "$(cat "$FX/postpub-args")"
check '... and no hash or rows' '' "$(grep -E '^(hash|rows)' "$tmp/check.gho")"
check 'check: exit 1 is fail' '0 result=fail' "$(run_check 1 bad)"
h1=$(out_hash)
check '... with a 12-character hash' yes "$(yn grep -qxE '[0-9a-f]{12}' <<<"$h1")"
rows=$(out_rows)
check '... and the two FAIL lines, no PASS line' 2 "$(grep -c . <<<"$rows")"
contains '... naming the row' '3 docker' "$rows"
check '... with no backtick left to close the code block' 0 "$(grep -c '`' <<<"$rows")"
check '... and no HTML comment delimiter, nested ones too' '0 0' "$(grep -c '<!--' <<<"$rows") $(grep -c -- '-->' <<<"$rows")"
contains '... keeping the rest of the line' 'missing assets: a.dmg  hide' "$rows"
run_check 1 bad2 >/dev/null
check 'check: the same failing rows with other details hash the same' "$h1" "$(out_hash)"
run_check 1 bad3 >/dev/null
check 'check: another set of failing rows hashes differently' no "$(yn test "$(out_hash)" = "$h1")"
check 'check: exit 3 is pending, and the job stays green' '0 result=pending' "$(run_check 3 wait)"
check 'check: exit 2 is an error that fails the job' '1 result=error' "$(run_check 2 '')"
check 'check: an unknown exit is an error' '1 result=error' "$(run_check 5 ok)"
check 'check: exit 0 with a FAIL summary is an error' '1 result=error' "$(run_check 0 bad)"
check 'check: exit 1 with no summary is an error' '1 result=error' "$(run_check 1 '')"
printf 'not json' >"$FX/junk.json"
: >"$FX/junk.txt"
check 'check: exit 0 with an unreadable summary is an error' '1 result=error' "$(run_check 0 junk)"
check '... saying it does not read' yes "$(yn grep -qF 'summary.json does not read' "$tmp/check.out")"
check "check: another version's summary is an error" '1 result=error' "$(run_check 0 other)"
check 'check: a bad version never runs postpub' '2 ' "$(rm -f "$FX/postpub-args"; run_check 0 ok 'v0.150.0')"
check '... postpub did not run' no "$(yn test -f "$FX/postpub-args")"

# --- the record step, against the stubbed gh ---
step_run 'Record the verdict on the release-ok issue' >"$tmp/record.sh"
check 'the record step was found' yes "$(yn grep -q 'dorkos-postpub v1' "$tmp/record.sh")"
record() { # <result> [hash] [issue] [version]
  : >"$GH_LOG"
  rm -f "$FX/posted"
  : >"$tmp/step-summary"
  PATH="$tmp/bin:$PATH" GITHUB_REPOSITORY=made-up/repo GITHUB_SERVER_URL=https://example.test GITHUB_RUN_ID=42 \
    GITHUB_STEP_SUMMARY="$tmp/step-summary" VERSION="${4-0.150.0}" ISSUE="${3-12}" RESULT="$1" HASH="${2-}" ROWS="${R_ROWS-$rows}" \
    SHA="${R_SHA-$SHA}" VERDICT_RUN="${R_RUN-}" bash "$tmp/record.sh" >"$tmp/record.out" 2>&1
  echo $?
}
posted() { if [ -f "$FX/posted" ]; then cat "$FX/posted"; fi; }
bot() { jq -n --arg b "$1" '[{user: {login: "made-up-person"}, body: "looks fine"}, {user: {login: "github-actions[bot]"}, body: $b}]' >"$FX/comments"; }
echo '{"html_url": "https://example.test/issues/12#c1"}' >"$FX/comment"
PASS_M='<!-- dorkos-postpub v1 version=0.150.0 state=pass -->'
FAIL_M="<!-- dorkos-postpub v1 version=0.150.0 state=fail hash=$h1 -->"

echo '[]' >"$FX/comments"
check 'record: a PASS posts' 0 "$(record pass)"
check '... on issue 12' yes "$(yn grep -qF -- '--method POST repos/made-up/repo/issues/12/comments' "$GH_LOG")"
check "... its first line names the version and the tag's commit" \
  "body=Post-publish check of v0.150.0 at \`$SHA\`: PASS. Every row passed." "$(posted | head -n 1)"
contains '... with the run link' 'https://example.test/made-up/repo/actions/runs/42' "$(posted)"
check '... ending with the PASS marker' "$PASS_M" "$(posted | grep -v '^$' | tail -n 1)"
bot "$PASS_M"
check 'record: a second PASS posts nothing' '0 1' "$(record pass) $(calls)"
check 'record: a FAIL after the PASS posts nothing' '0 1' "$(record fail "$h1") $(calls)"
echo '[]' >"$FX/comments"
check 'record: a FAIL posts' 0 "$(record fail "$h1")"
check "... its first line names the version and the tag's commit" \
  "body=Post-publish check of v0.150.0 at \`$SHA\`: FAIL." "$(posted | head -n 1)"
contains '... listing the failing rows' '3 docker' "$(posted)"
check '... with one HTML comment in the whole body: the marker' 1 "$(posted | grep -c '<!--')"
contains '... in a code block' '```text' "$(posted)"
check '... ending with the FAIL marker and its hash' "$FAIL_M" "$(posted | grep -v '^$' | tail -n 1)"
bot "$FAIL_M"
check 'record: the same FAIL again posts nothing' '0 1' "$(record fail "$h1") $(calls)"
check 'record: a different FAIL posts' 0 "$(record fail 0123456789ab)"
contains '... with its own hash' 'state=fail hash=0123456789ab -->' "$(posted)"
jq -n --arg m "$FAIL_M" '[{user: {login: "github-actions[bot]"}, body: ("FAIL.\r\n\r\n" + $m + "\r\n")}]' >"$FX/comments"
check 'record: the same FAIL stored with CRLF still posts nothing' '0 1' "$(record fail "$h1") $(calls)"
jq -n --arg m "$FAIL_M" '[{user: {login: "github-actions[bot]"}, body: ("see " + $m)}]' >"$FX/comments"
check 'record: a marker that is not on its own line does not count' 0 "$(record fail "$h1")"
contains '... so it posts' 'FAIL.' "$(posted)"
bot "$FAIL_M"
check 'record: a PASS after a FAIL posts' 0 "$(record pass)"
contains '... the PASS marker' "$PASS_M" "$(posted)"
jq -n --arg b "$PASS_M" '[{user: {login: "made-up-person"}, body: $b}]' >"$FX/comments"
check "record: a person's copy of the PASS marker does not stop a FAIL" 0 "$(record fail "$h1")"
contains '... which posts' 'FAIL.' "$(posted)"
check 'record: no release-ok issue is a warning, not a failure' 0 "$(record pass '' '')"
check '... posting nothing' '' "$(posted)"
check '... and reading nothing' 0 "$(calls)"
contains '... in the run summary' 'No release-ok issue for v0.150.0' "$(cat "$tmp/step-summary")"
contains '... and as a warning' '::warning::No release-ok issue' "$(cat "$tmp/record.out")"
check 'record: a FAIL with no hash posts nothing' '1 0' "$(record fail '') $(calls)"
check 'record: a FAIL with a bad hash posts nothing' '1 0' "$(record fail 'zz') $(calls)"
check 'record: pending is never recorded' '1 0' "$(record pending) $(calls)"
check 'record: a bad version posts nothing' '1 0' "$(record pass '' 12 '0.150') $(calls)"
check 'record: an issue that is not a number posts nothing' '1 0' "$(record pass '' '12;x') $(calls)"
rm -f "$FX/comments"
check 'record: unreadable comments fail and post nothing' '1 ' "$(record pass) $(posted)"
echo '[]' >"$FX/comments"
check 'record: no tag commit posts nothing' '1 0' "$(R_SHA='' record pass) $(calls)"
check 'record: a tag commit that is not a full SHA posts nothing' '1 0' "$(R_SHA=a7b66fd0 record pass) $(calls)"
check 'record: a run id that is not a number posts nothing' '1 0' "$(R_RUN='7;x' record pass) $(calls)"

# --- the tag's commit, read fresh ---
jq -n '[{number: 12, title: "QA GO needed: v0.150.0 at bbbb"}]' >"$FX/issues"
latest v0.150.0 $((NOW - 3600))
npm 0.150.0
check 'due: names the commit a lightweight tag points at' "0 due=true version=0.150.0 issue=12 sha=$SHA" "$(due)"
check '... read from the tag itself' yes "$(yn grep -qF 'repos/made-up/repo/git/ref/tags/v0.150.0' "$GH_LOG")"
TAGOBJ=00000000000000000000000000000000000000aa
jq -n --arg s "$TAGOBJ" '{object: {type: "tag", sha: $s}}' >"$FX/ref"
jq -n --arg s "$SHA" '{object: {type: "commit", sha: $s}}' >"$FX/tagobj-$TAGOBJ"
check 'due: follows an annotated tag to its commit' "0 due=true version=0.150.0 issue=12 sha=$SHA" "$(due)"
check '... never naming the tag object' 0 "$(grep -c "sha=$TAGOBJ" "$tmp/due.gho")"
rm -f "$FX/tagobj-$TAGOBJ"
check 'due: an annotated tag whose object does not read fails' 1 "$(due | cut -d' ' -f1)"
jq -n '{object: {type: "tree", sha: "00000000000000000000000000000000000000bb"}}' >"$FX/ref"
check 'due: a tag that names no commit fails' 1 "$(due | cut -d' ' -f1)"
rm -f "$FX/ref"
check 'due: an unreadable tag fails' '1 ' "$(due)"
jq -n --arg s "$SHA" '{object: {type: "commit", sha: $s}}' >"$FX/ref"

# --- a lost record: a stored verdict the record job never posted ---
step_run 'Write the verdict marker' >"$tmp/writer.sh"
check 'the verdict marker step was found' yes "$(yn grep -q 'verdict.txt' "$tmp/writer.sh")"
marker_zip() { # <id> <result> <run id> [hash] [rows]: the check job's marker, written by its own step and zipped
  rm -rf "$tmp/rt"
  RUNNER_TEMP="$tmp/rt" VERSION=0.150.0 RESULT=$2 GITHUB_RUN_ID=$3 HASH="${4-}" ROWS="${5-}" bash "$tmp/writer.sh"
  rm -f "$FX/zip-$1.zip"
  (cd "$tmp/rt/verdict" && zip -q "$FX/zip-$1.zip" verdict.txt)
}
due_rows() { awk '/^rows<<POSTPUB_ROWS_END$/ {on = 1; next} /^POSTPUB_ROWS_END$/ {on = 0} on' "$tmp/due.gho"; }
due_out() { sed -n "s/^$1=//p" "$tmp/due.gho"; }
repost() { R_RUN=$(due_out run_id) R_ROWS=$(due_rows) record "$(due_out result)" "$(due_out hash)"; }

marker_zip 501 fail 77 "$h1" "$rows"
check 'the marker stores the version, result, run and hash on its first line' "v0.150.0 fail 77 $h1" \
  "$(head -n 1 "$tmp/rt/verdict/verdict.txt")"
art release-postpub-v0.150.0-fail $((NOW - 600)) false 501
echo '[]' >"$FX/comments"
check 'due: a FAIL artifact with no FAIL comment posts it again, with no check' \
  "0 due=record version=0.150.0 issue=12 sha=$SHA result=fail run_id=77 hash=$h1" "$(due | cut -d' ' -f1-8)"
check '... carrying the stored rows' "$rows" "$(due_rows)"
check '... downloading that artifact' yes "$(yn grep -qF 'repos/made-up/repo/actions/artifacts/501/zip' "$GH_LOG")"
check '... on the hourly net too, inside the 6 hours' 'due=record' "$(EVENT=schedule due | cut -d' ' -f2)"
check 'record: the stored FAIL posts' 0 "$(repost)"
check "... naming the version and the tag's commit" "body=Post-publish check of v0.150.0 at \`$SHA\`: FAIL." "$(posted | head -n 1)"
contains '... the stored rows' '3 docker' "$(posted)"
contains '... linking the run that checked' 'https://example.test/made-up/repo/actions/runs/77 (posted again by run 42' "$(posted)"
check '... and the FAIL marker with its hash' "$FAIL_M" "$(posted | grep -v '^$' | tail -n 1)"
bot "$FAIL_M"
check 'due: once the FAIL comment is there, an event checks again as before' \
  "0 due=true version=0.150.0 issue=12 sha=$SHA" "$(due)"
check '... and the hourly net waits its 6 hours' '0 due=false' "$(EVENT=schedule due | cut -d' ' -f1-2)"
bot '<!-- dorkos-postpub v1 version=0.150.0 state=fail hash=0123456789ab -->'
check 'due: a FAIL comment for other rows does not count as this one' 'due=record' "$(due | cut -d' ' -f2)"
echo '[]' >"$FX/comments"
printf 'v0.150.0 fail 77\n' >"$tmp/rt/verdict/verdict.txt"
rm -f "$FX/zip-501.zip"
(cd "$tmp/rt/verdict" && zip -q "$FX/zip-501.zip" verdict.txt)
check 'due: a FAIL marker with no hash (an older run) checks again as before' \
  "0 due=true version=0.150.0 issue=12 sha=$SHA" "$(due)"
contains '... with a warning' '::warning::release-postpub: the fail marker artifact of v0.150.0 does not read' "$(cat "$tmp/due.out")"
rm -f "$FX/art-release-postpub-v0.150.0-fail"

marker_zip 502 pass 78
check 'the PASS marker carries no hash' 'v0.150.0 pass 78 -' "$(head -n 1 "$tmp/rt/verdict/verdict.txt")"
art release-postpub-v0.150.0-pass $((NOW - 600)) false 502
art release-postpub-v0.150.0-fail $((NOW - 3000)) false 501
check 'due: a PASS artifact with no PASS comment posts it again, with no check' \
  "0 due=record version=0.150.0 issue=12 sha=$SHA result=pass run_id=78 hash=" "$(due | cut -d' ' -f1-8)"
check '... without asking npm' 0 "$(grep -c registry.npmjs.org "$GH_LOG")"
check '... nor touching the older FAIL marker' 0 "$(grep -c 'artifacts/501/zip' "$GH_LOG")"
check 'record: the stored PASS posts' 0 "$(repost)"
check "... naming the version and the tag's commit" "body=Post-publish check of v0.150.0 at \`$SHA\`: PASS. Every row passed." \
  "$(posted | head -n 1)"
contains '... linking the run that checked' 'https://example.test/made-up/repo/actions/runs/78 (posted again by run 42' "$(posted)"
check '... ending with the PASS marker' "$PASS_M" "$(posted | grep -v '^$' | tail -n 1)"
bot "$FAIL_M"
check 'due: an earlier FAIL comment does not stand in for the PASS' 'due=record' "$(due | cut -d' ' -f2)"
bot "$PASS_M"
check 'due: once the PASS comment is there, it stands down' '0 due=false' "$(due | cut -d' ' -f1-2)"
check '... with no download' 0 "$(grep -c '/zip' "$GH_LOG")"
echo '[]' >"$FX/comments"
latest v0.150.0 $((NOW - 86400))
check 'due: after 24 hours a lost PASS stays lost (the window holds)' '0 due=false' "$(due | cut -d' ' -f1-2)"
latest v0.150.0 $((NOW - 3600))
jq -n '[{number: 7, title: "QA GO needed: v0.149.0 at aaaa"}]' >"$FX/issues"
check 'due: with no release-ok issue there is nothing to post again' '0 due=false' "$(due | cut -d' ' -f1-2)"
jq -n '[{number: 12, title: "QA GO needed: v0.150.0 at bbbb"}]' >"$FX/issues"
rm -f "$FX/zip-502.zip"
check 'due: a PASS marker that does not download stands down as before' '0 due=false' "$(due | cut -d' ' -f1-2)"
contains '... with a warning' '::warning::release-postpub: the pass marker artifact of v0.150.0 does not read' "$(cat "$tmp/due.out")"
marker_zip 502 pass 78
sed -i.bak 's/^v0.150.0 /v0.149.0 /' "$tmp/rt/verdict/verdict.txt"
rm -f "$FX/zip-502.zip"
(cd "$tmp/rt/verdict" && zip -q "$FX/zip-502.zip" verdict.txt)
check "due: a marker naming another version is not posted" '0 due=false' "$(due | cut -d' ' -f1-2)"
marker_zip 503 pass 79
art release-postpub-v0.150.0-pass $((NOW - 600)) false 503 31
check "due: a fork's PASS marker is neither posted nor downloaded" "0 due=true version=0.150.0 issue=12 sha=$SHA 0" \
  "$(due | cut -d' ' -f1-5) $(grep -c 'artifacts/503/zip' "$GH_LOG")"
art release-postpub-v0.150.0-fail $((NOW - 600)) false 501 31
rm -f "$FX/art-release-postpub-v0.150.0-pass"
check "due: nor is a fork's FAIL marker" "0 due=true version=0.150.0 issue=12 sha=$SHA 0" \
  "$(due | cut -d' ' -f1-5) $(grep -c 'artifacts/501/zip' "$GH_LOG")"
rm -f "$FX/art-release-postpub-v0.150.0-pass" "$FX/art-release-postpub-v0.150.0-fail"

# --- wake: daily-release.yml's dispatch of this workflow (ledger 261223-222053) ---
# The publish workflows are dispatched with GITHUB_TOKEN, so their finish
# starts no workflow_run; `wake` says when daily-release should dispatch it.
wake() {
  : >"$GH_LOG"
  : >"$tmp/wake.gho"
  PATH="$tmp/bin:$PATH" REPO=made-up/repo NOW=$NOW GITHUB_OUTPUT="$tmp/wake.gho" bash "$script" wake >"$tmp/wake.out" 2>&1
  echo "$? $(paste -sd' ' - <"$tmp/wake.gho")"
}
runs() { # <workflow file> [<status> <created epoch> <updated epoch>]...
  local f=$1 r='[]'
  shift
  while [ $# -ge 3 ]; do
    r=$(jq -c --arg s "$1" --arg c "$(iso "$2")" --arg u "$(iso "$3")" '. + [{status: $s, created_at: $c, updated_at: $u}]' <<<"$r")
    shift 3
  done
  jq -n --argjson r "$r" '{workflow_runs: $r}' >"$FX/runs-$f"
}
# v0.161.0 on Dec 23, made relative: published at PUB by the desktop release,
# Homebrew dispatched 37 s later and done 65 s after that, the other publish
# runs done before, and one release-postpub run, woken early by the community
# image's tag push, that found the release not out yet.
PUB=$((NOW - 3600))
latest v0.150.0 "$PUB"
npm 0.150.0
echo '[]' >"$FX/comments"
runs release-publish.yml completed $((PUB - 4300)) $((PUB - 4000))
runs desktop-release.yml completed $((PUB - 2160)) $((PUB + 5))
runs publish-docker.yml completed $((PUB - 2150)) $((PUB - 1700))
runs update-homebrew.yml completed $((PUB + 37)) $((PUB + 102))
runs publish-community.yml completed $((PUB - 7100)) $((PUB - 2150))
runs release-postpub.yml completed $((PUB - 2140)) $((PUB - 2120))
check 'wake: Dec 23 again: due, Homebrew dispatched, nothing going, no check since the last finish' \
  '0 wake=true version=0.150.0' "$(wake)"
contains '... names the last publish finish it counted from' "no release-postpub run started since $(iso $((PUB + 102)))" \
  "$(cat "$tmp/wake.out")"
check '... looks for a release-postpub run from that finish on' yes \
  "$(yn grep -qF "repos/made-up/repo/actions/workflows/release-postpub.yml/runs?created=%3E%3D$(iso $((PUB + 102)))&per_page=1" "$GH_LOG")"
check '... and for Homebrew from the publish on' yes \
  "$(yn grep -qF "update-homebrew.yml/runs?event=workflow_dispatch&branch=main&created=%3E%3D$(iso "$PUB")&per_page=1" "$GH_LOG")"
check "... and writes none of due's outputs" 0 "$(grep -cE '^(due|issue|sha)=' "$tmp/wake.gho")"
runs release-postpub.yml completed $((PUB - 2140)) $((PUB - 2120)) queued $((PUB + 400)) $((PUB + 400))
check 'wake: once that dispatch shows, the next wake dispatches nothing more' '0 wake=false' "$(wake | cut -d' ' -f1-2)"
contains '... and says why' 'release-postpub.yml has a run created since' "$(cat "$tmp/wake.out")"
runs release-postpub.yml completed $((PUB - 2140)) $((PUB - 2120)) completed $((PUB + 102)) $((PUB + 160))
check 'wake: a run created at the very finish counts' '0 wake=false' "$(wake | cut -d' ' -f1-2)"
runs release-postpub.yml completed $((PUB - 2140)) $((PUB - 2120))
art release-postpub-v0.150.0-pass $((PUB + 300))
check 'wake: a PASS ends the wakes' '0 wake=false' "$(wake | cut -d' ' -f1-2)"
contains "... because due says so" "release-postpub's due says false." "$(cat "$tmp/wake.out")"
check '... reading no run list' 0 "$(grep -c '/actions/workflows/' "$GH_LOG")"
rm -f "$FX/art-release-postpub-v0.150.0-pass"
art release-postpub-v0.150.0-fail $((PUB + 300))
runs release-postpub.yml completed $((PUB + 200)) $((PUB + 300))
check 'wake: a FAIL checked after the last finish waits for the next one' '0 wake=false' "$(wake | cut -d' ' -f1-2)"
runs publish-docker.yml completed $((PUB + 900)) $((PUB + 1300))
check 'wake: a publish run finishing after that FAIL checks again at once' '0 wake=true version=0.150.0' "$(wake)"
rm -f "$FX/art-release-postpub-v0.150.0-fail"
runs release-postpub.yml completed $((PUB - 2140)) $((PUB - 2120))
runs publish-docker.yml completed $((PUB - 2150)) $((PUB - 1700))
runs update-homebrew.yml completed $((PUB - 86000)) $((PUB - 85900))
check 'wake: no Homebrew dispatch since the publish waits (its row would fail)' '0 wake=false' "$(wake | cut -d' ' -f1-2)"
contains '... and says why' 'update-homebrew.yml has no dispatch since v0.150.0 was published' "$(cat "$tmp/wake.out")"
runs update-homebrew.yml in_progress $((PUB + 37)) $((PUB + 40))
check 'wake: a publish run still going waits for its finish' '0 wake=false' "$(wake | cut -d' ' -f1-2)"
contains '... and says why' 'a update-homebrew.yml run is still going' "$(cat "$tmp/wake.out")"
runs update-homebrew.yml completed $((PUB + 37)) $((PUB + 102))
npm 0.149.0
check 'wake: npm not on the version yet: no wake' '0 wake=false' "$(wake | cut -d' ' -f1-2)"
npm 0.150.0
latest v0.150.0 $((NOW - 86400))
check 'wake: a release 24 hours old with no verdict: no wake, and the job stays green' '0 wake=false' "$(wake | cut -d' ' -f1-2)"
check "... leaving the alarm to release-postpub.yml: no error annotation here" 0 "$(grep -c '^::error::' "$tmp/wake.out")"
contains '... but the line is still in the log' '(due) v0.150.0 was not checked within 24 h' "$(cat "$tmp/wake.out")"
latest v0.150.0 "$PUB"
rm -f "$FX/runs-publish-community.yml"
check 'wake: a run list that does not read: no wake, a warning, a green job' '0 wake=false' "$(wake | cut -d' ' -f1-2)"
contains '... the warning' '::warning::release-postpub: could not read the publish-community.yml runs' "$(cat "$tmp/wake.out")"
runs publish-community.yml completed $((PUB - 7100)) $((PUB - 2150))
rm -f "$FX/latest"
check 'wake: an unreadable latest release: no wake, a green job' '0 wake=false' "$(wake | cut -d' ' -f1-2)"
check '... with no error annotation' 0 "$(grep -c '^::error::' "$tmp/wake.out")"
latest v0.150.0 "$PUB"
pubs=$(sed -n "s/^PUBLISH_WORKFLOWS='\(.*\)'$/\1/p" "$script")
check "wake: its publish workflows are the five the workflow_run trigger names" \
  'Release Publish|Desktop Release|Publish Docker Image|Update Homebrew Formula|Publish Community Image' \
  "$(for f in $pubs; do sed -n 's/^name: *//p' "$repo_root/.github/workflows/$f"; done | paste -sd'|' -)"
contains 'the workflow says who dispatches it when no workflow_run comes' "daily-release.yml's postpub-due and postpub-wake jobs" "$(cat "$wf")"
check 'wake: takes no arguments' 2 "$(PATH="$tmp/bin:$PATH" REPO=made-up/repo GITHUB_OUTPUT="$tmp/wake.gho" bash "$script" wake x >/dev/null 2>&1; echo $?)"
check 'wake: back to Dec 23, it wakes again' '0 wake=true version=0.150.0' "$(wake)"

echo "release-postpub fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
