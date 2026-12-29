#!/usr/bin/env bash
# release-record.sh: leaves one public record of an npm release and notifies
# the owner (DOR-5574, Security R4). Release Publish's `record` job runs main's
# copy of it once `publish` has succeeded, with GH_TOKEN (issues: write),
# REPO (owner/name) and OWNER_GITHUB_LOGIN (the repo variable of that name):
#
#   bash scripts/release-record.sh <X.Y.Z> <P, 40 hex> <run id>
#
# It opens one issue titled "Released vX.Y.Z", labelled release-record, assigns
# it to OWNER_GITHUB_LOGIN so GitHub notifies them, and closes it. The body holds the
# version, the release point P, the run id with its link, the rollback command,
# and who started the cut with which dispatch inputs (Security Q7), nothing
# else; the issue is public. Every argument is checked for its exact format
# before any call, and a refusal does not repeat the argument.
#
# The dispatcher and the inputs come from the cut record: the artifact
# daily-release-cut-v<X.Y.Z> that daily-release.yml's cut job uploads (its
# github.actor, github.triggering_actor, the event, and the version, p and
# confirm it was dispatched with). Only an artifact from a run of
# .github/workflows/daily-release.yml on main in this repository counts, the
# newest one; every field is checked for its format. It is used only when its
# p is this release's P: a record for another P (one left by an earlier cut of
# the same version) makes the dispatcher and the inputs unknown, with a
# warning, and its actor is not printed. A re-run by someone other than
# github.actor is shown as "re-run by". A schedule or backstop cut has no
# dispatcher and no inputs; a dispatch by github-actions[bot] (release-wake.yml,
# whose advance can resume a cut that stopped part way) is a backstop when it
# carries no inputs; with any, the bot and its inputs are named. With
# no cut record (a release cut by hand) the body says so; a lookup that fails
# says so too, with a warning, and the record is still opened. It is a record,
# not an approval.
#
# Re-runs open nothing new: an issue with this title and label (open or closed)
# is the record; an open one is closed. Assigning is best effort: when it does
# not take, the record is still opened and closed, with a warning. When
# OWNER_GITHUB_LOGIN is empty or not a GitHub login, the record is still opened
# and closed, and the run then fails with an error naming the variable. The
# label is created when it is missing. GH=<path> swaps the gh binary (the
# fixtures).
#
# GH_TOKEN needs issues: write and actions: read (the cut record).
# Exit 0 recorded (or already recorded); 1 a GitHub call failed, or the record
# was kept but OWNER_GITHUB_LOGIN is unusable; 2 usage or a malformed argument.
set -euo pipefail

GH=${GH:-gh}
LABEL=release-record
ASSIGNEE=${OWNER_GITHUB_LOGIN:-}

refuse() {
  echo "::error::release-record: $1" >&2
  exit 2
}

[ "$#" -eq 3 ] || refuse 'usage: release-record.sh <X.Y.Z> <P> <run id>'
version=$1
point=$2
run_id=$3
[[ "$version" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || refuse 'the version is not X.Y.Z.'
[[ "$point" =~ ^[0-9a-f]{40}$ ]] || refuse 'the release point is not a full 40-hex SHA.'
[[ "$run_id" =~ ^[1-9][0-9]{0,19}$ ]] || refuse 'the run id is not a number.'
[[ "${REPO:-}" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || refuse 'REPO is not owner/name.'

title="Released v$version"
run_url="https://github.com/$REPO/actions/runs/$run_id"
rollback="gh workflow run daily-release.yml --repo $REPO -f action=rollback -f bad_version=$version"
body="- Version: \`$version\`
- Release point P: \`$point\`
- Run: [$run_id]($run_url)
- Rollback: \`$rollback\`"

fail() {
  echo "::error::release-record: $1" >&2
  exit 1
}

# who: sets DISPATCHER and INPUTS from the newest cut record for the version;
# returns 1 when GitHub could not be read or the record is malformed.
DISPATCHER="none recorded (no daily-release cut record for v$version)"
INPUTS='none recorded'
who() {
  local name="daily-release-cut-v$version" listing ids id run dir lines
  listing=$("$GH" api "repos/$REPO/actions/artifacts?name=$name&per_page=100") || return 1
  ids=$(jq -r --arg n "$name" '[.artifacts[] | select(.name == $n and .expired == false
    and .workflow_run.head_branch == "main" and .workflow_run.head_repository_id == .workflow_run.repository_id)]
    | sort_by(.created_at, .id) | reverse | .[].workflow_run.id' <<<"$listing") || return 1
  for id in $ids; do
    [[ "$id" =~ ^[1-9][0-9]{0,19}$ ]] || return 1
    run=$("$GH" api "repos/$REPO/actions/runs/$id") || return 1
    run=$(jq -r '"\(.path // "" | split("@")[0]) \(.head_branch) \(.repository.full_name)"' <<<"$run") || return 1
    [ "$run" = ".github/workflows/daily-release.yml main $REPO" ] || continue
    dir=$(mktemp -d) || return 1
    "$GH" run download "$id" --repo "$REPO" --name "$name" --dir "$dir" >/dev/null 2>&1 || return 1
    lines=$(jq -r --arg v "$version" --arg point "$point" --arg id "$id" \
      --arg url "https://github.com/$REPO/actions/runs/$id" '
      def ok($re): type == "string" and test($re);
      def login: ok("^[A-Za-z0-9](-?[A-Za-z0-9])*(\\[bot\\])?$");
      def shown: if . == "" then "none" else "`\(.)`" end;
      select(type == "object" and .version == $v and .run == $id and (.p | ok("^[0-9a-f]{40}$"))
        and (.event | ok("^(schedule|workflow_run|workflow_dispatch)$"))
        and (.event != "workflow_dispatch" or (.actor | login))
        and ((.triggering_actor // "") | . == "" or login)
        and (.inputs.version | ok("^$|^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)$"))
        and (.inputs.p | ok("^$|^[0-9a-f]{40}$")) and (.inputs.confirm | type == "boolean"))
      | (.triggering_actor // "") as $by
      | ("cut run [\($id)](\($url))" + if $by != "" and $by != .actor then ", re-run by `\($by)`" else "" end) as $cut
      | if .p != $point then
          "unknown (the newest cut record, cut run [\($id)](\($url)), is for another release point)",
          "unknown (the newest cut record is for another release point)"
        elif .event == "workflow_dispatch" and (.actor != "github-actions[bot]"
            or .inputs.version != "" or .inputs.p != "" or .inputs.confirm) then
          "`\(.actor)` (workflow_dispatch, \($cut))",
          "version=\(.inputs.version | shown), p=\(.inputs.p | shown), confirm=`\(.inputs.confirm)`"
        else
          (if .event == "schedule" then "schedule" else "backstop" end) as $e
          | "none (\($e), \($cut))", "none (\($e))"
        end' "$dir/cut-record.json" 2>/dev/null) || lines=''
    rm -rf "$dir"
    [ "$(grep -c . <<<"$lines")" = 2 ] || return 1
    DISPATCHER=$(head -1 <<<"$lines")
    INPUTS=$(tail -1 <<<"$lines")
    [[ "$DISPATCHER" != unknown* ]] ||
      echo "::warning::release-record: the newest cut record for v$version is for another release point; the record says the dispatcher is unknown." >&2
    return 0
  done
  return 0
}

close() {
  "$GH" api --method PATCH "repos/$REPO/issues/$1" -f state=closed -f state_reason=completed >/dev/null ||
    fail "could not close #$1."
}

# An earlier run's record: the issue with this exact title and the label.
listing=$("$GH" api --paginate "repos/$REPO/issues?labels=$LABEL&state=all&per_page=100") ||
  fail "could not list the $LABEL issues."
existing=$(jq -rs --arg t "$title" \
  '[.[][] | select(.pull_request == null and .title == $t)] | first | if . == null then "" else "\(.number) \(.state)" end' \
  <<<"$listing") || fail "could not read the $LABEL issues."
if [ -n "$existing" ]; then
  number=${existing%% *}
  [[ "$number" =~ ^[1-9][0-9]*$ ]] || fail "the $LABEL listing gave no issue number."
  if [ "${existing#* }" = open ]; then close "$number"; fi
  echo "v$version is already recorded: #$number."
  exit 0
fi

if ! who; then
  DISPATCHER="could not be read (the cut record for v$version)"
  INPUTS='could not be read'
  echo "::warning::release-record: the cut record for v$version could not be read; the record says so." >&2
fi
body+="
- Dispatcher: $DISPATCHER
- Inputs: $INPUTS"

# The label first, so the record is never opened without it.
if ! "$GH" api "repos/$REPO/labels/$LABEL" >/dev/null 2>&1; then
  "$GH" api --method POST "repos/$REPO/labels" -f name="$LABEL" -f color=0e8a16 \
    -f description='One closed issue per npm release' >/dev/null || fail "could not create the $LABEL label."
fi

number=$("$GH" api --method POST "repos/$REPO/issues" -f title="$title" -f body="$body" \
  -f "labels[]=$LABEL" --jq .number) || fail "could not open the issue \"$title\"."
[[ "$number" =~ ^[1-9][0-9]*$ ]] || fail "opening \"$title\" gave no issue number."

login_ok=true
if [[ "$ASSIGNEE" =~ ^[A-Za-z0-9-]{1,39}$ ]]; then
  assigned=$("$GH" api --method POST "repos/$REPO/issues/$number/assignees" -f "assignees[]=$ASSIGNEE" \
    --jq "[.assignees[].login] | index(\"$ASSIGNEE\") != null" 2>/dev/null) || assigned=false
  [ "$assigned" = true ] || echo "::warning::release-record: #$number was not assigned to $ASSIGNEE." >&2
else
  login_ok=false
fi

close "$number"
echo "Recorded v$version: #$number."
# A missing or malformed login is a setup fault, not a flaky call: the record
# is kept, and the job fails so somebody sets the repo variable.
if [ "$login_ok" = false ]; then
  echo "::error::release-record: #$number was not assigned: OWNER_GITHUB_LOGIN is empty or not a GitHub login. Set the repo variable." >&2
  exit 1
fi
