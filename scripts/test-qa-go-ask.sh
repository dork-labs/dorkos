#!/usr/bin/env bash
# Fixtures for scripts/release/qa-go-ask.sh (DOR-5689): which decisions ask QA
# for its GO, and that `ask` finds the open issue before it opens one.
#
#   bash scripts/test-qa-go-ask.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SCRIPT=$repo_root/scripts/release/qa-go-ask.sh
tmp=$(mktemp -d)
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

P=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
X=cccccccccccccccccccccccccccccccccccccccc
# The tag's wait, as scripts/daily-release.sh words it around the gate's refusal
# (its decide names the version as v<X.Y.Z>; a fixture without the v hid that
# parse never matched the real text, so no ask was ever opened).
wait_for() { # <version> <P asked> <refusal after "REFUSE ">
  echo "WAIT the tag for v$1 waits for release-gate.sh at P $2: $3"
}
nogo() { echo "no QA GO for v$1 at P $2; QA must post it for this exact version and full P on a release-ok issue, with its provenance line"; }

# --- parse ---
# The real decision: scripts/daily-release.sh decide on a release whose PR
# merged, untagged, the gate refusing for QA's GO alone. Ties the two scripts.
jq -n --arg p "$P" --arg tip "$X" --arg gate "REFUSE $(nogo 0.150.0 "$P")" \
  '{action: "cut", unreadable: [], mainVersion: "0.149.0", previous: "0.149.0",
    inflight: {version: "0.150.0", branchSha: $tip, base: $p, pr: "merged", prNumber: 9, tag: false, tagGate: $gate}}' >"$tmp/facts.json"
decision=$(bash "$repo_root/scripts/daily-release.sh" decide "$tmp/facts.json")
check 'the real decision text from daily-release.sh asks' "0.150.0 $P" "$(bash "$SCRIPT" parse "$decision")"
check 'the tag waiting for the GO alone asks' "0.150.0 $P" "$(bash "$SCRIPT" parse "$(wait_for 0.150.0 "$P" "$(nogo 0.150.0 "$P")")")"
check 'a GO left behind on an older commit still asks for this P' "0.150.0 $P" \
  "$(bash "$SCRIPT" parse "$(wait_for 0.150.0 "$P" "no QA GO for v0.150.0 at P $P; QA's GO for v0.150.0 names cccccccccccc, and main moved past it by 1 commit (#42), so it does not cover this release; QA must check this P, or the release must go back to cccccccccccc")")"
check 'a wait for another rule asks nothing' '' \
  "$(bash "$SCRIPT" parse "$(wait_for 0.150.0 "$P" "no completed full browser-test.yml run on P bbbbbbbbbbbb from push/schedule on main")")"
check 'a GO for another version than the tag asks nothing' '' "$(bash "$SCRIPT" parse "$(wait_for 0.150.0 "$P" "$(nogo 0.151.0 "$P")")")"
check 'a GO for another P than the gate was asked about asks nothing' '' "$(bash "$SCRIPT" parse "$(wait_for 0.150.0 "$P" "$(nogo 0.150.0 "$X")")")"
check 'a short P asks nothing' '' "$(bash "$SCRIPT" parse "$(wait_for 0.150.0 "${P:0:12}" "$(nogo 0.150.0 "${P:0:12}")")")"
check 'a bad version asks nothing' '' "$(bash "$SCRIPT" parse "$(wait_for 0.150.00 "$P" "$(nogo 0.150.00 "$P")")")"
check 'another step asks nothing' '' "$(bash "$SCRIPT" parse "TAG 0.150.0")"
check 'a GO refusal mentioned mid-line asks nothing' '' \
  "$(bash "$SCRIPT" parse "WAIT a Release Publish run is in progress: $(nogo 0.150.0 "$P")")"
check 'the cut ignores the refusal it overlooks' '' "$(bash "$SCRIPT" parse "CUT")"
check 'the wait quoted inside another decision asks nothing' '' \
  "$(bash "$SCRIPT" parse "REFUSE earlier: $(wait_for 0.150.0 "$P" "$(nogo 0.150.0 "$P")")")"
# The release dispatches release-qa.yml (DOR-5740); the person still hears of it.
TIP=7777777777777777777777777777777777777777
check 'the QA step asks too, for the version and P' "0.150.0 $P" "$(bash "$SCRIPT" parse "QA 0.150.0 $P $TIP")"
check 'a QA step with no tip (the old form) asks nothing' '' "$(bash "$SCRIPT" parse "QA 0.150.0 $P")"
check 'a QA step with a short tip asks nothing' '' "$(bash "$SCRIPT" parse "QA 0.150.0 $P ${TIP:0:12}")"
check 'a QA step with a short P asks nothing' '' "$(bash "$SCRIPT" parse "QA 0.150.0 ${P:0:12} $TIP")"
check 'a QA step with a bad version asks nothing' '' "$(bash "$SCRIPT" parse "QA 0.150.00 $P $TIP")"
check 'a QA step with more after it asks nothing' '' "$(bash "$SCRIPT" parse "QA 0.150.0 $P $TIP x")"
check 'a running release-qa asks nothing more' '' "$(bash "$SCRIPT" parse "WAIT release-qa for v0.150.0 at P ${P:0:12}, tip ${TIP:0:12}, is running")"

# --- ask, through a stubbed gh ---
cat >"$tmp/gh" <<'EOF'
#!/usr/bin/env bash
# One line per call: an issue body's newlines become spaces.
all="$*"
printf '%s\n' "${all//$'\n'/ }" >>"$GH_LOG"
filter=.
args=("$@")
for ((i = 0; i < ${#args[@]}; i++)); do [ "${args[$i]}" = --jq ] && filter=${args[$((i + 1))]}; done
case "$*" in
  *"--method POST"*)
    [ -f "$FX/create" ] || exit 1
    for ((i = 0; i < ${#args[@]}; i++)); do [ "${args[$i]}" = -f ] && printf '%s\n' "${args[$((i + 1))]}" >>"$FX/posted"; done
    jq -rc "$filter" "$FX/create"
    ;;
  *"/issues?labels=release-ok&state=open"*)
    [ -f "$FX/open" ] || exit 1
    jq -rc "$filter" "$FX/open"
    ;;
  *) exit 1 ;;
esac
EOF
chmod +x "$tmp/gh"
fx=$tmp/fx
mkdir -p "$fx"
export GH="$tmp/gh" GH_LOG="$tmp/gh.log" REPO=made-up/repo FX=$fx
title="QA GO needed: v0.150.0 at $P"
echo '{"html_url": "https://example.test/issues/9"}' >"$fx/create"

jq -n '[{title: "QA GO needed: v0.149.0 at x", html_url: "u1"}, {title: "Release 0.150.0", html_url: "u2"}]' >"$fx/open"
: >"$GH_LOG"
out=$(bash "$SCRIPT" ask 0.150.0 "$P")
check 'no open ask: it opens one' 'opened https://example.test/issues/9' "$out"
check '... titled for this version and full P' "title=$title" "$(grep -F 'title=' "$fx/posted")"
check '... labelled release-ok, where the gate reads GOs' 'labels[]=release-ok' "$(grep -F 'labels[]=' "$fx/posted")"
check '... naming the full P in the body' yes "$(grep -qF -- "- P: \`$P\`" "$fx/posted" && echo yes || echo no)"
check '... never holding the GO line itself' no "$(grep -q 'dorkos-qa-go' "$fx/posted" && echo yes || echo no)"
check '... listing what needs the PM GO on its own pull request (PM, Dec 29)' yesyes \
  "$(grep -qF 'a migration that changes, moves or deletes stored data' "$fx/posted" && echo yes || echo no)$(grep -qF 'public claim (pricing, sharing, privacy)' "$fx/posted" && echo yes || echo no)"
check '... saying which release-qa run counts as the GO' yes \
  "$(grep -qF "run for this version, P and release-branch tip counts as QA's GO by itself" "$fx/posted" && echo yes || echo no)"
check '... and never asking for a PM GO that names P' no "$(grep -qF 'naming P' "$fx/posted" && echo yes || echo no)"
check '... reading only open issues of that label' yes \
  "$(grep -qF 'issues?labels=release-ok&state=open&per_page=100' "$GH_LOG" && echo yes || echo no)"
check 'every call names github.com' 0 "$(grep -cv -- '--hostname github.com ' "$GH_LOG" | tr -d ' ')"

rm -f "$fx/posted"
jq -n --arg t "$title" '[{title: $t, html_url: "https://example.test/issues/7"}]' >"$fx/open"
: >"$GH_LOG"
out=$(bash "$SCRIPT" ask 0.150.0 "$P")
check 'an open ask for this version and P: found, not opened again' 'found https://example.test/issues/7' "$out"
check '... and nothing written' no "$(grep -q -- '--method POST' "$GH_LOG" && echo yes || echo no)"

jq -n --arg t "$title" '[{title: $t, html_url: "pr-url", pull_request: {}}]' >"$fx/open"
out=$(bash "$SCRIPT" ask 0.150.0 "$P")
check 'a pull request with that title is no ask' 'opened https://example.test/issues/9' "$out"

rm "$fx/open"
bash "$SCRIPT" ask 0.150.0 "$P" >/dev/null 2>&1
check 'an unreadable issue list fails' 1 "$?"
echo '[]' >"$fx/open"
rm "$fx/create"
bash "$SCRIPT" ask 0.150.0 "$P" >/dev/null 2>&1
check 'a failed open fails' 1 "$?"

# --- usage ---
bash "$SCRIPT" >/dev/null 2>&1
check 'no arguments is a usage error' 2 "$?"
bash "$SCRIPT" ask 0.150.0 "${P:0:12}" >/dev/null 2>&1
check 'a short P is a usage error' 2 "$?"
bash "$SCRIPT" ask v0.150.0 "$P" >/dev/null 2>&1
check 'a bad version is a usage error' 2 "$?"
REPO='' bash "$SCRIPT" ask 0.150.0 "$P" >/dev/null 2>&1
check 'no REPO is a usage error' 2 "$?"

echo "qa-go-ask fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
