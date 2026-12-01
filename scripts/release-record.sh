#!/usr/bin/env bash
# release-record.sh: leaves one public record of an npm release and notifies
# Dorian (DOR-5574, Security R4). Release Publish's `record` job runs main's
# copy of it once `publish` has succeeded, with GH_TOKEN (issues: write) and
# REPO (owner/name):
#
#   bash scripts/release-record.sh <X.Y.Z> <P, 40 hex> <run id>
#
# It opens one issue titled "Released vX.Y.Z", labelled release-record, assigns
# it to doriancollier so GitHub notifies him, and closes it. The body holds the
# version, the release point P, the run id with its link and the rollback
# command, nothing else; the issue is public. Every argument is checked for its
# exact format before any call, and a refusal does not repeat the argument.
#
# Re-runs open nothing new: an issue with this title and label (open or closed)
# is the record; an open one is closed. Assigning is best effort: when it does
# not take, the record is still opened and closed, with a warning. The label is
# created when it is missing. GH=<path> swaps the gh binary (the fixtures).
#
# Exit 0 recorded (or already recorded); 1 a GitHub call failed; 2 usage or a
# malformed argument.
set -euo pipefail

GH=${GH:-gh}
LABEL=release-record
ASSIGNEE=doriancollier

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

# The label first, so the record is never opened without it.
if ! "$GH" api "repos/$REPO/labels/$LABEL" >/dev/null 2>&1; then
  "$GH" api --method POST "repos/$REPO/labels" -f name="$LABEL" -f color=0e8a16 \
    -f description='One closed issue per npm release' >/dev/null || fail "could not create the $LABEL label."
fi

number=$("$GH" api --method POST "repos/$REPO/issues" -f title="$title" -f body="$body" \
  -f "labels[]=$LABEL" --jq .number) || fail "could not open the issue \"$title\"."
[[ "$number" =~ ^[1-9][0-9]*$ ]] || fail "opening \"$title\" gave no issue number."

assigned=$("$GH" api --method POST "repos/$REPO/issues/$number/assignees" -f "assignees[]=$ASSIGNEE" \
  --jq "[.assignees[].login] | index(\"$ASSIGNEE\") != null" 2>/dev/null) || assigned=false
[ "$assigned" = true ] || echo "::warning::release-record: #$number was not assigned to $ASSIGNEE." >&2

close "$number"
echo "Recorded v$version: #$number."
