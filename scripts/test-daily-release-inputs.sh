#!/usr/bin/env bash
# shellcheck disable=SC2016 # the rows look for literal `$` and ${{ }}
# Fixture suite for the manual release's dispatch inputs (DOR-5123, Security
# Q7): `inputs`, `inputs-cut` and `inputs-pin` in
# scripts/release/daily-release-inputs.sh, through a stubbed gh, npm and
# release gate; the plan job's decide and pick steps run as written in
# .github/workflows/daily-release.yml; and `slot-done`, the day's marker a
# dispatched cut writes (Q2), its condition evaluated for each case. Needs
# bash, jq and node.
#
#   bash scripts/test-daily-release-inputs.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SCRIPT=$repo_root/scripts/daily-release.sh
wf=$repo_root/.github/workflows/daily-release.yml
tmp=$(mktemp -d -t daily-release-inputs.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
pass=0
fail=0
P=0123456789abcdef0123456789abcdef01234567
Q=fedcba9876543210fedcba9876543210fedcba98

check() {
  if [ "$2" = "$3" ]; then pass=$((pass + 1)); else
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

# --- stubs: npm's latest (NPM_ANSWER), the tags (TAGS, one X.Y.Z a line) and
# a gate that ships only the SHAs in SHIP. Every call is logged.
cat >"$tmp/npm" <<'STUB'
#!/usr/bin/env bash
echo "npm $*" >>"$LOG"
[ "$*" = 'view dorkos dist-tags.latest' ] && [ -n "${NPM_ANSWER:-}" ] && { echo "$NPM_ANSWER"; exit 0; }
exit 1
STUB
cat >"$tmp/gh" <<'STUB'
#!/usr/bin/env bash
echo "gh $*" >>"$LOG"
case "$*" in
  *"matching-refs/tags/v"*) [ -n "${TAGS_FAIL:-}" ] && exit 1; for t in $TAGS; do echo "refs/tags/v$t"; done ;;
  *) exit 1 ;;
esac
STUB
cat >"$tmp/gate" <<'STUB'
case "$1" in
  facts) echo "gate facts $2 $3" >>"$LOG"; echo "$3" ;;
  decide) if grep -qxF "$(cat "$2")" <<<"${SHIP:-}"; then echo SHIP; else echo 'REFUSE not green in the merge queue'; fi ;;
esac
STUB
chmod +x "$tmp/npm" "$tmp/gh"
export NPM=$tmp/npm GH=$tmp/gh GATE=$tmp/gate LOG=$tmp/log REPO=made-up/repo
unset ACTION REHEARSE RESPECT_SLOT GITHUB_REF BAD_VERSION IN_VERSION IN_P IN_CONFIRM NPM_ANSWER TAGS TAGS_FAIL SHIP
out=''
rc=0
# go <subcommand> [args]: runs it; sets out (stdout and stderr) and rc.
go() {
  : >"$LOG"
  out=$("$SCRIPT" "$@" 2>&1)
  rc=$?
}

# --- `inputs`: the shapes, before anything is read ---
shape() { # <name> <expected rc> <env assignments...>
  local name=$1 want=$2
  shift 2
  out=$(env "$@" "$SCRIPT" inputs 2>&1)
  rc=$?
  check "inputs: $name" "$want" "$rc"
}
shape 'no inputs: accepted' 0 ACTION=cut
shape 'version 1.2.3: accepted' 0 ACTION=cut IN_VERSION=1.2.3
shape 'version 0.0.0: accepted (the floor is inputs-cut'"'"'s)' 0 ACTION=cut IN_VERSION=0.0.0
for bad in 01.2.3 1.02.3 1.2.03 v1.2.3 1.2 1.2.3.4 1.2.3-rc.1 ' ' ' 1.2.3' '1.2.3 ' $'1.2.3\n1.2.4' x; do
  shape "version '$bad': refused" 1 ACTION=cut "IN_VERSION=$bad"
  check "inputs: version '$bad': the refusal does not repeat it" no \
    "$({ [ "$bad" != ' ' ] && grep -qF -- "$bad" <<<"$out"; } && echo yes || echo no)"
done
contains 'inputs: a bad version says what is wanted' '::error::daily-release: version must be a plain X.Y.Z version, with no v and no leading zero. Nothing was read.' "$out"
shape "p of 40 hex: accepted" 0 ACTION=cut "IN_P=$P"
for bad in "${P:0:39}" "${P}0" "$(tr a-f A-F <<<"$P")" "${P:0:38}zz" "v$P" ' '; do
  shape "p '$bad': refused" 1 ACTION=cut "IN_P=$bad"
done
contains 'inputs: a bad p says what is wanted, without it' '::error::daily-release: p must be a full 40-character lowercase commit SHA. Nothing was read.' "$out"
shape 'confirm=true: accepted' 0 ACTION=cut IN_CONFIRM=true
shape 'confirm=false: accepted' 0 ACTION=cut IN_CONFIRM=false
shape 'confirm=yes: refused' 1 ACTION=cut IN_CONFIRM=yes
for action in advance rollback; do
  extra=()
  [ "$action" = rollback ] && extra=(BAD_VERSION=0.142.0)
  shape "action=$action with version: refused" 1 "ACTION=$action" ${extra[@]+"${extra[@]}"} IN_VERSION=1.2.3
  contains "action=$action: says why" "version, p and confirm go with action=cut only, not action=$action." "$out"
  shape "action=$action with p: refused" 1 "ACTION=$action" ${extra[@]+"${extra[@]}"} "IN_P=$P"
  shape "action=$action with confirm=true: refused" 1 "ACTION=$action" ${extra[@]+"${extra[@]}"} IN_CONFIRM=true
  shape "action=$action with confirm=false only: accepted" 0 "ACTION=$action" ${extra[@]+"${extra[@]}"} IN_CONFIRM=false
done
shape 'a rollback needs bad_version as X.Y.Z' 1 ACTION=rollback BAD_VERSION=v0.142.0
check 'and never repeats it' no "$(grep -qF v0.142.0 <<<"$out" && echo yes || echo no)"
shape 'a rehearsal with action=advance: refused' 1 REHEARSE=true ACTION=advance
shape 'a rehearsal with a bad_version: refused' 1 REHEARSE=true ACTION=cut BAD_VERSION=0.142.0
shape 'a rehearsal may carry version, p and confirm (it plans the same cut)' 0 REHEARSE=true ACTION=cut \
  IN_VERSION=1.0.0 "IN_P=$P" IN_CONFIRM=true
check 'inputs reads nothing' 0 "$(: >"$LOG"; IN_VERSION=1.2.3 ACTION=cut "$SCRIPT" inputs >/dev/null 2>&1; grep -c . "$LOG")"
# respect_slot: the Mac timer's dispatch, action=cut alone (Security's plan read, Dec 17).
shape 'respect_slot=true alone: accepted' 0 ACTION=cut RESPECT_SLOT=true GITHUB_REF=refs/heads/main
shape 'respect_slot=false: accepted' 0 ACTION=cut RESPECT_SLOT=false
shape 'respect_slot with confirm=false (the default GitHub sends): accepted' 0 ACTION=cut RESPECT_SLOT=true GITHUB_REF=refs/heads/main IN_CONFIRM=false
shape 'respect_slot=yes: refused' 1 ACTION=cut RESPECT_SLOT=yes
shape 'respect_slot with version: refused' 1 ACTION=cut RESPECT_SLOT=true GITHUB_REF=refs/heads/main IN_VERSION=1.2.3
contains 'respect_slot: says why, without the version' 'respect_slot goes with action=cut alone: no version, p, confirm, rehearse or bad_version. Nothing was read.' "$out"
check 'respect_slot: the refusal does not repeat the version' no "$(grep -qF 1.2.3 <<<"$out" && echo yes || echo no)"
shape 'respect_slot with p: refused' 1 ACTION=cut RESPECT_SLOT=true GITHUB_REF=refs/heads/main "IN_P=$P"
shape 'respect_slot with confirm=true: refused' 1 ACTION=cut RESPECT_SLOT=true GITHUB_REF=refs/heads/main IN_CONFIRM=true
shape 'respect_slot with rehearse: refused' 1 ACTION=cut RESPECT_SLOT=true GITHUB_REF=refs/heads/main REHEARSE=true
shape 'respect_slot with action=advance: refused' 1 ACTION=advance RESPECT_SLOT=true GITHUB_REF=refs/heads/main
shape 'respect_slot with a rollback: refused' 1 ACTION=rollback RESPECT_SLOT=true GITHUB_REF=refs/heads/main BAD_VERSION=0.142.0
shape 'respect_slot on another ref: refused' 1 ACTION=cut RESPECT_SLOT=true GITHUB_REF=refs/heads/my-branch
contains 'respect_slot off main: says why' 'respect_slot runs only on main. Nothing was read.' "$out"
shape 'respect_slot with no ref: refused' 1 ACTION=cut RESPECT_SLOT=true
shape 'a hand dispatch on another ref is not this check'"'"'s business' 0 ACTION=cut GITHUB_REF=refs/heads/my-branch
check 'respect_slot: inputs reads nothing' 0 "$(: >"$LOG"; RESPECT_SLOT=true GITHUB_REF=refs/heads/main ACTION=cut "$SCRIPT" inputs >/dev/null 2>&1; grep -c . "$LOG")"

# --- `inputs-cut`: only on CUT; the version above npm and the highest tag ---
export NPM_ANSWER=0.141.0 TAGS='0.99.0 0.140.1 0.141.0'
cut_with() { # <decision> <env assignments...>
  local d=$1
  shift
  : >"$LOG"
  out=$(env "$@" "$SCRIPT" inputs-cut "$d" 2>&1)
  rc=$?
}
cut_with CUT
check 'no inputs: accepted, nothing read' '0 0' "$rc $(grep -c . "$LOG")"
cut_with CUT IN_VERSION=0.142.0
check 'version above both: accepted' 0 "$rc"
check 'it read npm latest and the tags' 'yes yes' \
  "$(grep -qxF 'npm view dorkos dist-tags.latest' "$LOG" && echo yes) $(grep -qF 'matching-refs/tags/v' "$LOG" && echo yes)"
cut_with CUT IN_VERSION=0.141.1
check 'the next patch: accepted' 0 "$rc"
cut_with CUT IN_VERSION=0.141.0
check 'version equal to npm latest: refused' 1 "$rc"
contains 'and says the floor' "version must be above 0.141.0, npm's latest dorkos." "$out"
cut_with CUT IN_VERSION=0.140.9
check 'version below npm latest: refused' 1 "$rc"
cut_with CUT IN_VERSION=0.141.5 TAGS='0.141.0 0.142.0'
check 'version above npm but below the highest tag: refused' 1 "$rc"
contains 'and names the tag' 'version must be above v0.142.0, the highest vX.Y.Z tag.' "$out"
cut_with CUT IN_VERSION=0.142.0 TAGS='0.141.0 0.142.0'
check 'version equal to the highest tag: refused' 1 "$rc"
cut_with CUT IN_VERSION=0.142.0 NPM_ANSWER=0.143.0 TAGS='0.141.0'
check 'version above the tag but below npm: refused' 1 "$rc"
cut_with CUT IN_VERSION=0.141.10 TAGS='0.141.0 0.141.9'
check 'tags compare as numbers, not text (0.141.10 > 0.141.9)' 0 "$rc"
cut_with CUT IN_VERSION=0.141.10 NPM_ANSWER=0.141.9 TAGS='0.141.10 0.141.9'
check 'the highest tag by number, wherever it is listed: refused at it' 1 "$rc"
contains 'and names it' 'version must be above v0.141.10, the highest vX.Y.Z tag.' "$out"
cut_with CUT IN_VERSION=1.0.0
check 'a major without confirm: refused' 1 "$rc"
contains 'and says how' 'version is a major release above 0.141.0; dispatch it again with confirm=true.' "$out"
cut_with CUT IN_VERSION=1.0.0 IN_CONFIRM=false
check 'a major with confirm=false: refused' 1 "$rc"
cut_with CUT IN_VERSION=1.0.0 IN_CONFIRM=true
check 'a major with confirm=true: accepted' 0 "$rc"
cut_with CUT IN_VERSION=0.200.0
check 'a minor jump in the same major needs no confirm' 0 "$rc"
cut_with CUT IN_VERSION=1.0.0 IN_CONFIRM=true NPM_ANSWER=''
check 'npm unreadable: exit 2, never accepted' 2 "$rc"
cut_with CUT IN_VERSION=1.0.0 IN_CONFIRM=true TAGS_FAIL=1
check 'tags unreadable: exit 2' 2 "$rc"
cut_with CUT IN_VERSION=0.142.0 TAGS=''
check 'no vX.Y.Z tag at all: exit 2' 2 "$rc"
check 'a refusal never repeats the version' no \
  "$(cut_with CUT IN_VERSION=0.140.9; grep -qF 0.140.9 <<<"$out" && echo yes || echo no)"
# In flight (Security, t2d): a dispatch that carries version or p is refused
# unless the plan decided CUT, never applied to a resumed cut or a rollback.
cut_with "RESUME 0.142.0 $Q" IN_VERSION=0.143.0
check 'version while a RESUME is pending: refused' 1 "$rc"
contains 'and says why' 'release/v0.142.0 is in flight, waiting to resume; a resumed cut keeps its own P and version.' "$out"
cut_with "RESUME 0.142.1 $Q" "IN_P=$P"
check 'p while a rollback'"'"'s cut waits to resume: refused' 1 "$rc"
cut_with "ROLLBACK 0.142.0 0.141.0 $Q" "IN_P=$P"
check 'p with a rollback: refused' 1 "$rc"
contains 'and says why' 'a rollback ships only P_prev at the next patch; version and p are refused with it.' "$out"
for d in 'TAG 0.142.0' 'PUBLISH 0.142.0' 'WAIT the release PR #8 for v0.142.0 is open' 'NONE no release in flight' \
  'REFUSE unreadable: npm latest' 'HOMEBREW 0.141.0'; do
  cut_with "$d" IN_VERSION=0.143.0
  check "version while the plan decided ${d%% *}: refused" 1 "$rc"
  cut_with "$d" "IN_P=$P"
  check "p while the plan decided ${d%% *}: refused" 1 "$rc"
done
contains 'and names the step' 'this run decided HOMEBREW. Dispatch without them.' "$out"
cut_with "RESUME 0.142.0 $Q" IN_CONFIRM=true
check 'confirm alone changes nothing, so a RESUME goes on' 0 "$rc"
check 'an in-flight refusal reads nothing' 0 "$(cut_with 'TAG 0.142.0' IN_VERSION=0.143.0; grep -c . "$LOG")"

# --- `inputs-pin`: p must SHIP in release-gate.sh ---
go inputs-pin CUT 0.141.0 "$P"
check 'p the gate refuses: refused' 1 "$rc"
contains 'and gives the gate'"'"'s reason' 'release-gate.sh does not ship the commit p names: the gate refuses 0123456789ab: not green in the merge queue' "$out"
check 'the gate was asked about p itself' "gate facts 0.141.0 $P" "$(grep '^gate facts' "$LOG")"
SHIP=$P go inputs-pin CUT 0.141.0 "$P"
check 'p the gate ships: P <p>' "0 P $P" "$rc $out"
SHIP=$P go inputs-pin "RESUME 0.142.0 $Q" 0.141.0 "$P"
check 'p on a RESUME, even one that ships: refused, the gate not asked' '1 0' "$rc $(grep -c . "$LOG")"
SHIP=$P go inputs-pin "ROLLBACK 0.142.0 0.141.0 $Q" 0.141.0 "$P"
check 'p on a ROLLBACK: refused' 1 "$rc"
for args in "CUT 0.141.0 ${P:0:12}" "CUT v0.141.0 $P" "CUT 0.141.0"; do
  # shellcheck disable=SC2086 # the words are the arguments
  go inputs-pin $args
  check "inputs-pin usage: $args" 2 "$rc"
done

# --- the plan job's steps, run as written: main's real inputs check, the
# rest of daily-release.sh stubbed (decide answers $STUB_DECISION) ---
step_run() { awk -v n="      - name: $1" '$0 == n {s = 1; next} s && /^      - / {exit}
  s && /^        run: \|/ {on = 1; next} on && $0 != "" && !/^          / {exit} on {sub(/^          /, ""); print}' "$wf"; }
mkdir -p "$tmp/job/tools/scripts"
printf '#!/usr/bin/env bash\ncase "$1" in inputs*) exec bash %s "$@" ;; esac\necho "$1" >>"%s/called"\n[ "$1" = facts ] && echo "{\\"previous\\":\\"0.141.0\\"}"\n[ "$1" = decide ] && echo "$STUB_DECISION"\n[ "$1" = pick ] && echo "P %s"\nexit 0\n' \
  "$SCRIPT" "$tmp" "$Q" >"$tmp/job/tools/scripts/daily-release.sh"
step_run 'Read the state and decide the next step' >"$tmp/decide.sh"
step_run 'Pick the release point P' >"$tmp/pick.sh"
check 'the decide and pick steps were found' yes "$([ -s "$tmp/decide.sh" ] && [ -s "$tmp/pick.sh" ] && echo yes || echo no)"
decide() { # <decision> <env assignments...>: rc, then the calls made
  local d=$1
  shift
  rm -f "$tmp/called"
  : >"$tmp/o"
  (cd "$tmp/job" && env ACTION=cut REHEARSE='' BAD_VERSION='' IN_VERSION='' IN_P='' IN_CONFIRM=false "$@" \
    STUB_DECISION="$d" RUNNER_TEMP=$tmp GITHUB_OUTPUT=$tmp/o bash "$tmp/decide.sh" >"$tmp/d.out" 2>&1)
  echo "$? $(paste -sd' ' - 2>/dev/null <"$tmp/called")"
}
check 'decide: a cron run, no inputs' '0 facts decide' "$(decide CUT)"
check 'decide: a dispatch with a version above both' '0 facts decide' "$(decide CUT IN_VERSION=0.142.0)"
check 'decide: decision written' 'decision=CUT' "$(grep '^decision=' "$tmp/o")"
check 'decide: a malformed version is refused before facts' '1 ' "$(decide CUT IN_VERSION=v0.142.0)"
check 'decide: version with action=advance is refused before facts' '1 ' "$(decide CUT ACTION=advance IN_VERSION=0.142.0)"
check 'decide: p with action=rollback is refused before facts' '1 ' "$(decide CUT ACTION=rollback BAD_VERSION=0.142.0 IN_P=$P)"
check 'decide: version while a RESUME is pending: refused after decide, no output' '1 facts decide 0' \
  "$(decide "RESUME 0.142.0 $Q" IN_VERSION=0.143.0) $(grep -c '^decision=' "$tmp/o")"
check 'decide: p while a rollback is decided: refused' '1 facts decide' "$(decide "ROLLBACK 0.142.0 0.141.0 $Q" IN_P=$P)"
check 'decide: a version equal to npm latest: refused' '1 facts decide' "$(decide CUT IN_VERSION=0.141.0)"
check 'decide: a RESUME with no inputs goes on' '0 facts decide' "$(decide "RESUME 0.142.0 $Q")"
check 'decide: the Mac timer'"'"'s dispatch goes on' '0 facts decide' "$(decide CUT RESPECT_SLOT=true GITHUB_REF=refs/heads/main)"
check 'decide: respect_slot with a version is refused before facts' '1 ' "$(decide CUT RESPECT_SLOT=true GITHUB_REF=refs/heads/main IN_VERSION=0.142.0)"
pick() { # <decision> <IN_P>: rc and the pick written
  rm -f "$tmp/called"
  : >"$tmp/o"
  (cd "$tmp/job" && env DECISION="$1" IN_P="$2" PREVIOUS=0.141.0 RUNNER_TEMP=$tmp GITHUB_OUTPUT=$tmp/o \
    bash "$tmp/pick.sh" >/dev/null 2>&1)
  echo "$? $(sed -n 's/^p=//p' "$tmp/o")"
}
check 'pick: no p, the automatic pick' "0 $Q" "$(pick CUT '')"
check 'pick: a p the gate ships replaces the pick' "0 $P" "$(SHIP=$P pick CUT "$P")"
check 'pick: the automatic pick was not asked' no "$(grep -qx pick "$tmp/called" 2>/dev/null && echo yes || echo no)"
check 'pick: a p the gate refuses fails the step, no P' '1 ' "$(pick CUT "$P")"
check 'pick: a p on a RESUME fails the step' '1 ' "$(SHIP=$P pick "RESUME 0.142.0 $Q" "$P")"

# --- the wiring ---
job() { awk -v j="  $1:" '$0 == j {on = 1; print; next} on && /^  [A-Za-z0-9_-]+:$/ {exit} on' "$wf"; }
inputs_block=$(awk '/^  workflow_dispatch:$/ {on = 1} on && /^permissions:/ {exit} on' "$wf")
contains 'the version input is a string' $'      version:\n        description:' "$inputs_block"
contains 'p is a string' $'      p:\n        description: \'cut only: the commit to release, 40 hex; release-gate.sh must let it be cut. Empty picks it\'\n        type: string' "$inputs_block"
contains 'confirm is a boolean, false by default' $'      confirm:\n        description: \'cut only: true to allow a version that is a new major\'\n        default: false\n        type: boolean' "$inputs_block"
for i in version p confirm; do
  check "inputs.$i reaches a run only through env" 0 \
    "$(grep -F "inputs.$i" "$wf" | grep -cvE "^ +IN_[A-Z]+: \\\$\\{\\{ inputs\\.$i \\}\\}$")"
done
contains 'respect_slot is a boolean, false by default' $'      respect_slot:\n        description: \'the Mac timer: cut only, no other input; does nothing before the slot or once it is done\'\n        default: false\n        type: boolean' "$inputs_block"
check 'inputs.respect_slot reaches a run only through env (and the due and plan conditions)' 0 \
  "$(grep -F 'inputs.respect_slot' "$wf" | grep -cvE '^ +(RESPECT_SLOT: \$\{\{ inputs\.respect_slot \}\}|if: .*inputs\.respect_slot|\(\(github\.event_name .*!inputs\.respect_slot\).*)$')"
contains 'the decide step reads respect_slot' '          RESPECT_SLOT: ${{ inputs.respect_slot }}' "$(job plan)"
contains 'the cut reads respect_slot for its record' '      RESPECT_SLOT: ${{ inputs.respect_slot }}' "$(job cut)"

# --- due and plan: which runs wait for the slot, evaluated with node ---
# cond_of <job>: the job's `if:`, one line (a folded >- block or a single line).
cond_of() {
  local j
  j=$(job "$1")
  if grep -q '^    if: >-$' <<<"$j"; then
    awk '/^    if: >-$/ {on = 1; next} on && /^    [a-z-]+:/ {exit} on' <<<"$j" | tr '\n' ' '
  else
    sed -n 's/^    if: //p' <<<"$j"
  fi
}
gate() { # <expr> <event> <respect_slot> <due>: runs or skips
  node -e '
    const [expr, event, slot, due] = process.argv.slice(1);
    const js = expr.replace(/!cancelled\(\)/g, "true").replace(/==/g, "===").replace(/!===/g, "!==")
      .replace(/github\.ref/g, "\"refs/heads/main\"").replace(/github\.event_name/g, "ctx.event")
      .replace(/inputs\.respect_slot/g, "ctx.slot").replace(/needs\.due\.outputs\.due/g, "ctx.due")
      .replace(/\x27/g, "\"");
    const ctx = { event, slot: slot === "true", due };
    console.log(Function("ctx", "return (" + js + ")")(ctx) ? "runs" : "skips");
  ' "$@"
}
due_if=$(cond_of due)
plan_if=$(cond_of plan)
check 'due: the condition was read' yes "$(grep -qF 'inputs.respect_slot' <<<"$due_if" && echo yes || echo no)"
check 'due: the cron asks it' runs "$(gate "$due_if" schedule false '')"
check 'due: the backstop asks it' runs "$(gate "$due_if" workflow_run false '')"
check 'due: the Mac timer'"'"'s dispatch asks it' runs "$(gate "$due_if" workflow_dispatch true '')"
check 'due: a hand dispatch skips it' skips "$(gate "$due_if" workflow_dispatch false '')"
check 'plan: a hand dispatch runs at once' runs "$(gate "$plan_if" workflow_dispatch false '')"
check 'plan: the Mac timer at the slot (due) runs' runs "$(gate "$plan_if" workflow_dispatch true true)"
check 'plan: the Mac timer once the slot is done, or before it (not due): stops at due' skips "$(gate "$plan_if" workflow_dispatch true false)"
check 'plan: the Mac timer when due did not answer: stops' skips "$(gate "$plan_if" workflow_dispatch true '')"
check 'plan: the cron, due: runs' runs "$(gate "$plan_if" schedule false true)"
check 'plan: the cron, not due: skips' skips "$(gate "$plan_if" schedule false false)"
check 'github.actor reaches the cut through env, once' '      ACTOR: ${{ github.actor }}' "$(grep -F 'github.actor' "$wf")"
check 'github.triggering_actor reaches the cut through env, once' '      TRIGGERING_ACTOR: ${{ github.triggering_actor }}' \
  "$(grep -F 'triggering_actor' "$wf")"
contains 'the cut writes its record into the workspace' '          CUT_RECORD=$GITHUB_WORKSPACE/cut-record.json \' "$(job cut)"
contains 'and uploads it from there, named for the version' \
  $'          name: daily-release-cut-v${{ needs.plan.outputs.version }}\n          path: ${{ github.workspace }}/cut-record.json\n          overwrite: true' "$(job cut)"
# always(), not !cancelled(): a cancel after the record was written still
# uploads it (Security, after #4958); hashFiles uploads only a record written.
contains 'the cut record is uploaded whenever it was written, on a cancel too' \
  "        if: \${{ always() && hashFiles('cut-record.json') != '' }}" "$(job cut)"
contains 'the cut job permissions are unchanged' $'    permissions:\n      contents: read\n    env:' "$(job cut)"

# --- slot-done: the condition, evaluated with node for each case ---
cond=$(awk '/^    if: >-$/ {on = 1; next} on && /^    [a-z-]+:/ {exit} on' <<<"$(job slot-done)" | tr '\n' ' ')
slot() { # <event> <due> <plan result> <step> <cut result> <advance result> [<rehearse>]
  node -e '
    const [expr, event, due, plan, step, cut, advance, rehearse] = process.argv.slice(1);
    const js = expr.replace(/!cancelled\(\)/g, "true").replace(/==/g, "===").replace(/!===/g, "!==")
      .replace(/github\.event_name/g, "ctx.event").replace(/inputs\.rehearse/g, "ctx.rehearse")
      .replace(/needs\.due\.outputs\.due/g, "ctx.due").replace(/needs\.plan\.result/g, "ctx.plan")
      .replace(/needs\.plan\.outputs\.step/g, "ctx.step").replace(/needs\.cut\.result/g, "ctx.cut")
      .replace(/needs\.advance\.result/g, "ctx.advance").replace(/\x27/g, "\"");
    const ctx = { event, due, plan, step, cut, advance, rehearse: rehearse === "true" };
    console.log(Function("ctx", "return (" + js + ")")(ctx) ? "writes" : "skips");
  ' "$cond" "$@"
}
check 'slot-done: the condition was read' yes "$(grep -qF 'workflow_dispatch' <<<"$cond" && echo yes || echo no)"
check 'Q2: a dispatched cut that cut writes the marker' writes "$(slot workflow_dispatch '' success cut success skipped)"
check 'Q2: a refused dispatch (the plan failed) writes nothing' skips "$(slot workflow_dispatch '' failure '' skipped skipped)"
check 'Q2: a plan that did not succeed writes nothing, whatever else says cut' skips "$(slot workflow_dispatch '' failure cut success skipped)"
check 'Q2: a dispatch planned as no cut (step none) writes nothing' skips "$(slot workflow_dispatch '' success none skipped skipped)"
check 'Q2: a dispatched cut that failed writes nothing' skips "$(slot workflow_dispatch '' success cut failure skipped)"
check 'Q2: a dispatched cut while not live (cut skipped) writes nothing' skips "$(slot workflow_dispatch '' success cut skipped skipped)"
check 'Q2: a dispatched advance writes nothing' skips "$(slot workflow_dispatch '' success tag skipped success)"
check 'Q2: a dispatched rollback writes nothing' skips "$(slot workflow_dispatch '' success rollback success skipped)"
check 'Q2: a dispatched rehearsal writes nothing' skips "$(slot workflow_dispatch '' success cut success skipped true)"
check 'the cron, due: writes as before' writes "$(slot schedule true success none skipped skipped)"
check 'the cron, not due: nothing' skips "$(slot schedule false '' '' skipped skipped)"
check 'the backstop, due, the cut failed: nothing' skips "$(slot workflow_run true success cut failure skipped)"
check 'the Mac timer, due, it cut: writes' writes "$(slot workflow_dispatch true success cut success skipped)"
check 'the Mac timer, due, it advanced a release: writes, as the cron would' writes "$(slot workflow_dispatch true success tag skipped success)"
check 'the Mac timer, not due (plan skipped): nothing' skips "$(slot workflow_dispatch false skipped '' skipped skipped)"
step_run 'Write the slot record' >"$tmp/slot.sh"
marker() { # <MARKER> <DAY>: rc and the marker written
  : >"$tmp/o"
  (MARKER=$1 DAY=$2 RUNNER_TEMP=$tmp GITHUB_OUTPUT=$tmp/o GITHUB_RUN_ID=1 GITHUB_EVENT_NAME=x bash "$tmp/slot.sh" >/dev/null 2>&1)
  echo "$? $(sed -n 's/^marker=//p' "$tmp/o")"
}
check 'the marker: due'"'"'s name when due named one' '0 timed-slot-daily-release-2026-12-01' "$(marker timed-slot-daily-release-2026-12-01 2026-12-02)"
check 'the marker: a dispatch names the plan'"'"'s day, as timed-slot.sh names it' '0 timed-slot-daily-release-2026-12-01' "$(marker '' 2026-12-01)"
check 'the marker: no name, no day: the step fails' '1 ' "$(marker '' '')"
check 'the plan outputs today, UTC, as its day' "$(date -u +%F)" \
  "$(DECISION='NONE x' RUNNER_TEMP=$tmp NODE=false "$SCRIPT" step-outputs 2>/dev/null | sed -n 's/^day=//p')"
contains 'the plan job passes its day on' '      day: ${{ steps.plan.outputs.day }}' "$(job plan)"
contains 'slot-done reads it' '          DAY: ${{ needs.plan.outputs.day }}' "$(job slot-done)"
contains 'the marker is uploaded under that name' '          name: ${{ steps.slot.outputs.marker }}' "$(job slot-done)"
contains 'timed-slot.sh names it the same way' 'name="timed-slot-${wf%.*}-$today"' "$(cat "$repo_root/scripts/timed-slot.sh")"

echo "daily-release inputs fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
