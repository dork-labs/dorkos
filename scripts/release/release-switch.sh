#!/usr/bin/env bash
# release-switch.sh — turn the daily release's switch back on, and wake it.
#
# Changing a repository variable starts no workflow, and GitHub drops most of
# daily-release.yml's timer ticks, so a release that waited behind the switch
# stayed put until a person started a run (Dec 30: a green release QA run, and
# no tag). This turns DAILY_RELEASE_LIVE on, reads it back, and starts one
# `action=advance` run. That moves a release in flight, which includes a cut or a
# rollback that stopped part way; it never starts a new release.
#
# Usage:   scripts/release/release-switch.sh on
# Who:     the release lead, only with the PM's OK to turn the switch back on.
#          That OK covers the one run this starts, and nothing else.
#
# At most one run, and never beside one it can see:
#   - the switch is already on: nothing to do, so nothing is started;
#   - a daily-release run is waiting to start: it plans after this, with the
#     switch on, so it is the wake. GitHub also keeps one pending run per
#     concurrency group, so a dispatch now would replace it. A rehearsal looks
#     the same here and moves nothing, so the output says to check;
#   - a run is in progress: it may have read `off` when it planned, and then it
#     writes nothing. So this waits for it to finish, reads the runs and the
#     switch again, and starts the run after it.
# A run that joins the line between the last look and the dispatch is replaced
# by this one: seconds, and there is no call that does both.
# It starts nothing and exits 1 when the run it waited for failed or answered
# REFUSE (the PM decides), when that run is still going after 15 minutes, when
# someone turned the switch off meanwhile, or when any of it can't be read. The
# switch stays as it is.
# One dispatch, never tried again: a call that failed may still have landed.
#
# Needs gh, signed in with write access. Fixtures: scripts/test-release-switch.sh.
set -euo pipefail

REPO=dork-labs/dorkos
VAR=DAILY_RELEASE_LIVE
RUNS=https://github.com/$REPO/actions/workflows/daily-release.yml
RUN_URL=https://github.com/$REPO/actions/runs
# For the fixtures only.
POLL_SECONDS=${RELEASE_SWITCH_POLL_SECONDS:-15}
# 15 minutes at 15 s. Of the last 100 daily-release runs on Dec 30 the longest
# took 5.7 minutes, and half took under 2.
MAX_POLLS=60

die() {
  echo "release-switch: $*" >&2
  exit 1
}

# runs: how many runs wait to start, then the id of each one in progress. Only
# runs made in the last six hours count: GitHub can leave a dead run `queued`
# for weeks (as release-wake.yml).
runs() {
  gh api "repos/$REPO/actions/workflows/daily-release.yml/runs?per_page=50" --jq '
    [.workflow_runs[] | select(.status != "completed" and (.created_at | fromdateiso8601) > now - 21600)]
    | [(map(select(.status != "in_progress")) | length)] + map(select(.status == "in_progress") | .id)
    | map(tostring) | join(" ")'
}

# judge <run id>: goes on only if that finished run neither failed nor refused.
# A REFUSE ends green: its `plan` job only prints a warning, which GitHub keeps
# as an annotation.
judge() {
  local ended plan refused
  local url=$RUN_URL/$1
  ended=$(gh api "repos/$REPO/actions/runs/$1" --jq .conclusion) || die "can't read how the last run ended. No run was started: $url"
  [ "$ended" = success ] || die "the last run ended as \"$ended\". No run was started. Ask the PM: $url"
  plan=$(gh api "repos/$REPO/actions/runs/$1/jobs?per_page=100" --jq '[.jobs[] | select(.name == "plan") | .id] | last') ||
    die "can't read what the last run decided. No run was started: $url"
  [[ "$plan" =~ ^[0-9]+$ ]] || die "can't read what the last run decided. No run was started: $url"
  refused=$(gh api "repos/$REPO/check-runs/$plan/annotations?per_page=100" \
    --jq '[.[] | select(.message | startswith("daily-release: REFUSE"))] | length') ||
    die "can't read what the last run decided. No run was started: $url"
  [ "$refused" = 0 ] || die "the last run answered REFUSE. No run was started. Ask the PM: $url"
}

if [ "$#" -ne 1 ] || [ "$1" != on ]; then
  echo "Usage: scripts/release/release-switch.sh on" >&2
  exit 2
fi

before=$(gh variable get "$VAR" -R "$REPO") || die "could not read $VAR. Nothing was changed."
if [ "$before" = on ]; then
  echo "$VAR is already on. Nothing was changed or started."
  exit 0
fi

gh variable set "$VAR" -R "$REPO" --body on || die "could not turn $VAR on. No run was started."
after=$(gh variable get "$VAR" -R "$REPO") || die "could not read $VAR back. No run was started."
[ "$after" = on ] || die "$VAR reads \"$after\" after it was set. No run was started."
echo "$VAR is on."

polls=0
waited=''
while :; do
  got=$(runs) || die "$VAR is on, but the daily-release runs can't be read. No run was started: $RUNS"
  [[ "$got" =~ ^[0-9]+(\ [0-9]+)*$ ]] || die "$VAR is on, but the daily-release runs can't be read. No run was started: $RUNS"
  going=" ${got#"${got%% *}"} "
  for id in $waited; do
    case "$going" in *" $id "*) ;; *) judge "$id" ;; esac
  done
  if [ "${got%% *}" -gt 0 ]; then
    echo "A daily-release run is waiting to start, so no other run was started: $RUNS"
    echo "Check that it moves the release. If it is a rehearsal, it moves nothing: ask the PM."
    exit 0
  fi
  waited=$(tr -s ' ' <<<"$going" | sed 's/^ //; s/ $//')
  [ -n "$waited" ] || break
  [ "$polls" -gt 0 ] || echo "A daily-release run is in progress and may have read the switch as off. Waiting for it to finish."
  polls=$((polls + 1))
  if [ "$polls" -ge "$MAX_POLLS" ]; then
    for id in $waited; do echo "Still running: $RUN_URL/$id" >&2; done
    die "$VAR is on, but a daily-release run has not finished in time. No run was started."
  fi
  sleep "$POLL_SECONDS"
done

# The wait can be minutes long, and someone may have turned the switch off.
after=$(gh variable get "$VAR" -R "$REPO") || die "could not read $VAR again. No run was started."
[ "$after" = on ] || die "$VAR now reads \"$after\": someone changed it. No run was started."

out=$(gh workflow run daily-release.yml -R "$REPO" --ref main -f action=advance) ||
  die "$VAR is on, but the run may not have started. Look before you start one by hand: $RUNS"
url=$(grep -oE 'https://github\.com/[^[:space:]]+/actions/runs/[0-9]+' <<<"$out" | head -n 1 || true)
echo "Started one advance run: ${url:-$RUNS}"
echo "If it answers REFUSE or a step fails, stop and ask the PM."
