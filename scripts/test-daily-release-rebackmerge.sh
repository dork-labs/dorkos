#!/usr/bin/env bash
# Fixture suite for the daily release's REBACKMERGE (DOR-5574): a back-merge PR
# that conflicts with main is closed and its branch deleted, so the next run
# back-merges again. `decide` on its own; `facts` and `rebackmerge` in
# scripts/daily-release.sh (scripts/release/daily-release-rebackmerge.sh)
# through a stubbed gh and npm that log every call; and the advance job's wiring
# in .github/workflows/daily-release.yml. Needs bash and jq.
#
#   bash scripts/test-daily-release-rebackmerge.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SCRIPT=$repo_root/scripts/daily-release.sh
LIB=$repo_root/scripts/release/daily-release-rebackmerge.sh
wf=$repo_root/.github/workflows/daily-release.yml
tmp=$(mktemp -d -t daily-release-rebackmerge.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
pass=0
fail=0
A=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
B=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb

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

# --- decide: v0.142.0 released and surfaced, its back-merge PR #31 open ---
d() { # <in-flight edit> [<top-level edit>]
  jq -n --arg a "$A" --arg b "$B" '{now: "2026-12-01T15:00:00Z", action: "cut", rehearse: false, hold: "",
    mainVersion: "0.141.0", previous: "0.141.0", unreadable: [], holdIssue: null,
    inflight: {version: "0.142.0", branchSha: $b, base: $a, pr: "merged", prNumber: 9, tag: true,
      artifact: "success", onNpm: true, release: "published", dmg: true, desktop: "success", docker: "success",
      homebrew: "ran", backmerge: "open", publishInFlight: false, backmergePr: 31,
      backmergeMergeable: "CONFLICTING", backmergeClosed: 0}}' | jq ".inflight |= ($1) | ${2:-.}" >"$tmp/f.json"
  "$SCRIPT" decide "$tmp/f.json" 2>&1
}
WAIT='WAIT the v0.142.0 back-merge PR is open'
check 'decide: CONFLICTING: REBACKMERGE' 'REBACKMERGE 0.142.0' "$(d .)"
check 'decide: UNKNOWN: wait' "$WAIT" "$(d '.backmergeMergeable = "UNKNOWN"')"
check 'decide: MERGEABLE: wait' "$WAIT" "$(d '.backmergeMergeable = "MERGEABLE"')"
check 'decide: no mergeable read: wait' "$WAIT" "$(d 'del(.backmergeMergeable)')"
check 'decide: CONFLICTING but no PR the app opened: wait' "$WAIT" "$(d '.backmergePr = 0')"
check 'decide: two closed already: still REBACKMERGE (the step opens the issue)' 'REBACKMERGE 0.142.0' "$(d '.backmergeClosed = 2')"
check 'decide: a rehearsal never decides REBACKMERGE' \
  'WAIT the v0.142.0 back-merge PR #31 conflicts with main (a rehearsal closes nothing)' "$(d . '.rehearse = true')"
check 'decide: advance takes it too' 'REBACKMERGE 0.142.0' "$(d . '.action = "advance"')"
check 'decide: Homebrew owed comes first' 'HOMEBREW 0.142.0' "$(d '.homebrew = "none"')"
check 'decide: no back-merge PR: BACKMERGE again' 'BACKMERGE 0.142.0' "$(d '.backmerge = "none" | .backmergePr = 0 | .backmergeMergeable = ""')"

# --- stubs: every call logged with its token ([app] APP_TOKEN, [wf] workflow) ---
cat >"$tmp/gh" <<'EOF'
#!/usr/bin/env bash
tok=other
[ "${GH_TOKEN:-}" = app-token ] && tok=app
[ "${GH_TOKEN:-}" = wf-token ] && tok=wf
printf '[%s] %s\n' "$tok" "$*" >>"$GH_LOG"
args=("$@")
filter=''
for ((i = 0; i < ${#args[@]}; i++)); do
  [ "${args[$i]}" = --jq ] && filter=${args[$((i + 1))]}
  [ "${args[$i]}" = --input ] && cat >>"$GH_LOG.input"
done
case "$1 $2" in
  "pr close") [ "${GH_FAIL:-}" = close ] && exit 1; exit 0 ;;
  "pr view") f=prview ;;
  *)
    case "$*" in
      *"--method DELETE "*) [ "${GH_FAIL:-}" = delete ] && exit 1; exit 0 ;;
      *"--method POST repos/"*"/issues "*) echo 'https://github.com/made-up/repo/issues/88'; exit 0 ;;
      *"/contents/VERSION"*) f=version ;;
      *"/releases/latest"*) f=latest ;;
      *"/matching-refs/heads/release/v"*) f=branches ;;
      *"/matching-refs/tags/"*) f=tags ;;
      *"/compare/main..."*) f=compare ;;
      *"/issues?state=open"*) f=openissues ;;
      *"/issues?"*) f=holds ;;
      *"/pulls?state=all&base="*) f=releaseprs ;;
      *"/pulls?state=all&head="*) f=backmerge ;;
      *"browser-native-release-artifact.yml/runs"*) f=artifact ;;
      *"release-publish.yml/runs"*) f=publish ;;
      *"desktop-release.yml/runs"* | *"publish-docker.yml/runs"*) f=surfaceruns ;;
      *"update-homebrew.yml/runs"*) f=homebrewruns ;;
      *"/releases?"*) f=releases ;;
      *) exit 1 ;;
    esac
    ;;
esac
[ -f "$FX/$f" ] || exit 1
[ -n "$filter" ] || { cat "$FX/$f"; exit 0; }
jq -rc "($filter
) | if . == null then \"\" else . end" "$FX/$f"
EOF
printf '#!/usr/bin/env bash\necho 0.142.0\n' >"$tmp/npm"
chmod +x "$tmp/gh" "$tmp/npm"
mkdir -p "$tmp/fx"
export GH="$tmp/gh" NPM="$tmp/npm" GH_LOG="$tmp/log" REPO=made-up/repo FX=$tmp/fx NOW=2026-12-01T15:00:00Z
unset APP_TOKEN REHEARSE GH_FAIL

# pr <number> <open|closed|merged> [<head ref>] [<head repo id>] [<login>] [<user type>] [<base>]
# A PR into main from this repository (id 1), opened by the merge-tail app.
pr() {
  jq -cn --argjson n "$1" --arg s "$2" --arg ref "${3:-release-backmerge/v0.142.0}" --argjson hid "${4:-1}" \
    --arg login "${5:-dorkos-merge-tail[bot]}" --arg type "${6:-Bot}" --arg base "${7:-main}" \
    '{number: $n, state: (if $s == "open" then "open" else "closed" end),
      merged_at: (if $s == "merged" then "2026-12-01T10:00:00Z" else null end),
      user: {login: $login, type: $type}, head: {ref: $ref, repo: {id: $hid}}, base: {ref: $base, repo: {id: 1}}}'
}
prs() { jq -s . >"$tmp/fx/backmerge"; } # the PR objects on stdin
view() { # <mergeable> [<head ref>] [<cross>] [<state>]
  jq -cn --arg m "$1" --arg ref "${2:-release-backmerge/v0.142.0}" --argjson x "${3:-false}" --arg s "${4:-OPEN}" \
    '{mergeable: $m, headRefName: $ref, isCrossRepository: $x, state: $s}' >"$tmp/fx/prview"
}
fx() { # released, surfaced, Homebrew ran; back-merge PR #31 open and CONFLICTING
  rm -f "$tmp/fx"/*
  echo "{\"content\":\"$(printf '0.141.0\n' | base64 | tr -d '\n')\"}" >"$tmp/fx/version"
  echo '{"tag_name":"v0.141.0"}' >"$tmp/fx/latest"
  echo "[{\"ref\":\"refs/heads/release/v0.142.0\",\"object\":{\"sha\":\"$B\"}}]" >"$tmp/fx/branches"
  echo "{\"merge_base_commit\":{\"sha\":\"$A\"}}" >"$tmp/fx/compare"
  echo '[{"number":9,"state":"closed","merged_at":"2026-12-01T09:00:00Z","head":{"ref":"release-commit/v0.142.0","repo":{"full_name":"made-up/repo"}}}]' >"$tmp/fx/releaseprs"
  echo '[{"ref":"refs/tags/v0.142.0"}]' >"$tmp/fx/tags"
  echo '{"workflow_runs":[{"created_at":"2026-12-01T09:10:00Z","status":"completed","conclusion":"success"}]}' >"$tmp/fx/artifact"
  echo '{"workflow_runs":[{"status":"completed"}]}' >"$tmp/fx/publish"
  echo '{"workflow_runs":[{"display_title":"Desktop Release v0.142.0","status":"completed","conclusion":"success","created_at":"2026-12-01T10:00:00Z","id":1},{"display_title":"Publish Docker Image v0.142.0","status":"completed","conclusion":"success","created_at":"2026-12-01T10:00:00Z","id":2}]}' >"$tmp/fx/surfaceruns"
  echo '[{"tag_name":"v0.142.0","draft":false,"published_at":"2026-12-01T11:00:00Z","assets":[{"name":"DorkOS-0.142.0-arm64.dmg"}]}]' >"$tmp/fx/releases"
  echo '{"workflow_runs":[{"id":1}]}' >"$tmp/fx/homebrewruns"
  echo '[]' >"$tmp/fx/holds"
  echo '[]' >"$tmp/fx/openissues"
  pr 31 open | prs
  view CONFLICTING
}
facts() { # prints the decision
  : >"$GH_LOG"
  GH_TOKEN=wf-token "$SCRIPT" facts >"$tmp/facts.json" 2>"$tmp/err"
  "$SCRIPT" decide "$tmp/facts.json"
}
bm() { jq -c '.inflight | [.backmerge, .backmergePr, .backmergeMergeable, .backmergeClosed]' "$tmp/facts.json"; }
views() { grep -c '\] pr view ' "$GH_LOG"; }

# --- facts ---
fx
check 'facts: the open, CONFLICTING back-merge PR: REBACKMERGE' 'REBACKMERGE 0.142.0' "$(facts)"
check 'facts: its number, mergeable and no closed ones' '["open",31,"CONFLICTING",0]' "$(bm)"
check 'facts: the PR list is this branch into main' 1 \
  "$(grep -cF '[wf] api repos/made-up/repo/pulls?state=all&head=made-up:release-backmerge/v0.142.0&base=main&per_page=100 --jq' "$GH_LOG")"
check 'facts: mergeable read once, for that PR' \
  '[wf] pr view 31 --repo made-up/repo --json mergeable,state,isCrossRepository,headRefName' \
  "$(grep '\] pr view ' "$GH_LOG" | sed 's/ --jq .*$//')"
check 'facts: no write call and no comment read' 0 "$(grep -cE -- '--method|pr close|comments' "$GH_LOG")"
view UNKNOWN
check 'facts: UNKNOWN: wait' 'WAIT the v0.142.0 back-merge PR is open' "$(facts)"
view MERGEABLE
check 'facts: MERGEABLE: wait' 'WAIT the v0.142.0 back-merge PR is open' "$(facts)"
fx
check 'facts: a rehearsal never decides REBACKMERGE' \
  'WAIT the v0.142.0 back-merge PR #31 conflicts with main (a rehearsal closes nothing)' "$(REHEARSE=true facts)"
check 'facts: REHEARSE=true is in the facts' true "$(jq .rehearse "$tmp/facts.json")"
check 'facts: no REHEARSE: not a rehearsal' false "$(facts >/dev/null; jq .rehearse "$tmp/facts.json")"
# A PR that is not this repository's, not this branch, not into main, or not
# the app's is never acted on: no mergeable read, no REBACKMERGE.
for case_ in 'from another repository|31 open release-backmerge/v0.142.0 2' \
  'for another version|31 open release-backmerge/v0.141.0' \
  'with a longer head ref|31 open release-backmerge/v0.142.0-x' \
  'with a prefixed head ref|31 open xrelease-backmerge/v0.142.0' \
  'into another base|31 open release-backmerge/v0.142.0 1 dorkos-merge-tail[bot] Bot release/v0.142.0' \
  'opened by a person|31 open release-backmerge/v0.142.0 1 dorian User' \
  'opened by another bot|31 open release-backmerge/v0.142.0 1 dependabot[bot] Bot' \
  'by a user named like the app|31 open release-backmerge/v0.142.0 1 dorkos-merge-tail[bot] User'; do
  fx
  # shellcheck disable=SC2086 # the row's fields, split on purpose
  pr ${case_#*|} | prs
  check "facts: a CONFLICTING PR $(cut -d'|' -f1 <<<"$case_"): not acted on" 'no 0' \
    "$(facts | grep REBACKMERGE >/dev/null && echo yes || echo no) $(views)"
done
fx
{ pr 29 closed; pr 30 closed; pr 31 open; } | prs
check 'facts: two closed back-merge PRs are counted' '["open",31,"CONFLICTING",2]' "$(facts >/dev/null; bm)"
{ pr 27 closed release-backmerge/v0.142.0 2; pr 28 closed release-backmerge/v0.142.0 1 dorian User; pr 29 closed release-backmerge/v0.141.0; pr 31 open; } | prs
check 'facts: closed PRs from elsewhere, by a person or for another version do not count' 0 "$(facts >/dev/null; jq .inflight.backmergeClosed "$tmp/facts.json")"
fx
view CONFLICTING release-backmerge/v0.141.0
check 'facts: GitHub names another head ref for the PR: refuse' 'REFUSE unreadable: back-merge PR mergeable' "$(facts)"
view CONFLICTING release-backmerge/v0.142.0 true
check 'facts: GitHub says the PR is cross-repository: refuse' 'REFUSE unreadable: back-merge PR mergeable' "$(facts)"
rm "$tmp/fx/prview"
check 'facts: mergeable unreadable: refuse' 'REFUSE unreadable: back-merge PR mergeable' "$(facts)"
fx
echo '[]' >"$tmp/fx/backmerge"
check 'facts: the next run, with no back-merge PR, back-merges again' 'BACKMERGE 0.142.0' "$(facts)"
pr 31 closed | prs
check 'facts: the closed PR leaves no open one: BACKMERGE again' 'BACKMERGE 0.142.0 0' "$(facts) $(views)"

# --- the step: GH_TOKEN the workflow token, APP_TOKEN the app's ---
step() {
  : >"$GH_LOG"
  : >"$GH_LOG.input"
  GH_TOKEN=wf-token APP_TOKEN=${APP-app-token} "$SCRIPT" rebackmerge "${1:-0.142.0}" >"$tmp/out" 2>&1
  rc=$?
}
calls() { sed 's/ --jq .*$//' "$GH_LOG"; }
writes() { calls | grep -E -- '--method |\] pr close '; }
LIST='[app] api repos/made-up/repo/pulls?state=all&head=made-up:release-backmerge/v0.142.0&base=main&per_page=100'
VIEW='[app] pr view 31 --repo made-up/repo --json mergeable,state,isCrossRepository,headRefName'
COMMENT='daily-release closed this back-merge PR because it conflicts with main. It deletes release-backmerge/v0.142.0 next; the next run picks the release commit v0.142.0 onto the new tip of main and opens a new back-merge PR.'
CLOSE="[app] pr close 31 --repo made-up/repo --comment $COMMENT"
DELETE='[app] api --method DELETE repos/made-up/repo/git/refs/heads/release-backmerge/v0.142.0'
ISSUE='[wf] api repos/made-up/repo/issues?state=open&per_page=100
[wf] api --method POST repos/made-up/repo/issues --input -'
issue_body() { # <why>: the fixed issue text, pinned whole
  printf '%s\n\n%s\n\n%s' "daily-release refused this step and wrote nothing for it: $1" \
    'Run: https://github.com/made-up/repo/actions/runs/0' \
    'The next daily cut waits until this release is finished (main'"'"'s VERSION moves only when its back-merge lands). Fix the cause and dispatch `daily-release.yml` with `action=advance`, or finish the step by hand (`/system:release`).'
}
issue() { jq -r .body "$GH_LOG.input"; }
unset GITHUB_SERVER_URL GITHUB_RUN_ID

fx
step
check 'step: exit 0' 0 "$rc"
check 'step: the calls, exactly: list, re-read, close with the fixed comment, delete that one ref' "$LIST
$VIEW
$CLOSE
$DELETE" "$(calls)"
check 'step: the close comment, pinned' "$COMMENT" "$(cd "$repo_root" && bash -c '. scripts/release/daily-release-rebackmerge.sh; rebackmerge_comment 0.142.0')"
pr 30 closed | jq -s --argjson o "$(pr 31 open)" '. + [$o]' >"$tmp/fx/backmerge"
step
check 'step: one closed before: closes the second' "0 $CLOSE" "$rc $(calls | grep 'pr close')"

# THE CAP: two closed already: no third close, the back-merge issue instead.
fx
{ pr 29 closed; pr 30 closed; pr 31 open; } | prs
step
check 'cap: exit 1' 1 "$rc"
check 'cap: no close, no delete: the issue only' "$LIST
$VIEW
$ISSUE" "$(calls)"
check 'cap: the back-merge issue title' 'Release back-merge v0.142.0 needs a hand' "$(jq -r .title "$GH_LOG.input")"
check 'cap: the issue text, pinned' "$(issue_body 'the back-merge PR #31 for v0.142.0 conflicts with main, and two or more earlier back-merge PRs for v0.142.0 were already closed, so this step closes no more of them')" "$(issue)"
echo '[{"number":88,"title":"Release back-merge v0.142.0 needs a hand"}]' >"$tmp/fx/openissues"
step
check 'cap: the issue already open: no second one, still fails' "1 $LIST
$VIEW
[wf] api repos/made-up/repo/issues?state=open&per_page=100" "$rc $(calls)"
fx
{ pr 26 closed release-backmerge/v0.142.0 2; pr 27 closed release-backmerge/v0.142.0 1 dorian User; pr 28 closed release-backmerge/v0.141.0
  pr 29 closed release-backmerge/v0.142.0 1 dorkos-merge-tail[bot] User; pr 30 closed release-backmerge/v0.142.0 1 dorkos-merge-tail[bot] Bot release/v0.142.0
  pr 31 open; } | prs
step
check 'cap: closed PRs from a fork, by a person, for another version or base do not count' "0 1 1" \
  "$rc $(calls | grep -c 'pr close') $(calls | grep -c -- '--method DELETE')"

# Never acted on: nothing closed, nothing deleted.
for case_ in 'an open PR for another version|31 open release-backmerge/v0.141.0' \
  'an open PR from another repository|31 open release-backmerge/v0.142.0 2' \
  'an open PR a person opened|31 open release-backmerge/v0.142.0 1 dorian User' \
  'an open PR another bot opened|31 open release-backmerge/v0.142.0 1 dependabot[bot] Bot'; do
  fx
  # shellcheck disable=SC2086 # the row's fields, split on purpose
  pr ${case_#*|} | prs
  step
  check "never: $(cut -d'|' -f1 <<<"$case_") that conflicts: only the list read" "0 $LIST" "$rc $(calls)"
done
fx
view MERGEABLE
step
check 'step: MERGEABLE by now: nothing written' "0 $LIST
$VIEW" "$rc $(calls)"
view UNKNOWN
step
check 'step: UNKNOWN: nothing written' 0 "$rc$(writes)"
pr 31 merged | prs
step
check 'step: merged meanwhile: only the list read' "0 $LIST" "$rc $(calls)"
{ pr 30 merged; pr 31 open; } | prs
step
check 'step: one merged already, one open: nothing closed' "0 $LIST" "$rc $(calls)"
fx
view CONFLICTING release-backmerge/v0.141.0
step
check 'step: GitHub names another head ref: the issue, nothing closed' "1 $LIST
$VIEW
$ISSUE" "$rc $(calls)"
check 'step: that issue text, pinned' "$(issue_body 'the back-merge PR #31 for v0.142.0 could not be read, or its head is not release-backmerge/v0.142.0 in this repository')" "$(issue)"
fx
GH_FAIL=close step
check 'step: the close fails: the issue, no delete' "1 $LIST
$VIEW
$CLOSE
$ISSUE" "$rc $(calls)"
check 'step: that issue text, pinned' "$(issue_body 'the back-merge PR #31 for v0.142.0 conflicts with main, but it could not be closed')" "$(issue)"
GH_FAIL=delete step
check 'step: the delete fails: the issue' "1 $CLOSE
$DELETE
$ISSUE" "$rc $(calls | tail -n +3)"
check 'step: that issue text, pinned' "$(issue_body 'the back-merge PR #31 for v0.142.0 is closed, but release-backmerge/v0.142.0 could not be deleted')" "$(issue)"
check 'step: no issue names a token or a secret' 0 "$(grep -ciE 'token|secret|APP_|GH_' "$GH_LOG.input")"
fx
APP='' step
check 'step: no app token: exit 2, no call' '2 ' "$rc $(cat "$GH_LOG")"
for bad in v0.142.0 0.142 '0.142.0 x' '../main'; do
  step "$bad"
  check "step: version '$bad' refused before any call" '2 ' "$rc $(cat "$GH_LOG")"
done
check 'the step reads no comment and writes no other ref' 0 \
  "$(grep -vE '^[[:space:]]*#' "$LIB" | grep -cE 'comments|git/refs/heads/(main|release/)|refs/tags|"\$GH" (workflow|release)|--method (POST|PATCH|PUT)')"

# --- the workflow ---
job() { awk -v j="  $1:" '$0 == j {on = 1; print; next} on && /^  [A-Za-z0-9_-]+:$/ {exit} on' "$wf"; }
adv=$(job advance)
mint() { awk -v id="id: $1" '$0 ~ id {on = 1} on && /^      - / && !($0 ~ id) && seen {exit} on {seen = 1; print}' <<<"$adv"; }
check 'advance: the rebackmerge token mints for that step only' "        if: needs.plan.outputs.step == 'rebackmerge'" "$(mint rebackmerge-token | grep '  if: ')"
check 'advance: that token writes pull requests and contents only' \
  $'          permission-contents: write\n          permission-pull-requests: write' "$(mint rebackmerge-token | grep 'permission-')"
check 'advance: that token is for this repository only' 1 "$(mint rebackmerge-token | grep -c 'repositories: ${{ github.event.repository.name }}$')"
contains 'advance: the token reaches the step through env' '          REBACKMERGE_TOKEN: ${{ steps.rebackmerge-token.outputs.token }}' "$adv"
contains 'advance: rebackmerge runs with its own token and the version only' $'            rebackmerge)\n              APP_TOKEN=$REBACKMERGE_TOKEN bash tools/scripts/daily-release.sh rebackmerge "$VERSION"\n              ;;' "$adv"
check 'advance: main tools are checked out for it' 1 \
  "$(grep -cF "if: contains(fromJSON('[\"surfaces\",\"homebrew\",\"backmerge\",\"rebackmerge\"]'), needs.plan.outputs.step)" <<<"$adv")"
contains 'the step sources its file' '. "$(dirname "${BASH_SOURCE[0]}")/release/daily-release-rebackmerge.sh"' "$(cat "$SCRIPT")"

echo "daily-release rebackmerge fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
