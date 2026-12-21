#!/usr/bin/env bash
# shellcheck disable=SC2016 # the checks look for literal ${{ }} and $VAR text
# Fixtures for .github/workflows/release-qa.yml (DOR-5740): the shape Security's
# rules need (dispatch on main only, exact permissions, no secrets, pinned
# actions, inputs only through env) read from the YAML, then the steps that
# decide something run for real: the P re-derive step and both GO-line checks,
# against a stubbed `gh` that answers from fixture files and logs every call.
# Needs bash, awk and jq.
#
#   bash scripts/test-release-qa-workflow.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
wf=$repo_root/.github/workflows/release-qa.yml
tmp=$(mktemp -d -t release-qa-workflow-test.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
pass=0
fail=0
A=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
B=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
C=cccccccccccccccccccccccccccccccccccccccc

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

[ -f "$wf" ] || { echo "release-qa.yml is missing" >&2; exit 1; }

# job <id>: that job's lines, up to the next job.
job() { awk -v j="  $1:" '$0 == j {on = 1; print; next} on && /^  [A-Za-z0-9_-]+:$/ {exit} on' "$wf"; }
# block <key> <indent>: the lines under `<indent><key>:` that are indented deeper.
block() {
  awk -v k="$2$1:" -v n="${#2}" '
    $0 == k {on = 1; next}
    on && /^[[:space:]]*$/ {next}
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

# --- the trigger and the title ---
check 'the file stem is its name' 'release-qa' "$(sed -n 's/^name: *//p' "$wf")"
check 'workflow_dispatch is the only trigger' 'workflow_dispatch:' "$(block on '' <"$wf" | grep -E '^  [a-z_]+:' | sed 's/^ *//')"
check 'the inputs are version, p and tip, all required strings' 'version p tip' \
  "$(block inputs '    ' <"$wf" | grep -E '^      [a-z_]+:$' | sed 's/[ :]//g' | paste -sd' ' -)"
check 'all three inputs are required' 3 "$(block inputs '    ' <"$wf" | grep -c 'required: true')"
check 'the run title names the version, P and the tip tested' 'run-name: release-qa v${{ inputs.version }} ${{ inputs.p }} ${{ inputs.tip }}' "$(grep '^run-name:' "$wf")"
check 'no top-level permission' 'permissions: {}' "$(grep '^permissions:' "$wf")"

# --- jobs, guards and permissions ---
check 'two jobs: rows and go-record' 'rows go-record' "$(block jobs '' <"$wf" | grep -E '^  [A-Za-z0-9_-]+:$' | sed 's/[ :]//g' | paste -sd' ' -)"
for j in rows go-record; do
  check "$j runs from main only" yes "$(yn grep -qE "^    if: .*github\.ref == 'refs/heads/main'" <<<"$(job "$j")")"
  check "$j runs on ubuntu-latest" yes "$(yn grep -qxF '    runs-on: ubuntu-latest' <<<"$(job "$j")")"
done
check 'no job sends analytics (top-level env)' "  DO_NOT_TRACK: '1'" "$(block env '' <"$wf" | grep DO_NOT_TRACK)"
check 'rows reads contents and nothing else' '      contents: read' "$(job rows | block permissions '    ')"
check 'go-record writes issues and nothing else' '      issues: write' "$(job go-record | block permissions '    ')"
check 'two permissions blocks, one per job' 2 "$(grep -c '^    permissions:$' "$wf")"
check 'rows has 75 minutes' yes "$(yn grep -qxF '    timeout-minutes: 75' <<<"$(job rows)")"
check 'go-record runs only after rows passed' "    needs: rows|    if: success() && github.ref == 'refs/heads/main'" \
  "$(job go-record | grep -E '^    (needs|if):' | paste -sd'|' -)"
check 'go-record checks out nothing' 0 "$(job go-record | grep -c 'uses:')"

# --- secrets, environments and actions ---
check 'no secrets anywhere' 0 "$(grep -c 'secrets\.' "$wf")"
check 'no secrets: inherit' 0 "$(grep -c 'secrets:' "$wf")"
check 'no environment' 0 "$(grep -cE '^\s*environment:' "$wf")"
uses=$(grep -E '^\s*(- )?uses:' "$wf")
check 'there are actions to check' yes "$(yn test "$(grep -c . <<<"$uses")" -ge 5)"
check 'every action is pinned by full SHA with a version comment' 0 \
  "$(grep -cvE 'uses: [a-z0-9-]+/[a-z0-9/_.-]+@[0-9a-f]{40} # v[0-9]' <<<"$uses")"
check 'GH_TOKEN only in the re-derive and go-record steps' 2 "$(grep -c 'GH_TOKEN:' "$wf")"
check 'the token is only ever the workflow token' 2 "$(grep -cxE '          GH_TOKEN: \$\{\{ github\.token \}\}' "$wf")"
check 'the checked release tip is checked out without stored credentials' yes \
  "$(awk 'prev ~ /ref: \$\{\{ steps\.derive\.outputs\.tip \}\}$/ && /^ +persist-credentials: false$/ {print "yes"; exit} {prev = $0}' "$wf")"
check 'npm latest must be older than the version under test' yes \
  "$(yn grep -qF "is not older than v\$VERSION" "$wf")"
check 'go-record is a record only: it never fails the run' yes \
  "$(awk '/^  go-record:$/ {on = 1; next} on && /^  [a-z-]+:$/ {exit} on && /^    continue-on-error: true$/ {print "yes"; exit}' "$wf")"

# --- inputs reach scripts only through env, and are checked first ---
check 'inputs are read only in the run title and the two jobs env' 6 "$(grep -c 'inputs\.' "$wf")"
check 'env takes version from the input, in both jobs' 2 "$(grep -cxF '      VERSION: ${{ inputs.version }}' "$wf")"
check 'env takes p from the input, in both jobs' 2 "$(grep -cxF '      P: ${{ inputs.p }}' "$wf")"
check 'env takes tip from the input, in rows only' 1 "$(grep -cxF '      TIP: ${{ inputs.tip }}' "$wf")"
check 'rows takes the tip' yes "$(yn grep -qxF '      TIP: ${{ inputs.tip }}' <<<"$(job rows)")"
runs=$(awk '/^ +run: \|$/ {match($0, /^ */); ind = RLENGTH; on = 1; next}
  on { if ($0 !~ /^[[:space:]]*$/) { match($0, /^ */); if (RLENGTH <= ind) on = 0 } }
  on {print} /^ +(- )?run: [^|]/ {print}' "$wf")
check 'no ${{ }} inside any run' 0 "$(grep -c '\${{' <<<"$runs")"
first=$(job rows | grep -m1 -E '^      - (name|uses):')
check 'the first step of rows is the re-derive step' "      - name: Refuse anything but main's copy, strict inputs, and a P and tip that re-derive" "$first"
check 'the checkout of P comes after the re-derive step' yes \
  "$(job rows | awk '/name: Refuse anything/ && !r {r = NR} /uses: actions\/checkout/ && !c {c = NR} END {print (r && c && r < c) ? "yes" : "no"}')"

# --- build, pack, rows, upload ---
rows=$(job rows)
contains 'installs from the lockfile' '      - run: pnpm install --frozen-lockfile' "$rows"
contains 'builds dorkos as cli-smoke-test.yml does' 'run: pnpm --filter=dorkos run build' "$rows"
contains 'packs dorkos from packages/cli' $'        working-directory: packages/cli\n' "$rows"
contains 'packs the latest dorkos on npm' 'previous=$(npm view dorkos dist-tags.latest)' "$rows"
contains 'installs Chromium for the rows' 'pnpm --filter @dorkos/e2e exec playwright install --with-deps chromium' "$rows"
contains 'prepare runs as the contract names it' 'bash scripts/release-qa/run.sh prepare --new "${new[0]}" --old "${old[0]}" --work "$RUNNER_TEMP/rqa"' "$rows"
contains 'rows runs as the contract names it' 'bash scripts/release-qa/run.sh rows --work "$RUNNER_TEMP/rqa" --out "$RUNNER_TEMP/rqa-out" --version "$VERSION" --p "$P"' "$rows"
contains 'a missing run.sh fails with a clear error' "::error::P has no scripts/release-qa/run.sh" "$rows"
upload=$(awk '/name: Upload the rows/ {on = 1} on && /^      - / && seen {exit} on {seen = 1; print}' <<<"$rows")
contains 'the upload runs even after a failure' '        if: always()' "$upload"
contains 'the artifact is named for the version' '          name: release-qa-v${{ env.VERSION }}' "$upload"
for f in rows.txt rows.json logs/; do
  contains "the upload holds $f" "\${{ runner.temp }}/rqa-out/$f" "$upload"
done

# --- the re-derive step, run against a stubbed gh ---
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
  *"--method POST"*"/comments"*) f=comment ;;
  *"/contents/VERSION?ref=main"*) f=version ;;
  *"/git/matching-refs/heads/release/v"*) f=refs ;;
  *"/compare/main..."*) f=compare ;;
  *"/issues?labels=release-ok&state=open"*) f=issues ;;
  *) exit 1 ;;
esac
[ -f "$FX/$f" ] || exit 1
jq -r "$filter" "$FX/$f"
EOF
chmod +x "$tmp/bin/gh"
export FX=$tmp/fx GH_LOG=$tmp/gh.log
step_run "Refuse anything but main's copy, strict inputs, and a P and tip that re-derive" >"$tmp/derive.sh"
check 'the re-derive step was found' yes "$(yn grep -q 'merge_base_commit' "$tmp/derive.sh")"

fx() { # <main VERSION> <branch sha or ""> <merge-base>
  jq -n --arg v "$1" '{content: ($v + "\n" | @base64)}' >"$FX/version"
  if [ -n "$2" ]; then
    jq -n --arg s "$2" '[{ref: "refs/heads/release/v0.150.0-rc", object: {sha: "'"$C"'"}}, {ref: "refs/heads/release/v0.150.0", object: {sha: $s}}]' >"$FX/refs"
  else
    jq -n '[{ref: "refs/heads/release/v0.150.0-rc", object: {sha: "'"$C"'"}}]' >"$FX/refs"
  fi
  jq -n --arg b "$3" '{merge_base_commit: {sha: $b}}' >"$FX/compare"
}
derive() { # <version> <p> [ref] [workflow ref] [tip, default $B]
  : >"$GH_LOG"
  : >"$tmp/derive.gho"
  PATH="$tmp/bin:$PATH" GITHUB_REPOSITORY=made-up/repo GITHUB_REF="${3:-refs/heads/main}" \
    GITHUB_WORKFLOW_REF="${4:-made-up/repo/.github/workflows/release-qa.yml@refs/heads/main}" \
    GITHUB_OUTPUT="$tmp/derive.gho" VERSION="$1" P="$2" TIP="${5-$B}" bash "$tmp/derive.sh" >"$tmp/derive.out" 2>&1
  echo $?
}
calls() { grep -c . "$GH_LOG" | tr -d ' '; }

fx 0.149.0 "$B" "$A"
check 're-derive: the input p is the merge-base: ok' 0 "$(derive 0.150.0 "$A")"
check 're-derive: hands on the release branch tip, not P, for the checkout' "tip=$B" "$(cat "$tmp/derive.gho")"
# The GO binds to the tip tested: a pick since the dispatch moved the branch.
check 're-derive: a tip input other than the live branch tip fails' 1 "$(derive 0.150.0 "$A" '' '' "$C")"
contains '... and says where the branch is' "release/v0.150.0 is at $B, not at the tip this run was given ($C)" "$(cat "$tmp/derive.out")"
check '... hands on no tip' '' "$(cat "$tmp/derive.gho")"
check '... and compares nothing' 0 "$(grep -c compare "$GH_LOG")"
check 're-derive: the right tip with another p still fails' 1 "$(derive 0.150.0 "$C" '' '' "$B")"
check '... reads main VERSION, the branch, then the compare' 3 "$(calls)"
check '... compares the branch tip with main' yes "$(yn grep -qF "repos/made-up/repo/compare/main...$B" "$GH_LOG")"
check 're-derive: another p fails' 1 "$(derive 0.150.0 "$C")"
contains '... and says where the branch meets main' "meets main at $A, not at the p this run was given ($C)" "$(cat "$tmp/derive.out")"
fx 0.149.0 '' "$A"
check 're-derive: no release/v<version> fails' 1 "$(derive 0.150.0 "$A")"
contains '... saying so (a look-alike branch is not it)' 'release/v0.150.0 does not exist' "$(cat "$tmp/derive.out")"
check '... and compares nothing' 0 "$(grep -c compare "$GH_LOG")"
fx 0.150.0 "$B" "$A"
check 're-derive: a version not newer than main fails' 1 "$(derive 0.150.0 "$A")"
fx 0.151.0 "$B" "$A"
check 're-derive: a version older than main fails' 1 "$(derive 0.150.0 "$A")"
fx 0.149.0 "$B" "$A"
rm -f "$FX/compare"
check 're-derive: a failed compare fails' 1 "$(derive 0.150.0 "$A")"
fx 0.149.0 "$B" "not-a-sha"
check 're-derive: a merge-base that is not a SHA fails' 1 "$(derive 0.150.0 "$A")"
fx 'garbage' "$B" "$A"
check 're-derive: an unreadable main VERSION fails' 1 "$(derive 0.150.0 "$A")"
fx 0.149.0 "$B" "$A"
for bad in 0.150 0.150.00 v0.150.0 '0.150.0 ' '0.150.0;id' '0.150.0
0.151.0'; do
  check "re-derive: version '$bad' fails before any read" '1 0' "$(derive "$bad" "$A") $(calls)"
done
for bad in "${A:0:12}" "${A}a" "$(tr a A <<<"$A")" '' "$A
$B"; do
  check "re-derive: p '${bad:0:14}' fails before any read" '1 0' "$(derive 0.150.0 "$bad") $(calls)"
  check "re-derive: tip '${bad:0:14}' fails before any read" '1 0' "$(derive 0.150.0 "$A" '' '' "$bad") $(calls)"
done
check 're-derive: a run on another ref fails before any read' '1 0' "$(derive 0.150.0 "$A" refs/heads/release/v0.150.0) $(calls)"
check "re-derive: another branch's copy of the file fails" '1 0' \
  "$(derive 0.150.0 "$A" refs/heads/main made-up/repo/.github/workflows/release-qa.yml@refs/heads/feature) $(calls)"

# --- the GO line out of rows ---
step_run 'Pass on the GO line' >"$tmp/go.sh"
GO="dorkos-qa-go v1 repo=dork-labs/dorkos version=0.150.0 p=$A"
go() { # <go.txt contents>
  mkdir -p "$tmp/rt/rqa-out"
  printf '%s' "$1" >"$tmp/rt/rqa-out/go.txt"
  : >"$tmp/out"
  RUNNER_TEMP="$tmp/rt" GITHUB_OUTPUT="$tmp/out" VERSION=0.150.0 P="$A" bash "$tmp/go.sh" >/dev/null 2>&1
  echo "$? $(cat "$tmp/out")"
}
check 'go: the exact line passes on' "0 go=$GO" "$(go "$GO"$'\n')"
check 'go: another p is refused' '1 ' "$(go "dorkos-qa-go v1 repo=dork-labs/dorkos version=0.150.0 p=$B")"
check 'go: another version is refused' '1 ' "$(go "dorkos-qa-go v1 repo=dork-labs/dorkos version=0.150.1 p=$A")"
check 'go: another repo is refused' '1 ' "$(go "dorkos-qa-go v1 repo=made-up/repo version=0.150.0 p=$A")"
check 'go: a second line is refused' '1 ' "$(go "$GO"$'\nmore=1')"
check 'go: a leading space is refused' '1 ' "$(go " $GO")"
check 'go: an empty file is refused' '1 ' "$(go '')"
rm -f "$tmp/rt/rqa-out/go.txt"
check 'go: no go.txt is refused' '1 ' "$(: >"$tmp/out"; RUNNER_TEMP="$tmp/rt" GITHUB_OUTPUT="$tmp/out" VERSION=0.150.0 P="$A" bash "$tmp/go.sh" >/dev/null 2>&1; echo "$? $(cat "$tmp/out")")"

# --- go-record, against the stubbed gh ---
step_run 'Comment the GO line on the QA GO issue' >"$tmp/record.sh"
record() { # <GO>
  : >"$GH_LOG"
  rm -f "$FX/posted"
  PATH="$tmp/bin:$PATH" GITHUB_REPOSITORY=made-up/repo GITHUB_REF=refs/heads/main GITHUB_SERVER_URL=https://example.test \
    GITHUB_RUN_ID=42 VERSION=0.150.0 P="$A" GO="$1" bash "$tmp/record.sh" >"$tmp/record.out" 2>&1
  echo $?
}
jq -n --arg t "QA GO needed: v0.150.0 at $A" '[{number: 7, title: "QA GO needed: v0.150.0 at '"$B"'"},
  {number: 8, title: $t, pull_request: {}}, {number: 9, title: $t}]' >"$FX/issues"
echo '{"html_url": "https://example.test/issues/9#c1"}' >"$FX/comment"
check 'record: comments on the issue for this version and P' 0 "$(record "$GO")"
check '... issue 9, never the PR or the other P' yes "$(yn grep -qF -- '--method POST repos/made-up/repo/issues/9/comments' "$GH_LOG")"
check '... the GO line, then the run link' "body=$GO||Posted by the release-qa run https://example.test/made-up/repo/actions/runs/42" \
  "$(paste -sd'|' - <"$FX/posted")"
check '... and no provenance line, so the gate never counts it' no "$(yn grep -q 'provenance' "$FX/posted")"
check 'record: a GO for another P posts nothing' '1 0' "$(record "dorkos-qa-go v1 repo=dork-labs/dorkos version=0.150.0 p=$B") $(calls)"
check 'record: no GO posts nothing' '1 0' "$(record '') $(calls)"
check 'record: a GO with a second line posts nothing' '1 0' "$(record "$GO"$'\nx') $(calls)"
jq -n '[{number: 7, title: "QA GO needed: v0.149.0 at x"}]' >"$FX/issues"
check 'record: no open issue is a notice, not a failure' 0 "$(record "$GO")"
check '... and posts nothing' no "$(yn test -f "$FX/posted")"
contains '... saying the artifact is the record' '::notice::No open release-ok issue titled' "$(cat "$tmp/record.out")"
rm -f "$FX/issues"
check 'record: an unreadable issue list fails' 1 "$(record "$GO")"

echo "release-qa workflow fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
