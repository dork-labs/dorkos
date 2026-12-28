#!/usr/bin/env bash
# Fixture suite for scripts/release-record.sh and Release Publish's `record`
# job (DOR-5574, Security R4). The script runs against a stubbed `gh` (GH=...)
# that answers from files in a scenario directory and logs every call, so
# nothing reaches GitHub. Pinned: the exact calls in order, the exact public
# body and the words it never holds, the refusals of malformed arguments (before
# any call, without repeating the argument), the re-run that opens nothing new,
# the record kept when assigning fails, and the job's permissions. Needs bash
# and jq.
#
#   bash scripts/test-release-record.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SCRIPT=$repo_root/scripts/release-record.sh
WF=$repo_root/.github/workflows/release-publish.yml

if ! command -v jq >/dev/null 2>&1; then
  echo "release-record fixtures: needs jq on PATH" >&2
  exit 2
fi

tmp=$(mktemp -d -t release-record-test.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
pass=0
fail=0
P=0123456789abcdef0123456789abcdef01234567
R=dork-labs/dorkos

check() { # name, expected, actual
  if [ "$2" = "$3" ]; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    printf 'FAIL  %s\n        expected: %s\n        actual:   %s\n' "$1" "$2" "$3" >&2
  fi
}
# contains <name> <needle> <haystack>: the needle as one block.
contains() {
  if [[ "$3" == *"$2"* ]]; then pass=$((pass + 1)); else
    fail=$((fail + 1))
    printf 'FAIL  %s\n        missing: %s\n' "$1" "$2" >&2
  fi
}

# The stub: one log line per call (the body logged as <body>, its value kept in
# body), answers from the scenario's files.
cat >"$tmp/gh" <<'STUB'
#!/usr/bin/env bash
d=$STUB_DIR
line=''
for a in "$@"; do
  case "$a" in
    body=*) printf '%s' "${a#body=}" >"$d/body"; a='body=<body>' ;;
  esac
  line="$line $a"
done
echo "${line# }" >>"$d/log"
case "$*" in
  *--paginate*) [ -f "$d/list.fail" ] && exit 1; cat "$d/list.json" ;;
  "api repos/$REPO/labels/release-record") [ -f "$d/label.missing" ] && exit 1; echo '{}' ;;
  *"--method POST repos/$REPO/labels "*) [ -f "$d/labelpost.fail" ] && exit 1; echo '{}' ;;
  *"--method POST repos/$REPO/issues -f"*) [ -f "$d/open.fail" ] && exit 1; cat "$d/open.out" ;;
  *"/assignees "*) [ -f "$d/assign.fail" ] && exit 1; cat "$d/assign.out" ;;
  *"--method PATCH "*) [ -f "$d/close.fail" ] && exit 1; echo '{}' ;;
  "api repos/$REPO/actions/artifacts?name="*) [ -f "$d/art.fail" ] && exit 1; cat "$d/art.json" ;;
  "api repos/$REPO/actions/runs/"*) cat "$d/run-${2##*/}.json" ;;
  "run download "*)
    for ((i = 1; i <= $#; i++)); do [ "${!i}" = --dir ] && j=$((i + 1)) && dir=${!j}; done
    [ -f "$d/record-$3.json" ] && cp "$d/record-$3.json" "$dir/cut-record.json" ;;
  *) echo "stub gh: unexpected call: $*" >&2; exit 9 ;;
esac
STUB
chmod +x "$tmp/gh"

n=0
# scenario: a fresh directory with the defaults (no record yet, the label there,
# issue #42 opened and assigned). Edit its files, then `run`.
scenario() {
  n=$((n + 1))
  S=$tmp/s$n
  mkdir -p "$S"
  : >"$S/log"
  echo '[]' >"$S/list.json"
  echo 42 >"$S/open.out"
  echo true >"$S/assign.out"
  echo '{"artifacts": []}' >"$S/art.json"
}
# cut <run id> <event> <actor> <in version> <in p> <confirm> [<branch> [<workflow file>]]:
# a cut record for v1.2.3 from that run (newer ids are newer artifacts).
cut() {
  jq --argjson id "$1" --arg b "${7:-main}" '.artifacts += [{name: "daily-release-cut-v1.2.3", expired: false,
    created_at: "2026-12-01T10:00:\($id % 60 | tostring | if length == 1 then "0" + . else . end)Z", id: $id,
    workflow_run: {id: $id, head_branch: $b, repository_id: 1, head_repository_id: 1}}]' "$S/art.json" >"$S/a" &&
    mv "$S/a" "$S/art.json"
  jq -n --arg p ".github/workflows/${8:-daily-release.yml}" --arg b "${7:-main}" --arg r "$R" \
    '{path: $p, head_branch: $b, repository: {full_name: $r}}' >"$S/run-$1.json"
  jq -n --arg e "$2" --arg a "$3" --arg v "$4" --arg p "$5" --argjson c "$6" --arg id "$1" \
    '{event: $e, actor: $a, version: "1.2.3", p: "'"$P"'", run: $id, inputs: {version: $v, p: $p, confirm: $c}}' >"$S/record-$1.json"
}
out=''
rc=0
run() {
  out=$(STUB_DIR=$S GH=$tmp/gh REPO=${REPO_OVERRIDE-$R} OWNER_GITHUB_LOGIN=${LOGIN_OVERRIDE-daltonpryce} bash "$SCRIPT" "$@" 2>&1)
  rc=$?
}
log() { cat "$S/log"; }

L_LIST="api --paginate repos/$R/issues?labels=release-record&state=all&per_page=100"
L_ART="api repos/$R/actions/artifacts?name=daily-release-cut-v1.2.3&per_page=100"
L_LABEL="api repos/$R/labels/release-record"
L_LABEL_NEW="api --method POST repos/$R/labels -f name=release-record -f color=0e8a16 -f description=One closed issue per npm release"
L_OPEN="api --method POST repos/$R/issues -f title=Released v1.2.3 -f body=<body> -f labels[]=release-record --jq .number"
L_ASSIGN="api --method POST repos/$R/issues/42/assignees -f assignees[]=daltonpryce --jq [.assignees[].login] | index(\"daltonpryce\") != null"
L_CLOSE="api --method PATCH repos/$R/issues/42 -f state=closed -f state_reason=completed"

# --- a fresh record: the exact calls, in order, and the exact body ---
scenario
run 1.2.3 "$P" 9876543210
check 'fresh: exit 0' 0 "$rc"
check 'fresh: list, label, open, assign, close' \
  "$L_LIST"$'\n'"$L_ART"$'\n'"$L_LABEL"$'\n'"$L_OPEN"$'\n'"$L_ASSIGN"$'\n'"$L_CLOSE" "$(log)"
BODY="- Version: \`1.2.3\`
- Release point P: \`$P\`
- Run: [9876543210](https://github.com/$R/actions/runs/9876543210)
- Rollback: \`gh workflow run daily-release.yml --repo dork-labs/dorkos -f action=rollback -f bad_version=1.2.3\`"
check 'fresh: the exact body' "$BODY
- Dispatcher: none recorded (no daily-release cut record for v1.2.3)
- Inputs: none recorded" "$(cat "$S/body")"
check 'fresh: says what it recorded' 'Recorded v1.2.3: #42.' "$out"
check 'the body names no secret, environment or approver' '' \
  "$(grep -o -i -E 'secret|environment|\benv\b|npm-release|approv|reviewer|token|RELEASE_[A-Z]' "$S/body")"

# --- the dispatcher and the inputs (Security Q7), from the cut record ---
U=https://github.com/$R/actions/runs
tail2() { tail -n 2 "$S/body"; }
scenario
cut 501 workflow_dispatch alice 1.2.3 "$P" true
run 1.2.3 "$P" 9876543210
check 'dispatch: exit 0' 0 "$rc"
check 'dispatch: names the actor and every input' "- Dispatcher: \`alice\` (workflow_dispatch, cut run [501]($U/501))
- Inputs: version=\`1.2.3\`, p=\`$P\`, confirm=\`true\`" "$(tail2)"
check 'dispatch: the record downloads that run'"'"'s artifact only' yes \
  "$(grep -qxF "run download 501 --repo $R --name daily-release-cut-v1.2.3 --dir $(log | sed -n 's/^run download 501 .* --dir //p')" "$S/log" && echo yes || echo no)"
scenario
cut 502 workflow_dispatch bob '' '' false
run 1.2.3 "$P" 9876543210
check 'dispatch with no inputs: none for each' "- Dispatcher: \`bob\` (workflow_dispatch, cut run [502]($U/502))
- Inputs: version=none, p=none, confirm=\`false\`" "$(tail2)"
scenario
cut 503 schedule someone '' '' false
run 1.2.3 "$P" 9876543210
check 'a scheduled cut: no dispatcher, inputs none' "- Dispatcher: none (schedule, cut run [503]($U/503))
- Inputs: none (schedule)" "$(tail2)"
scenario
cut 504 workflow_run someone '' '' false
run 1.2.3 "$P" 9876543210
check 'a backstop cut: no dispatcher, inputs none' "- Dispatcher: none (backstop, cut run [504]($U/504))
- Inputs: none (backstop)" "$(tail2)"
scenario
cut 514 workflow_dispatch 'github-actions[bot]' '' '' false
run 1.2.3 "$P" 9876543210
check "a cut release-wake.yml resumed is a backstop, not a hand cut" "- Dispatcher: none (backstop, cut run [514]($U/514))
- Inputs: none (backstop)" "$(tail2)"
for given in "1.2.3||false" "|$P|false" "||true"; do
  IFS='|' read -r v p c <<<"$given"
  scenario
  cut 515 workflow_dispatch 'github-actions[bot]' "$v" "$p" "$c"
  run 1.2.3 "$P" 9876543210
  check "a bot cut that carried inputs names the bot and them ($given)" "- Dispatcher: \`github-actions[bot]\` (workflow_dispatch, cut run [515]($U/515))
- Inputs: version=${v:+\`}${v:-none}${v:+\`}, p=${p:+\`}${p:-none}${p:+\`}, confirm=\`$c\`" "$(tail2)"
done
scenario
cut 505 schedule someone '' '' false
cut 506 workflow_dispatch carol 1.2.3 '' false
run 1.2.3 "$P" 9876543210
contains 'the newest cut record wins' "- Dispatcher: \`carol\`" "$(tail2)"
scenario
cut 507 workflow_dispatch mallory 1.2.3 '' false my-branch
run 1.2.3 "$P" 9876543210
check 'a branch run'"'"'s artifact is never read' "- Dispatcher: none recorded (no daily-release cut record for v1.2.3)
- Inputs: none recorded" "$(tail2)"
check 'and its run is not even read' no "$(grep -qF 'actions/runs/507' "$S/log" && echo yes || echo no)"
scenario
cut 508 workflow_dispatch mallory 1.2.3 '' false main other.yml
run 1.2.3 "$P" 9876543210
check 'another workflow'"'"'s artifact is never downloaded' "none recorded no" \
  "$(tail2 | sed -n 's/^- Inputs: //p') $(grep -qF 'run download' "$S/log" && echo yes || echo no)"
# The cut record counts only for this release's P (Security, after #4958): a
# record an earlier cut of the same version left for another P names nobody.
Q=fedcba9876543210fedcba9876543210fedcba98
scenario
cut 510 workflow_dispatch mallory 1.2.3 "$Q" false
jq --arg q "$Q" '.p = $q' "$S/record-510.json" >"$S/r" && mv "$S/r" "$S/record-510.json"
run 1.2.3 "$P" 9876543210
check 'a record for another P: exit 0, the dispatcher and inputs unknown' "0 - Dispatcher: unknown (the newest cut record, cut run [510]($U/510), is for another release point)
- Inputs: unknown (the newest cut record is for another release point)" "$rc $(tail2)"
check 'a record for another P: its actor is never printed' no "$(grep -qF mallory "$S/body" && echo yes || echo no)"
contains 'a record for another P: a warning' '::warning::release-record: the newest cut record for v1.2.3 is for another release point' "$out"
scenario
cut 511 workflow_dispatch alice 1.2.3 '' false
cut 512 workflow_dispatch mallory 1.2.3 '' false
jq --arg q "$Q" '.p = $q' "$S/record-512.json" >"$S/r" && mv "$S/r" "$S/record-512.json"
run 1.2.3 "$P" 9876543210
check 'a newer record for another P: an older one for P is not used instead' 'unknown no no' \
  "$(tail2 | head -1 | sed 's/^- Dispatcher: \([a-z]*\).*/\1/') $(grep -qF alice "$S/body" && echo yes || echo no) $(grep -qF mallory "$S/body" && echo yes || echo no)"
# github.triggering_actor: shown only when a re-run was started by someone else.
scenario
cut 513 workflow_dispatch alice 1.2.3 '' false
jq '.triggering_actor = "bob"' "$S/record-513.json" >"$S/r" && mv "$S/r" "$S/record-513.json"
run 1.2.3 "$P" 9876543210
check 'a re-run by someone else: re-run by' "- Dispatcher: \`alice\` (workflow_dispatch, cut run [513]($U/513), re-run by \`bob\`)" "$(tail2 | head -1)"
scenario
cut 514 schedule someone '' '' false
jq '.triggering_actor = "bob"' "$S/record-514.json" >"$S/r" && mv "$S/r" "$S/record-514.json"
run 1.2.3 "$P" 9876543210
check 'a re-run of a scheduled cut: re-run by' "- Dispatcher: none (schedule, cut run [514]($U/514), re-run by \`bob\`)" "$(tail2 | head -1)"
for by in alice ''; do
  scenario
  cut 515 workflow_dispatch alice 1.2.3 '' false
  jq --arg b "$by" '.triggering_actor = $b' "$S/record-515.json" >"$S/r" && mv "$S/r" "$S/record-515.json"
  run 1.2.3 "$P" 9876543210
  check "triggering_actor '$by': no re-run shown" "- Dispatcher: \`alice\` (workflow_dispatch, cut run [515]($U/515))" "$(tail2 | head -1)"
done
for bad in '.actor = "a b"' '.event = "push"' '.inputs.version = "v1.2.3"' '.inputs.p = "abc"' \
  '.inputs.confirm = "yes"' '.version = "1.2.4"' '.run = "1"' '.p = "abc"' '.triggering_actor = "a b"' \
  '.triggering_actor = 5'; do
  scenario
  cut 509 workflow_dispatch alice 1.2.3 '' false
  jq "$bad" "$S/record-509.json" >"$S/r" && mv "$S/r" "$S/record-509.json"
  run 1.2.3 "$P" 9876543210
  check "a malformed cut record ($bad): still recorded, says so" "0 - Inputs: could not be read" "$rc $(tail -n 1 "$S/body")"
done
contains 'a malformed record: a warning' '::warning::release-record: the cut record for v1.2.3 could not be read' "$out"
scenario
touch "$S/art.fail"
run 1.2.3 "$P" 9876543210
check 'the lookup fails: still opened and closed' "0 - Dispatcher: could not be read (the cut record for v1.2.3)" "$rc $(tail2 | head -1)"

# --- the label is created when missing, and nothing opens without it ---
scenario
touch "$S/label.missing"
run 1.2.3 "$P" 9876543210
check 'no label: exit 0' 0 "$rc"
check 'no label: created before the issue' \
  "$L_LIST"$'\n'"$L_ART"$'\n'"$L_LABEL"$'\n'"$L_LABEL_NEW"$'\n'"$L_OPEN"$'\n'"$L_ASSIGN"$'\n'"$L_CLOSE" "$(log)"
scenario
touch "$S/label.missing" "$S/labelpost.fail"
run 1.2.3 "$P" 9876543210
check 'label cannot be made: exit 1' 1 "$rc"
check 'label cannot be made: no issue opened' "$L_LIST"$'\n'"$L_ART"$'\n'"$L_LABEL"$'\n'"$L_LABEL_NEW" "$(log)"

# --- assigning is best effort: the record is still opened and closed ---
scenario
touch "$S/assign.fail"
run 1.2.3 "$P" 9876543210
check 'assign fails: exit 0' 0 "$rc"
check 'assign fails: still closed' "$L_LIST"$'\n'"$L_ART"$'\n'"$L_LABEL"$'\n'"$L_OPEN"$'\n'"$L_ASSIGN"$'\n'"$L_CLOSE" "$(log)"
contains 'assign fails: a warning' '::warning::release-record: #42 was not assigned to daltonpryce.' "$out"
scenario
echo false >"$S/assign.out"
run 1.2.3 "$P" 9876543210
check 'assignee dropped: exit 0' 0 "$rc"
check 'assignee dropped: still closed' "$L_CLOSE" "$(log | tail -n 1)"
contains 'assignee dropped: a warning' '::warning::release-record: #42 was not assigned' "$out"
scenario
LOGIN_OVERRIDE='' run 1.2.3 "$P" 9876543210
check 'no owner login: fails' 1 "$rc"
check 'no owner login: no assign call, the record still kept' "$L_LIST"$'\n'"$L_ART"$'\n'"$L_LABEL"$'\n'"$L_OPEN"$'\n'"$L_CLOSE" "$(log)"
contains 'no owner login: an error naming the variable' 'OWNER_GITHUB_LOGIN is empty or not a GitHub login' "$out"
scenario
LOGIN_OVERRIDE='not a login' run 1.2.3 "$P" 9876543210
check 'malformed owner login: fails, record kept' "1 $L_CLOSE" "$rc $(log | tail -n 1)"

# --- a re-run opens nothing new ---
scenario
printf '%s\n' '[{"number":5,"title":"Released v1.2.30","state":"closed"}]' \
  '[{"number":7,"title":"Released v1.2.3","state":"closed","pull_request":{}},{"number":9,"title":"Released v1.2.3","state":"closed"}]' \
  >"$S/list.json"
run 1.2.3 "$P" 9876543210
check 'recorded (second page): exit 0' 0 "$rc"
check 'recorded: only the listing' "$L_LIST" "$(log)"
check 'recorded: names the record' 'v1.2.3 is already recorded: #9.' "$out"
scenario
echo '[{"number":9,"title":"Released v1.2.3","state":"open"}]' >"$S/list.json"
run 1.2.3 "$P" 9876543210
check 'recorded but open: exit 0' 0 "$rc"
check 'recorded but open: closed, nothing opened' \
  "$L_LIST"$'\n'"api --method PATCH repos/$R/issues/9 -f state=closed -f state_reason=completed" "$(log)"
scenario
printf '%s\n' '[{"number":5,"title":"Released v1.2.30","state":"closed"},{"number":7,"title":"Released v1.2.3","state":"open","pull_request":{}}]' >"$S/list.json"
run 1.2.3 "$P" 9876543210
check 'a near title or a pull request is no record' "$L_OPEN" "$(log | sed -n 4p)"

# --- a failed call fails the step, and stops there ---
scenario
touch "$S/list.fail"
run 1.2.3 "$P" 9876543210
check 'listing fails: exit 1' 1 "$rc"
check 'listing fails: nothing opened' "$L_LIST" "$(log)"
scenario
touch "$S/open.fail"
run 1.2.3 "$P" 9876543210
check 'open fails: exit 1' 1 "$rc"
check 'open fails: no assign or close' "$L_OPEN" "$(log | tail -n 1)"
scenario
echo null >"$S/open.out"
run 1.2.3 "$P" 9876543210
check 'open gives no number: exit 1' 1 "$rc"
check 'open gives no number: no assign or close' "$L_OPEN" "$(log | tail -n 1)"
scenario
touch "$S/close.fail"
run 1.2.3 "$P" 9876543210
check 'close fails: exit 1' 1 "$rc"

# --- malformed arguments: refused before any call, never repeated ---
refused() { # name, then the arguments
  local name=$1
  shift
  scenario
  run "$@"
  check "$name: exit 2" 2 "$rc"
  check "$name: no call" '' "$(log)"
  local arg echoed=no
  for arg in "$@" "${REPO_OVERRIDE-}"; do
    [ "${#arg}" -ge 3 ] && [[ "$out" == *"$arg"* ]] && echoed=yes
  done
  check "$name: no argument repeated" no "$echoed"
}
refused 'version with a v' v1.2.3 "$P" 1
refused 'version with two parts' 1.2 "$P" 1
refused 'version with a leading zero' 01.2.3 "$P" 1
refused 'version with a suffix' 1.2.3-zz "$P" 1
refused 'version with a newline' $'1.2.3\nzz' "$P" 1
refused 'P too short' 1.2.3 "${P:0:39}" 1
refused 'P too long' 1.2.3 "${P}0" 1
refused 'P upper case' 1.2.3 "$(tr a-f A-F <<<"$P")" 1
refused 'P not hex' 1.2.3 "${P:0:38}zz" 1
refused 'run id zero' 1.2.3 "$P" 0
refused 'run id not a number' 1.2.3 "$P" 12zz
refused 'run id negative' 1.2.3 "$P" -5
refused 'too few arguments' 1.2.3 "$P"
refused 'too many arguments' 1.2.3 "$P" 1 zz
REPO_OVERRIDE='' refused 'no REPO' 1.2.3 "$P" 1
REPO_OVERRIDE='dork-labs/dorkos/zz' refused 'REPO not owner/name' 1.2.3 "$P" 1
check 'a refusal says which argument' yes \
  "$(scenario; run 1.2.3 "$P" 12zz; grep -F -- 'the run id is not a number.' <<<"$out" >/dev/null && echo yes || echo no)"

# --- the job: after a successful publish, issues write only, no secret ---
job() { awk -v j="  $1:" '$0 == j {on = 1; print; next} on && /^  [A-Za-z0-9_-]+:$/ {exit} on' "$WF"; }
rec=$(job record)
check 'the record job is there' yes "$([ "$(wc -l <<<"$rec")" -gt 8 ] && echo yes || echo no)"
contains 'record runs after publish, on main' $'    needs: publish\n    if: github.ref == \'refs/heads/main\'\n' "$rec"
check 'record runs only when publish succeeded' no \
  "$(grep -E 'always\(\)|failure\(\)|cancelled\(\)|continue-on-error' <<<"$rec" >/dev/null && echo yes || echo no)"
contains 'record: contents read and issues write, nothing else' \
  $'    permissions:\n      contents: read\n      actions: read\n      issues: write\n    steps:' "$rec"
check 'record: one permissions block' 1 "$(grep -c 'permissions:' <<<"$rec")"
check 'record names no secret, environment or id-token' no \
  "$(grep -i -E 'secrets\.|environment:|id-token|RELEASE_APPROVER' <<<"$rec" >/dev/null && echo yes || echo no)"
contains 'record: the workflow token only' '          GH_TOKEN: ${{ github.token }}' "$rec"
contains "record: main's copy of the script only" \
  $'          ref: ${{ github.sha }}\n          persist-credentials: false\n          sparse-checkout: scripts/release-record.sh\n' "$rec"
check 'record: no expression inside a run line' no \
  "$(grep -E '^ +run: .*\$\{\{' <<<"$rec" >/dev/null && echo yes || echo no)"
contains 'record: inputs reach the script through env' \
  'run: bash scripts/release-record.sh "$RELEASE_VERSION" "$RELEASE_BASE" "$GITHUB_RUN_ID"' "$rec"
# RELEASE_BASE is P only because gate refuses unless they are equal.
contains 'gate holds RELEASE_BASE to the proven P' \
  '[[ "$P" =~ ^[0-9a-f]{40}$ && "$P" == "$RELEASE_BASE" ]]' "$(job gate)"
contains 'publish needs gate' '    needs: [prepare, gate, smoke]' "$(job publish)"

echo "release-record fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
