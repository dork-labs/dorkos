# shellcheck shell=bash
# release-watch-runs.sh — the `runs` check of scripts/release-watch.sh, which
# sources it for its result, behind, GH, REPO and PUBLISHED_AT.
#
# The other checks look at what shipped; this one reads the release-surface
# WORKFLOW RUNS for X.Y.Z. v0.154.0's Community image run failed (run
# 49690395707) and no check probes that image or the native browser artifact,
# so nothing opened an issue; a failed Docker run only showed as "owed" after
# the grace. One id per surface, runs/<surface>, from the newest run tied to
# the version (a later good run, or a re-run, wins over an earlier failure;
# a re-run keeps its created_at, so the newest is by run_started_at):
#
#   community       publish-community.yml, the vX.Y.Z tag push (head_branch).
#   browser-native  browser-native-release-artifact.yml, dispatched --ref vX.Y.Z.
#   docker          publish-docker.yml on main, titled "Publish Docker Image vX.Y.Z".
#   desktop         desktop-release.yml on main, "Desktop Release vX.Y.Z" (a
#                   rehearsal's title ends " (rehearsal)", so it never counts).
#   homebrew        update-homebrew.yml on main, "Update Homebrew Formula vX.Y.Z".
#
# failure, timed_out or startup_failure fails; success passes; a run still
# going, cancelled or skipped is a skip; no run yet is `behind` (a skip in the
# grace, then owed, or fail with RELEASE_WATCH_SURFACES=daily); runs that
# cannot be read are a skip. Details are public: workflow names, conclusions
# and run links, never a log. Fixtures: scripts/test-release-watch-runs.sh.

# <id>|<workflow file>|<run title before " vX.Y.Z">; no title: the run's
# branch is the tag (a tag push, or a dispatch on the tag's ref).
RUN_SURFACES='community|publish-community.yml|
browser-native|browser-native-release-artifact.yml|
docker|publish-docker.yml|Publish Docker Image
desktop|desktop-release.yml|Desktop Release
homebrew|update-homebrew.yml|Update Homebrew Formula'

runs_plan() {
  local id _
  while IFS='|' read -r id _; do echo "runs/$id"; done <<<"$RUN_SURFACES"
}

check_runs() {
  local v=$1 id file title query filter row st concl url
  while IFS='|' read -r id file title; do
    if [ -z "$title" ]; then
      query="event=$([ "$id" = community ] && echo push || echo workflow_dispatch)&branch=v$v&per_page=20"
      filter=".head_branch == \"v$v\""
    else
      query="event=workflow_dispatch&branch=main&per_page=50"
      filter=".display_title == \"$title v$v\""
    fi
    if ! row=$("$GH" api "repos/$REPO/actions/workflows/$file/runs?$query" \
      --jq "[.workflow_runs[] | select($filter)] | sort_by(.run_started_at // .created_at, .id) | last |
        if . == null then \"none\" else \"\\(.status) \\(.conclusion // \"-\") \\(.html_url)\" end" 2>/dev/null); then
      result "runs/$id" skip "the $file runs could not be read"
      continue
    fi
    if [ "$row" = none ]; then
      behind "runs/$id" "no $file run for v$v yet"
      continue
    fi
    read -r st concl url <<<"$row"
    if ! [[ "$st" =~ ^[a-z_]+$ && "$concl" =~ ^([a-z_]+|-)$ && "${url:-}" =~ ^https://[A-Za-z0-9./_-]+$ ]]; then
      result "runs/$id" skip "the $file runs could not be read"
    elif [ "$st" != completed ]; then
      result "runs/$id" skip "$file for v$v is $st: $url"
    else
      case "$concl" in
        success) result "runs/$id" pass "$file succeeded for v$v: $url" ;;
        failure | timed_out | startup_failure) result "runs/$id" fail "$file for v$v ended $concl: $url" ;;
        *) result "runs/$id" skip "$file for v$v ended $concl: $url" ;;
      esac
    fi
  done <<<"$RUN_SURFACES"
}
