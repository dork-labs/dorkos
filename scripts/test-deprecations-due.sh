#!/usr/bin/env bash
# shellcheck disable=SC2016 # the rows look for literal backticks and $VARS
# Fixture suite for the cut's deprecation check (DOR-5744): the plan job's
# `plan` runs main's real scripts/release-checks/deprecations-due.ts on a
# made-up P, refuses (exit 7) when a marker falls due at the planned version,
# warns when one falls due within three minor versions, and says so in the step
# summary; plus its wiring in .github/workflows/daily-release.yml. release-commit.ts
# and chromium-age.ts are stubbed; deprecations-due.ts runs for real. The
# lint-rule parity lives in scripts/release-checks/__tests__/deprecations-due.test.ts.
# Needs bash, git, jq and node.
#
#   bash scripts/test-deprecations-due.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SCRIPT=$repo_root/scripts/daily-release.sh
wf=$repo_root/.github/workflows/daily-release.yml
tmp=$(mktemp -d -t cut-markers.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
pass=0
fail=0
A=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa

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
has() { grep -qF -- "$2" <<<"$1" && echo yes || echo no; }

# node: deprecations-due.ts runs for real (DEP_RC forces its exit instead);
# release-commit.ts plans PLAN_VERSION; chromium-age.ts says OK.
REAL_NODE=$(command -v node)
cat >"$tmp/node" <<STUB
#!/usr/bin/env bash
printf 'node %s\n' "\$*" >>"\$GH_LOG"
case "\$*" in
  *deprecations-due.ts*)
    [ -z "\${DEP_RC:-}" ] || { echo 'TypeError: made up'; exit "\$DEP_RC"; }
    exec "$REAL_NODE" --experimental-strip-types --no-warnings "\$@"
    ;;
  *chromium-age.ts*) echo 'OK. made up'; exit 0 ;;
  *) echo "{\"version\":\"\${PLAN_VERSION:-0.157.0}\"}" ;;
esac
STUB
chmod +x "$tmp/node"
export NODE="$tmp/node" GH_LOG="$tmp/log" GH=/bin/false NPM=/bin/false REPO=made-up/repo
unset DEP_RC PLAN_VERSION IN_VERSION

g() { git -C "$tmp/p" -c user.name=t -c user.email=t@t -c commit.gpgsign=false -c tag.gpgsign=false "$@"; }
git init -q "$tmp/p"
echo 0.156.0 >"$tmp/p/VERSION"
g add VERSION && g commit -qm 'chore(release): v0.156.0' && g tag v0.156.0
mkdir -p "$tmp/p/packages/made-up/src"
printf 'export const a = 1;\n' >"$tmp/p/packages/made-up/src/a.ts"
g add -A && g commit -qm 'feat(x): x (#1)'
P=$(g rev-parse HEAD)
# marker <removal>...: one marker per removal version in a.ts, staged, so git grep sees it.
marker() {
  : >"$tmp/p/packages/made-up/src/a.ts"
  for v in "$@"; do
    printf '/** @deprecated since 0.100, remove in %s. Use b. */\nexport const a%s = 1;\n' "$v" "${v//./_}" >>"$tmp/p/packages/made-up/src/a.ts"
  done
  g add -A
}
plan() { # the step outputs, then rc
  rm -rf "$tmp/out" && mkdir -p "$tmp/out"
  : >"$GH_LOG"
  DECISION=CUT PREVIOUS=0.156.0 "$SCRIPT" plan "$tmp/p" "$P" "$tmp/out" 2>"$tmp/plan.stderr"
  echo "rc=$?"
}
A_TS=packages/made-up/src/a.ts

# --- the cut ---
marker
check 'none: the cut goes on' $'previous=0.156.0\nexit=0\nversion=0.157.0\nrc=0' "$(plan)"
check 'none: no warning' no "$(has "$(cat "$tmp/plan.stderr")" '::warning::')"
check "none: main's deprecations-due.ts on P, at the planned version, three ahead" \
  "node $repo_root/scripts/release-checks/deprecations-due.ts --dir $tmp/p --version 0.157.0 --ahead 3" \
  "$(grep deprecations-due "$GH_LOG")"
check 'none: after the plan, before the Chromium' 'release-commit deprecations-due chromium-age' \
  "$(grep -oE 'release-commit|deprecations-due|chromium-age' "$GH_LOG" | paste -sd' ' -)"

marker 0.157 0.150
check 'due at the version: refused, exit 7' $'previous=0.156.0\nexit=7\nrc=0' "$(plan)"
contains 'due: names the count and the markers' \
  "2 deprecation marker(s) fall due at v0.157.0, so its back-merge would fail lint; remove them on main, then cut. First: $A_TS:1 remove in 0.157; $A_TS:3 remove in 0.150" \
  "$(cat "$tmp/out/plan.err")"
check 'due: no Chromium read' 0 "$(grep -c chromium-age "$GH_LOG")"

marker 0.157 0.158 0.161
plan >/dev/null
contains 'due with more ahead: refused, and the ones ahead still warn' \
  "::warning::daily-release: 1 deprecation marker(s) fall due within three releases of v0.157.0; remove them on main first: $A_TS:3 remove in 0.158" \
  "$(cat "$tmp/plan.stderr")"

marker 1 2 3 4 5 6 7
for v in 0.140 0.141 0.142 0.143 0.144 0.145 0.146; do
  printf '/** @deprecated since 0.100, remove in %s */\nexport const b%s = 1;\n' "$v" "${v//./_}" >>"$tmp/p/$A_TS"
done
g add -A
check 'seven due: exit 7' $'previous=0.156.0\nexit=7\nrc=0' "$(plan)"
contains 'seven due: the count, and only the first five' "7 deprecation marker(s) fall due" "$(cat "$tmp/out/plan.err")"
check 'seven due: five listed' 5 "$(grep -o 'remove in' "$tmp/out/plan.err" | wc -l | tr -d ' ')"

marker 0.159
check 'due two minors ahead: the cut goes on' $'previous=0.156.0\nexit=0\nversion=0.157.0\nrc=0' "$(plan)"
contains 'two ahead: one warning that names it' \
  "::warning::daily-release: 1 deprecation marker(s) fall due within three releases of v0.157.0; remove them on main first: $A_TS:1 remove in 0.159" \
  "$(cat "$tmp/plan.stderr")"
check 'two ahead: the warning stays out of the step outputs' no "$(has "$(plan)" '::warning::')"

marker 0.161
check 'four minors ahead: no warning' $'exit=0 no' "$(plan | grep '^exit=') $(has "$(cat "$tmp/plan.stderr")" '::warning::')"

# A patch cut compares the patch as the rule does: 0.157 is 0.157.0, due at
# 0.157.1; 0.157.2 is not due at 0.157.1, only ahead.
marker 0.157
check 'patch cut: remove in 0.157 is due at 0.157.1' 'exit=7' "$(PLAN_VERSION=0.157.1 plan | grep '^exit=')"
marker 0.157.1
check 'patch cut: remove in 0.157.1 is due at 0.157.1' 'exit=7' "$(PLAN_VERSION=0.157.1 plan | grep '^exit=')"
marker 0.157.2
check 'patch cut: remove in 0.157.2 is not due at 0.157.1' 'exit=0' "$(PLAN_VERSION=0.157.1 plan | grep '^exit=')"
contains 'patch cut: it warns instead' "$A_TS:1 remove in 0.157.2" "$(cat "$tmp/plan.stderr")"

# Only JSDoc counts, as for the rule: a string or a plain comment is no marker.
printf 'const s = "/** @deprecated since 0.1, remove in 0.2 */";\n/* @deprecated since 0.1, remove in 0.2 */\n' >"$tmp/p/$A_TS"
g add -A
check 'a marker in a string or a plain comment: no refusal' 'exit=0' "$(plan | grep '^exit=')"

marker
check 'the check fails: refused, exit 8' $'previous=0.156.0\nexit=8\nrc=0' "$(DEP_RC=2 plan)"
contains 'the check fails: its reason' 'deprecations-due.ts exit 2: the deprecation markers at P could not be checked, so no cut. TypeError: made up' "$(cat "$tmp/out/plan.err")"
check 'exit 1 with nothing listed: exit 8' 'exit=8' "$(DEP_RC=1 plan | grep '^exit=')"

# --- the step summary ---
s() {
  jq -n --arg p "P $A" --argjson e "$1" --arg err "$2" \
    '{live: false, decision: "CUT", pick: $p, plan: null, planExit: $e, planError: $err}' >"$tmp/s.json"
  out=$("$SCRIPT" summary "$tmp/s.json")
}
s 7 "2 deprecation marker(s) fall due at v0.157.0"
contains 'exit 7 in the summary' "Decision: **no release today**. Deprecated code at P \`$A\` falls due at this version, and its back-merge would fail lint after npm (DOR-5744): 2 deprecation marker(s) fall due at v0.157.0" "$out"
s 8 'deprecations-due.ts exit 2: x'
contains 'exit 8 in the summary' 'could not be checked, and a check that cannot read never passes (DOR-5744): deprecations-due.ts exit 2: x' "$out"
check 'a refused cut is no cut step' 'step=none' \
  "$(RUNNER_TEMP=$tmp/out DECISION=CUT P=$A PLAN_EXIT=7 "$SCRIPT" step-outputs 2>/dev/null | grep '^step=')"

# --- the workflow: the plan job checks out what the check imports ---
plan_job=$(awk '$0 == "  plan:" {on = 1; print; next} on && /^  [A-Za-z0-9_-]+:$/ {exit} on' "$wf")
for f in scripts/release-checks/deprecations-due.ts packages/eslint-config/rules/deprecation-schedule.js packages/eslint-config/package.json; do
  contains "the plan job checks out $f" "            $f" "$plan_job"
done
check 'the check imports only the schedule module and node' \
  "../../packages/eslint-config/rules/deprecation-schedule.js node:child_process node:fs node:path node:url node:util" \
  "$(grep -oE "^} from '[^']+'|^import .* from '[^']+'" "$repo_root/scripts/release-checks/deprecations-due.ts" | grep -oE "'[^']+'" | tr -d "'" | sort | paste -sd' ' -)"
check 'the schedule module imports nothing' 0 "$(grep -c '^import' "$repo_root/packages/eslint-config/rules/deprecation-schedule.js")"

echo "deprecations-due fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
