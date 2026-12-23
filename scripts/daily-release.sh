#!/usr/bin/env bash
# daily-release.sh — what the daily release does next, and from which commit.
#
#   scripts/daily-release.sh facts
#   scripts/daily-release.sh decide <facts.json>
#   scripts/daily-release.sh pick <previous>
#   scripts/daily-release.sh pin <version> <P-sha>
#   scripts/daily-release.sh commits <checkout> <previous> <P-sha>
#   scripts/daily-release.sh summary <state.json> | step-outputs
#   scripts/daily-release.sh plan|cut|inputs|inputs-cut|inputs-pin ...   (release/daily-release-cut.sh)
#   scripts/daily-release.sh surfaces|homebrew <version>
#   scripts/daily-release.sh backmerge <version> <checkout of main at B> <B>
#   scripts/daily-release.sh rebackmerge <version>
#   scripts/daily-release.sh rehearse <checkout of main at B> <B>
#
# DOR-5123 (design §1, §2). daily-release.yml runs it as a state machine: each
# run reads GitHub's state and takes one step, so it resumes after any failure.
#
# `facts` reads (GitHub, npm; read-only) whether a release is in flight: a
#   release/vX.Y.Z branch newer than main's VERSION, its release PR, tag,
#   native artifact run, Release Publish runs (running, or a success created
#   after that artifact run, and its age: npm can take minutes to show a
#   published version, so PUBLISH waits for it, and refuses after an hour,
#   never publishing twice), npm version, GitHub release and back-merge PR; the
#   oldest open issue labelled HOLD_LABEL (release-hold); and, for a rollback,
#   npm's versions and the commit the release before BAD_VERSION was cut at.
#   When a cut could be next, `previous`: npm's latest, and `previousWhy` when
#   its tag disagrees (scripts/release/daily-release-previous.sh). ACTION (cut|advance|rollback), BAD_VERSION and DAILY_RELEASE_HOLD come
#   from the env. The release PR counts only from this repository's
#   release-commit/vX.Y.Z branch, and the back-merge PR only from its
#   release-backmerge/vX.Y.Z into main (backmerge_prs). REHEARSE=true marks a
#   rehearsal's facts. SLOT_DUE=false (daily-release.yml's `due` job: today's
#   cut slot has not come or is used) marks `slotDue: false`; anything else is
#   true. The surfaces are read from their runs:
#   desktop-release.yml and publish-docker.yml find theirs by run title
#   (`Desktop Release vX.Y.Z`, `Publish Docker Image vX.Y.Z`; a draft release
#   alone is not "surfaces done"), and update-homebrew.yml has run once a
#   dispatch on main started at or after the release was published.
# `decide` prints exactly one line:
#   CUT                    pick P and cut release/vX.Y.Z there
#   RESUME <X.Y.Z> <P>     release/vX.Y.Z is at a main commit P with no
#                          release PR (a cut that stopped half way): the gate
#                          must still ship P, then the cut job redoes the rest
#   ROLLBACK <bad> <prev> <P_prev>   cut release/v<bad+1> at P_prev, the
#                          commit v<prev> was cut at (design §6). A cut or advance
#                          decides it again for that branch left at P_prev with no
#                          release PR, held only by DAILY_RELEASE_HOLD (DOR-5605)
#   QA <X.Y.Z> <P> <tip>   the tag waits for QA's GO alone and release-qa.yml
#                          has no run for this version, P and release-branch
#                          tip (a pick since a green run moves the tip, so it
#                          is dispatched again for the new one): dispatch it
#                          (DOR-5740). A run going waits (`WAIT release-qa
#                          ...`); a failed one refuses (`REFUSE release-qa
#                          failed ...`) until a person or a fix acts; a green
#                          one is the gate's to count
#   TAG|PUBLISH|SURFACES|HOMEBREW|BACKMERGE <X.Y.Z>   advance the release in
#                          flight. HOMEBREW also finishes the latest release
#                          after its back-merge, when its desktop release was
#                          published later than the back-merge landed.
#   REBACKMERGE <X.Y.Z>    the app's open back-merge PR for the release in
#                          flight conflicts with main (GitHub's mergeable is
#                          CONFLICTING; MERGEABLE or UNKNOWN waits). Never on a
#                          rehearsal.
#   WAIT <why>             something is running or a person must act
#   NONE <why>             nothing to do. With nothing in flight and slotDue
#                          false, `NONE today's slot is not due or already
#                          used`: only a new cut waits for the slot; a release
#                          in flight, and an owed HOMEBREW, never do
#   REFUSE <why>           a read failed, or the request is not built yet
# `pick` prints `P <sha>` for the newest main commit of the last WINDOW_HOURS
#   (48) whose newest full run (FULL_RUN_WORKFLOWS, push or schedule on main)
#   is green and that scripts/release-gate.sh (GATE) can cut: on main's first
#   parent, not reverted, every required check green in the merge queue.
#   Otherwise `NONE <why>`. At most MAX_CANDIDATES commits go to the gate.
#   <previous> is the release before; the gate is asked with a version the cut
#   makes from it (cut_answer), so it reads the range since v<previous>.
#   The cut comes before QA can check P, so a gate answer that refuses only for
#   QA's GO (rule 5, checked last) still cuts (cuttable). Security's part of the
#   gate (rule 4) holds at the cut as before. TAG waits for the whole gate.
#   A refusal for the PM's GO on a merge (rule 6, DOR-5741) names its squash:
#   the candidates that hold it are passed over unasked (pm_go_below, holds),
#   so the cut takes the newest P below that merge. A merge that landed before
#   v<previous>'s back-merge leaves nothing below it to cut (VERSION there is
#   older than <previous>): `NONE`, naming the PR that waits for the PM.
# `pin` asks the same gate about one named commit, with no window and no
#   full-run prefilter (the gate re-reads the full run itself): `P <sha>` when
#   it can cut, otherwise `NONE <why>`: it never steps back. A rollback names P_prev this way.
# `commits` prints release-commit.ts's --commits file: `<sha> <subject>`, then
#   a tab and the tab-separated paths each commit added, for v<previous>..P.
# `summary` renders the step summary (scripts/release/daily-release-summary.sh).
#
# THE STEPS AFTER NPM (DOR-5574). Each writes only what it names, and any
# refusal writes nothing and opens one issue (GH_TOKEN, issues: write):
# `surfaces` resolves tag vX.Y.Z to its commit R, which must be the tip of
#   release/vX.Y.Z; builds the notes from the `## [X.Y.Z]` section of
#   CHANGELOG.md at R, checked by main's .claude/scripts/release_mentions.py;
#   creates the draft release with them (APP_TOKEN, contents: write), or sets
#   an existing draft's body to them (a published release is left alone only
#   when desktop-release.yml has a run for the tag, which published it); then
#   prints desktop-release.yml and publish-docker.yml, one a line, each only
#   while it has no run for the tag (a running one counts).
# `homebrew` prints update-homebrew.yml once the release is published with its
#   .dmg.
# Neither dispatches: daily-release.yml's last `advance` step does, with an app
#   token that only it sees (DOR-5739), so each run's finish wakes the release.
#   Their stdout is only those file names; anything else goes to stderr.
# `backmerge` resolves R the same way, requires it one commit ahead of main's
#   tip B with its parent as the merge base, and runs main's
#   scripts/release/backmerge.ts (pick R onto the checkout of B, stamp the agent
#   release notes, check every changed path, commit through the Git Data API
#   onto release-backmerge/vX.Y.Z with APP_TOKEN); then opens that branch's PR
#   to main, labelled skip-changelog, and arms auto-merge at that commit.
# `rebackmerge` (DOR-5574) closes the app's back-merge PR for <version> when it
#   still conflicts with main, with a fixed comment, and deletes
#   release-backmerge/v<version>, so the next run back-merges onto main's new
#   tip; scripts/release/daily-release-rebackmerge.sh says how, and when it
#   opens the back-merge issue instead.
#
# THE REHEARSAL. `rehearse` replays those three steps, print only, for the
# newest version on npm; scripts/release/daily-release-rehearse.sh says how.
#
# THE HOLD. A cut waits while DAILY_RELEASE_HOLD (a repository variable) is set
# or any issue labelled release-hold is open. A rollback opens that issue, with
# the workflow's own token, so the next daily cut does not ship the bad code
# again; closing it, once the fix is on main, lets the cuts resume. Either kind
# stops new cuts only, never a release already in flight.
#
# GH, NPM, NODE and PYTHON override the binaries; TOOLS is main's checkout
# that holds this file (scripts/release, .claude/scripts); REPO defaults to
# $GITHUB_REPOSITORY, then dork-labs/dorkos; NOW (ISO 8601) overrides the clock.
# Exit codes: 0 an answer was printed, or the step was taken; 1 a step refused
# or failed (its issue is open); 2 usage or unreadable input.
# Fixtures: scripts/test-daily-release.sh.
set -uo pipefail

GH=${GH:-gh}
NPM=${NPM:-npm}
REPO=${REPO:-${GITHUB_REPOSITORY:-dork-labs/dorkos}}
WINDOW_HOURS=${WINDOW_HOURS:-48}
MAX_CANDIDATES=${MAX_CANDIDATES:-5}
FULL_RUN_WORKFLOWS=${FULL_RUN_WORKFLOWS:-browser-test.yml test.yml}
GATE=${GATE:-$(dirname "${BASH_SOURCE[0]}")/release-gate.sh}
HOLD_LABEL=${HOLD_LABEL:-release-hold}
NODE=${NODE:-node}
PYTHON=${PYTHON:-python3}
TOOLS=${TOOLS:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}
PACKAGE=dorkos
SEMVER='^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'
SHA_RE='^[0-9a-f]{40}$'
# The back-merge branch, and the app that opens its PR (backmerge, with the
# merge-tail app token): only that author's PRs are ever closed or counted.
BACKMERGE_REF='^release-backmerge/v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'
BACKMERGE_AUTHOR='dorkos-merge-tail[bot]'
ISO_RE='^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$'
# The surface runs' titles (each workflow's run-name), followed by " vX.Y.Z".
DESKTOP_RUN='Desktop Release'
DOCKER_RUN='Publish Docker Image'
# shellcheck source=release/daily-release-previous.sh
. "$(dirname "${BASH_SOURCE[0]}")/release/daily-release-previous.sh"

usage() {
  sed -n '4,13p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
  exit 2
}
err() {
  echo "daily-release: $*" >&2
  exit 2
}

# REPO goes into API paths and jq filters: owner/name, nothing else.
[[ "$REPO" =~ ^[A-Za-z0-9_-][A-Za-z0-9_.-]*/[A-Za-z0-9_-][A-Za-z0-9_.-]*$ ]] && [[ "$REPO" != *..* ]] ||
  err "REPO is not owner/name"

now_iso() { echo "${NOW:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}"; }

# since <hours>: NOW minus that many hours, as ISO 8601 UTC.
since() {
  jq -rn --arg now "$(now_iso)" --argjson h "$1" '$now | fromdateiso8601 - ($h * 3600) | todateiso8601'
}

decide() {
  local f=$1
  jq -e 'type == "object"' "$f" >/dev/null 2>&1 || err "unreadable facts: $f"
  jq -r '
    def semver: type == "string" and test("^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)$");
    def sha: type == "string" and test("^[0-9a-f]{40}$");
    # What stops a cut, or a RESUME: the hold, PREVIOUS refused, a hand release.
    def stop($f): if ($f.hold // "") != "" then "WAIT DAILY_RELEASE_HOLD is set: \($f.hold)"
      elif $f.holdIssue != null then "WAIT the release-hold issue #\($f.holdIssue.number) is open: \($f.holdIssue.title)"
      elif ($f.previousWhy // "") != "" then "REFUSE \($f.previousWhy)"
      elif $f.mainVersion != $f.previous then
        "WAIT main VERSION \($f.mainVersion) is not v\($f.previous), the latest dorkos on npm, and no release branch is in flight (a release by hand is in progress)"
      else null end;
    . as $f
    | ($f.inflight) as $i
    | ($f.rollback // {}) as $r
    | if ($f.unreadable // ["facts"] | length) > 0 then "REFUSE unreadable: " + ($f.unreadable // ["facts"] | join(", "))
      elif $f.action == "rollback" then
        if ($r.bad | semver | not) then "REFUSE a rollback needs bad_version as X.Y.Z"
        elif $r.newest != $r.bad then
          "REFUSE \($r.bad) is not the newest published version (npm has \($r.newest // "none")); only the newest can be rolled back"
        elif ($r.prev | semver | not) then "REFUSE npm has no version before \($r.bad) to roll back to"
        elif ($r.pPrev | sha | not) then
          "REFUSE the commit v\($r.prev) was cut at is unknown (no tag v\($r.prev), or GitHub could not compare it with main)"
        elif $r.aheadBy != 1 then
          "REFUSE v\($r.prev) is \($r.aheadBy) commits ahead of main, not one release commit on top of it, so main cannot rebuild it; roll back by hand"
        elif $i != null and $i.version != $r.bad then
          "REFUSE release v\($i.version) is in flight; a rollback cuts only when nothing newer than v\($r.bad) is (if it is this rollback, it advances on its own)"
        else "ROLLBACK \($r.bad) \($r.prev) \($r.pPrev)" end
      elif (["cut", "advance"] | index($f.action)) == null then "REFUSE unknown action \($f.action)"
      elif $i != null then
        ("v" + $i.version) as $v
        | if $i.pr == "open" then "WAIT the release PR #\($i.prNumber) for \($v) is open"
          elif $i.pr != "merged" then
            if ($i.branchSha | sha | not) or $i.branchSha != $i.base then
              "WAIT release/\($v) has no merged release PR and is not at a main commit (cut by hand?)"
            elif $r.pPrev == $i.branchSha and $r.newest == $r.bad and $r.aheadBy == 1 and ($r.prev | semver) then (if ($f.hold // "") != "" then "WAIT DAILY_RELEASE_HOLD is set: \($f.hold)" else "ROLLBACK \($r.bad) \($r.prev) \($r.pPrev)" end)
            elif ($r.bad // "") != "" and ($f.holdIssue.title // "") == "Release hold: v\($r.bad) was rolled back" then "REFUSE release/\($v) is the rollback of v\($r.bad), but the branch is not at the commit of v\($r.prev // "?") (\($r.pPrev // "?")) with v\($r.bad) the newest on npm and v\($r.prev // "?") one commit on main; a rollback ships only that commit"
            else stop($f) // "RESUME \($i.version) \($i.branchSha)" end
          elif $i.tag | not then
            if $i.tagGate == "SHIP" then "TAG \($i.version)"
            # Only the GO of QA is missing: release-qa.yml tests the release
            # branch tip, cut at P (DOR-5740). A failed run for this tip is never
            # dispatched again on its own; a green one leaves the gate answer
            # standing.
            elif $i.qaRun == "none" and ($i.base | sha) and ($i.branchSha | sha) then "QA \($i.version) \($i.base) \($i.branchSha)"
            elif $i.qaRun == "pending" then "WAIT release-qa for \($v) at P \($i.base[0:12]), tip \($i.branchSha[0:12]), is running"
            elif $i.qaRun == "failure" then "REFUSE release-qa failed for \($v) at P \($i.base[0:12]), tip \($i.branchSha[0:12]); see its run"
            else "WAIT the tag for \($v) waits for release-gate.sh at P \($i.base): \(($i.tagGate // "REFUSE it was not asked") | ltrimstr("REFUSE "))" end
          elif $i.onNpm | not then
            if $i.artifact == "success" then
              if $i.publishInFlight then "WAIT a Release Publish run is in progress"
              # Never publish twice: a success npm does not show yet waits, then refuses.
              elif $i.publishDone == true then
                if (($i.publishDoneMinutes // 61) | type != "number" or . > 60) then
                  "REFUSE Release Publish for \($v) succeeded over an hour ago but npm does not show it"
                else "WAIT Release Publish for \($v) succeeded; waiting for npm to show it" end
              # Never retry by itself: a failed run may have published already,
              # and a run that keeps failing would wake this flow forever.
              elif ($i.publishFailed // "") != "" then
                "REFUSE Release Publish for \($v) concluded \($i.publishFailed); a person re-dispatches it"
              else "PUBLISH \($i.version)" end
            elif $i.artifact == "none" then "WAIT no native artifact run for \($v) yet"
            elif $i.artifact == "pending" then "WAIT the native artifact build for \($v) is running"
            else "REFUSE the native artifact build for \($v) concluded \($i.artifact)" end
          elif ($i.desktop // "none") == "none" or ($i.docker // "none") == "none" then "SURFACES \($i.version)"
          elif $i.release == "published" and $i.dmg == true and $i.homebrew == "none" then "HOMEBREW \($i.version)"
          elif $i.backmerge == "none" then "BACKMERGE \($i.version)"
          elif $i.backmerge == "open" and ($i.backmergeMergeable // "") == "CONFLICTING"
            and (($i.backmergePr // 0) | type == "number" and . > 0) then
            if $f.rehearse == true then "WAIT the \($v) back-merge PR #\($i.backmergePr) conflicts with main (a rehearsal closes nothing)"
            else "REBACKMERGE \($i.version)" end
          elif $i.backmerge == "open" then "WAIT the \($v) back-merge PR is open"
          else "WAIT \($v) is back-merged but main VERSION reads \($f.mainVersion)" end
      elif ($f.homebrewOwed | semver) then "HOMEBREW \($f.homebrewOwed)"
      elif $f.action == "advance" then "NONE no release in flight"
      # Only a new cut waits for the slot; false only when SLOT_DUE said so.
      elif $f.slotDue == false then "NONE today\u0027s slot is not due or already used"
      else stop($f) // "CUT"
      end' "$f" || err "could not decide"
}

# semver_gt <a> <b>: is a newer than b?
semver_gt() {
  jq -en --arg a "$1" --arg b "$2" '($a | split(".") | map(tonumber)) > ($b | split(".") | map(tonumber))' >/dev/null
}

facts() {
  local unreadable=() raw main='' previous='' inflight='null' rollback
  mark() { unreadable+=("$1"); }

  if raw=$("$GH" api "repos/$REPO/contents/VERSION?ref=main" --jq '.content | @base64d | gsub("\\s"; "")') &&
    [[ "$raw" =~ $SEMVER ]]; then main=$raw; else mark 'main VERSION'; fi
  # The newest release/vX.Y.Z branch newer than main's VERSION is in flight:
  # main's VERSION moves only when the back-merge lands (design §4).
  local version='' sha=''
  if [ -n "$main" ] && raw=$("$GH" api --paginate "repos/$REPO/git/matching-refs/heads/release/v" \
    --jq '.[] | "\(.ref | ltrimstr("refs/heads/release/v")) \(.object.sha)"'); then
    while read -r v s; do
      [[ "$v" =~ $SEMVER ]] || continue
      semver_gt "$v" "$main" || continue
      if [ -z "$version" ] || semver_gt "$v" "$version"; then version=$v sha=$s; fi
    done <<<"$raw"
  elif [ -n "$main" ]; then mark 'release branches'; fi

  if [ -n "$version" ]; then
    local base='' pr='none' prNumber=0 tag=false artifact=none onNpm=false backmerge=none inflightPublish=false
    local release=none publishedAt='' dmg=0 desktop=none docker=none homebrew=none
    if raw=$("$GH" api "repos/$REPO/compare/main...$sha" --jq .merge_base_commit.sha) && [[ "$raw" =~ ^[0-9a-f]{40}$ ]]; then
      base=$raw
    else mark 'release base'; fi
    # Only this repository's release-commit/vX.Y.Z branch is the release PR.
    if raw=$("$GH" api --paginate "repos/$REPO/pulls?state=all&base=release/v$version&head=${REPO%%/*}:release-commit/v$version&per_page=100" \
      --jq ".[] | select(.head.repo.full_name == \"$REPO\" and .head.ref == \"release-commit/v$version\") | \"\\(.number) \\(.state) \\(.merged_at != null)\""); then
      while read -r n s m; do
        [ -n "${n:-}" ] || continue
        if [ "$s" = open ]; then pr=open prNumber=$n
        elif [ "$m" = true ] && [ "$pr" != open ]; then pr=merged prNumber=$n; fi
      done <<<"$raw"
    else mark 'release PRs'; fi
    if raw=$("$GH" api "repos/$REPO/git/matching-refs/tags/v$version" --jq "any(.[]; .ref == \"refs/tags/v$version\")") &&
      [[ "$raw" =~ ^(true|false)$ ]]; then tag=$raw; else mark 'tags'; fi
    local artifactAt=''
    if raw=$("$GH" api "repos/$REPO/actions/workflows/browser-native-release-artifact.yml/runs?branch=v$version&event=workflow_dispatch&per_page=20" \
      --jq '.workflow_runs | sort_by(.created_at) | last | if . == null then "none -" else "\(if .status != "completed" then "pending" else .conclusion end) \(.created_at // "-")" end') &&
      read -r artifact artifactAt <<<"$raw"; then :
    else
      artifact=none
      mark 'native artifact runs'
    fi
    # npm answers a version it does not have with E404 and exit 1.
    local npmerr
    npmerr=$(mktemp) || err "no temp file"
    if raw=$("$NPM" view "dorkos@$version" version 2>"$npmerr"); then
      [ "$raw" = "$version" ] && onNpm=true
    elif ! grep -q E404 "$npmerr"; then mark 'npm'; fi
    rm -f "$npmerr"
    # This token may not see a draft; the surfaces are judged by their runs.
    if raw=$("$GH" api "repos/$REPO/releases?per_page=30" \
      --jq "[.[] | select(.tag_name == \"v$version\")] | first | if . == null then \"none - 0\" else \"\\(if .draft then \"draft\" else \"published\" end) \\(.published_at // \"-\") \\([.assets[]?.name | select(endswith(\".dmg\"))] | length)\" end") &&
      read -r release publishedAt dmg <<<"$raw" && [[ "$release" =~ ^(none|draft|published)$ ]] && [[ "$dmg" =~ ^[0-9]+$ ]]; then :
    else
      release=none dmg=0
      mark 'GitHub releases'
    fi
    if raw=$(surface_run desktop-release.yml "$DESKTOP_RUN" "$version"); then desktop=$raw; else mark 'desktop release runs'; fi
    if raw=$(surface_run publish-docker.yml "$DOCKER_RUN" "$version"); then docker=$raw; else mark 'Docker runs'; fi
    if [ "$release" = published ]; then
      if raw=$(homebrew_since "$publishedAt"); then homebrew=$raw; else mark 'Homebrew runs'; fi
    fi
    # backmerge: open, merged or none, whoever opened it. Only an open PR the
    # app opened is read for mergeable, and only it can become REBACKMERGE.
    local bmPr=0 bmMergeable='' bmClosed=0 bmOpen=0 n s app
    if raw=$(backmerge_prs "$version"); then
      while read -r n s app; do
        [ -n "${n:-}" ] || continue
        if ! [[ "$n" =~ ^[1-9][0-9]*$ ]] || ! [[ "$s" =~ ^(open|merged|closed)$ ]] || ! [[ "$app" =~ ^(true|false)$ ]]; then
          mark 'back-merge PRs'
          break
        fi
        if [ "$s" = open ]; then
          backmerge=open
          [ "$app" = true ] && bmOpen=$((bmOpen + 1)) bmPr=$n
        elif [ "$s" = merged ]; then
          [ "$backmerge" = open ] || backmerge=merged
        elif [ "$app" = true ]; then bmClosed=$((bmClosed + 1)); fi
      done <<<"$raw"
      [ "$bmOpen" -eq 1 ] || bmPr=0
      if [ "$bmPr" -gt 0 ]; then
        bmMergeable=$(backmerge_mergeable "$bmPr" "$version") || mark 'back-merge PR mergeable'
      fi
    else mark 'back-merge PRs'; fi
    # Running, and when the newest success created after this version's newest
    # artifact run finished: its titles name no version, and npm can take
    # minutes to show what it published (Dec 19: a run in that gap published again).
    # And how the newest finished run created after it ended: a failure is
    # never retried by itself.
    local publishAt='-' publishMinutes='null' publishLast='-' publishFailed=''
    # No artifact run time: '9999' sorts after every ISO time, so no run counts.
    [[ "$artifactAt" =~ $ISO_RE ]] || artifactAt='9999'
    if raw=$("$GH" api "repos/$REPO/actions/workflows/release-publish.yml/runs?per_page=10" \
      --jq "\"\\(any(.workflow_runs[]; .status != \"completed\")) \\([.workflow_runs[] | select(.status == \"completed\" and .conclusion == \"success\"
        and (.created_at // \"\") > \"$artifactAt\")] | sort_by(.updated_at) | last | if . == null then \"-\" else .updated_at end) \([.workflow_runs[]
        | select(.status == \"completed\" and (.created_at // \"\") > \"$artifactAt\")]
        | sort_by(.created_at, .id) | last | if . == null then \"-\" else (.conclusion // \"-\") end)\"") &&
      read -r inflightPublish publishAt publishLast <<<"$raw" && [[ "$inflightPublish" =~ ^(true|false)$ ]] &&
      [[ "$publishLast" =~ ^[a-z_-]+$ ]] &&
      { [ "$publishAt" = - ] || { [[ "$publishAt" =~ $ISO_RE ]] &&
        publishMinutes=$(jq -n --arg now "$(now_iso)" --arg t "$publishAt" '($now | fromdateiso8601) - ($t | fromdateiso8601) | . / 60 | floor'); }; }; then :
    else
      inflightPublish=false publishAt='-' publishMinutes='null' publishLast='-'
      mark 'Release Publish runs'
    fi
    [[ "$publishLast" =~ ^(failure|cancelled|timed_out|startup_failure)$ ]] && publishFailed=$publishLast
    # Before TAG: the whole gate for this version at P (the merge base), with
    # the branch tip, as Release Publish asks it: QA's GO and Security's part
    # for exactly this P, and every pick after it (DOR-5689).
    local tagGate=''
    if [ "$pr" = merged ] && [ "$tag" = false ] && [[ "$base" =~ ^[0-9a-f]{40}$ ]] && [[ "$sha" =~ ^[0-9a-f]{40}$ ]]; then
      tagGate=$(gate_answer "$version" "$base" "$sha")
    fi
    # The tag waits for QA's GO alone (the gate checks it last): release-qa.yml
    # for this version, P and the branch tip the gate was asked about, read with
    # the gate's own checks (DOR-5740), says whether to dispatch it, wait for
    # it, or stop for a person. A run for an older tip is none: dispatch anew.
    local qaRun=''
    if [[ "$tagGate" == "REFUSE no QA GO for v$version at P $base;"* ]]; then
      qaRun=$(bash "$GATE" qa-run "$version" "$base" "$sha" 2>/dev/null </dev/null) &&
        [[ "$qaRun" =~ ^(none|pending|success|failure)$ ]] || { qaRun=''; mark 'release-qa runs'; }
    fi
    inflight=$(jq -n --arg version "$version" --arg sha "$sha" --arg base "$base" --arg pr "$pr" \
      --argjson prNumber "$prNumber" --argjson tag "$tag" --arg artifact "$artifact" --argjson onNpm "$onNpm" \
      --arg release "$release" --argjson dmg "$dmg" --arg desktop "$desktop" --arg docker "$docker" \
      --arg homebrew "$homebrew" --arg backmerge "$backmerge" --argjson publish "$inflightPublish" \
      --argjson bmPr "$bmPr" --arg bmMergeable "$bmMergeable" --argjson bmClosed "$bmClosed" \
      --arg tagGate "$tagGate" --arg qaRun "$qaRun" --arg publishAt "$publishAt" --argjson publishMinutes "$publishMinutes" \
      --arg publishFailed "$publishFailed" \
      '{version: $version, branchSha: $sha, base: $base, pr: $pr, prNumber: $prNumber, tag: $tag,
        artifact: $artifact, onNpm: $onNpm, release: $release, dmg: ($dmg > 0), desktop: $desktop,
        docker: $docker, homebrew: $homebrew, backmerge: $backmerge, publishInFlight: $publish,
        publishDone: ($publishAt != "-"), publishDoneAt: (if $publishAt == "-" then null else $publishAt end),
        publishDoneMinutes: $publishMinutes,
        publishFailed: (if $publishFailed == "" then null else $publishFailed end),
        backmergePr: $bmPr, backmergeMergeable: $bmMergeable, backmergeClosed: $bmClosed,
        tagGate: (if $tagGate == "" then null else $tagGate end), qaRun: (if $qaRun == "" then null else $qaRun end)}')
  fi

  # PREVIOUS (scripts/release/daily-release-previous.sh), read only when the
  # next step could be a cut: nothing in flight, or a release branch at a main
  # commit with no release PR (RESUME).
  local previousWhy=''
  if [ "$inflight" = null ] || jq -e '.pr == "none" and .branchSha == .base' <<<"$inflight" >/dev/null; then
    if previous_facts; then previous=$PREV previousWhy=$PREV_WHY; else mark "$PREV_WHY"; fi
  fi

  # The release of PREVIOUS, back-merged (main VERSION reads it) and published
  # with its .dmg after the back-merge landed: its Homebrew dispatch is owed.
  local homebrewOwed='' latestAt latestDmg
  if [ "$inflight" = null ] && [ -n "$main" ] && [ "$main" = "$previous" ] && [ -z "$previousWhy" ]; then
    if raw=$("$GH" api "repos/$REPO/releases?per_page=30" --jq "[.[] | select(.tag_name == \"v$previous\" and .draft == false)]
      | first | if . == null then \"- 0\" else \"\\(.published_at // \"-\") \\([.assets[]?.name | select(endswith(\".dmg\"))] | length)\" end") &&
      read -r latestAt latestDmg <<<"$raw" && [[ "$latestDmg" =~ ^[0-9]+$ ]]; then
      if [ "$latestDmg" -gt 0 ]; then
        if raw=$(homebrew_since "$latestAt"); then [ "$raw" = none ] && homebrewOwed=$previous; else mark 'Homebrew runs'; fi
      fi
    else mark 'GitHub releases'; fi
  fi

  # The hold a rollback opens: the oldest open issue with the label. Pull
  # requests are issues to this API too; a labelled one holds just the same.
  local holdIssue='null'
  # gh prints nothing at all for a --jq result of null, so an empty answer from
  # a call that succeeded means no open hold issue.
  if raw=$("$GH" api "repos/$REPO/issues?labels=$HOLD_LABEL&state=open&sort=created&direction=asc&per_page=1" \
    --jq 'first | if . == null then null else {number, title} end') &&
    raw=${raw:-null} &&
    jq -e 'type == "null" or (type == "object" and (.number | type) == "number")' <<<"$raw" >/dev/null 2>&1; then
    holdIssue=$(jq -c . <<<"$raw")
  else mark 'release-hold issues'; fi

  rollback=$(rollback_for "$inflight") || { rollback='null'; mark 'npm versions'; }

  jq -n --arg now "$(now_iso)" --arg action "${ACTION:-cut}" --arg hold "${DAILY_RELEASE_HOLD:-}" \
    --argjson rehearse "$([ "${REHEARSE:-}" = true ] && echo true || echo false)" \
    --argjson slotDue "$([ "${SLOT_DUE:-true}" = false ] && echo false || echo true)" \
    --arg main "$main" --arg previous "$previous" --argjson inflight "$inflight" \
    --argjson holdIssue "$holdIssue" --argjson rollback "$rollback" --arg homebrewOwed "$homebrewOwed" \
    --arg previousWhy "$previousWhy" --args \
    '{now: $now, action: $action, rehearse: $rehearse, slotDue: $slotDue, hold: $hold, holdIssue: $holdIssue, mainVersion: $main, previous: $previous,
      previousWhy: (if $previousWhy == "" then null else $previousWhy end),
      unreadable: $ARGS.positional, inflight: $inflight, rollback: $rollback,
      homebrewOwed: (if $homebrewOwed == "" then null else $homebrewOwed end)}' ${unreadable[@]+"${unreadable[@]}"}
}

# backmerge_prs <version>: the PRs into main from this repository's
# release-backmerge/v<version>, one line each: `<number> <open|merged|closed>
# <opened by the app: true|false>`. A PR counts only when its head ref is
# exactly that branch (the version is the caller's, never read from a PR) and
# its head repository is this repository (head repo id == base repo id).
backmerge_prs() {
  local v=$1 branch="release-backmerge/v$1"
  [[ "$branch" =~ $BACKMERGE_REF ]] || return 1
  "$GH" api "repos/$REPO/pulls?state=all&head=${REPO%%/*}:$branch&base=main&per_page=100" \
    --jq ".[] | select(.head.ref == \"$branch\" and .base.ref == \"main\" and .head.repo.id != null and .head.repo.id == .base.repo.id) | \"\\(.number) \\(if .state == \"open\" then \"open\" elif .merged_at != null then \"merged\" else \"closed\" end) \\(.user.login == \"$BACKMERGE_AUTHOR\" and .user.type == \"Bot\")\""
}

# backmerge_mergeable <number> <version>: GitHub's mergeable for that PR
# (MERGEABLE, CONFLICTING or UNKNOWN), only while it is open, from this
# repository, with head ref exactly release-backmerge/v<version>; else fail.
backmerge_mergeable() {
  local n=$1 v=$2 raw m state cross ref
  [[ "$n" =~ ^[1-9][0-9]*$ ]] && [[ "$v" =~ $SEMVER ]] || return 1
  raw=$("$GH" pr view "$n" --repo "$REPO" --json mergeable,state,isCrossRepository,headRefName \
    --jq '"\(.mergeable) \(.state) \(.isCrossRepository) \(.headRefName)"') || return 1
  read -r m state cross ref <<<"$raw"
  [[ "$m" =~ ^(MERGEABLE|CONFLICTING|UNKNOWN)$ ]] && [ "$state" = OPEN ] && [ "$cross" = false ] &&
    [[ "$ref" =~ $BACKMERGE_REF ]] && [ "$ref" = "release-backmerge/v$v" ] || return 1
  echo "$m"
}

# surface_run <workflow> <title> <version>: the newest dispatch on main of a
# surface workflow whose run title is "<title> v<version>": none, pending, or
# its conclusion.
surface_run() {
  local raw
  raw=$("$GH" api "repos/$REPO/actions/workflows/$1/runs?event=workflow_dispatch&branch=main&per_page=50" \
    --jq "[.workflow_runs[] | select(.display_title == \"$2 v$3\")] | sort_by(.created_at, .id) | last | if . == null then \"none\" elif .status != \"completed\" then \"pending\" else .conclusion end") &&
    [[ "$raw" =~ ^[a-z_]+$ ]] || return 1
  echo "$raw"
}

# homebrew_since <published_at>: `ran` when update-homebrew.yml has a dispatch
# on main created at or after that time, else `none`.
homebrew_since() {
  local raw
  [[ "$1" =~ $ISO_RE ]] || return 1
  raw=$("$GH" api "repos/$REPO/actions/workflows/update-homebrew.yml/runs?event=workflow_dispatch&branch=main&created=%3E%3D$1&per_page=1" \
    --jq '(.workflow_runs | length) > 0') || return 1
  case "$raw" in true) echo ran ;; false) echo none ;; *) return 1 ;; esac
}

# rollback_facts: what a rollback of BAD_VERSION needs, as one JSON object:
# {bad, newest, prev, pPrev, aheadBy}. newest and prev come from npm's own
# version list (the newest plain X.Y.Z, and the one just below BAD_VERSION);
# pPrev is the merge base of tag v<prev> with main, which is the P it was cut
# at when that tag is exactly one release commit on top of main (aheadBy 1).
# An unknown P is pPrev "" and `decide` refuses; a failed npm read fails.
rollback_facts() {
  local bad=${BAD_VERSION:-} versions newest prev pPrev='' aheadBy=0 out
  versions=$("$NPM" view "$PACKAGE" versions --json 2>/dev/null) || return 1
  versions=$(jq -c --arg re "$SEMVER" '[if type == "array" then .[] else . end | select(type == "string" and test($re))]
    | sort_by(split(".") | map(tonumber))' <<<"$versions" 2>/dev/null) || return 1
  newest=$(jq -r 'last // ""' <<<"$versions")
  prev=$(jq -r --arg bad "$bad" 'index($bad) as $i | if $i == null or $i == 0 then "" else .[$i - 1] end' <<<"$versions")
  if [ -n "$prev" ] &&
    out=$("$GH" api "repos/$REPO/compare/main...v$prev" --jq '"\(.merge_base_commit.sha) \(.ahead_by)"' 2>/dev/null) &&
    [[ "$out" =~ ^([0-9a-f]{40})\ ([0-9]+)$ ]]; then
    pPrev=${BASH_REMATCH[1]} aheadBy=${BASH_REMATCH[2]}
  fi
  jq -cn --arg bad "$bad" --arg newest "$newest" --arg prev "$prev" --arg pPrev "$pPrev" --argjson aheadBy "$aheadBy" \
    '{bad: $bad, newest: $newest, prev: $prev, pPrev: $pPrev, aheadBy: $aheadBy}'
}

# candidates: main commits of the last WINDOW_HOURS, newest first, whose newest
# completed full run of every FULL_RUN_WORKFLOWS workflow (push or schedule on
# main) is green. A cheap filter: the gate re-reads all of it for the one it ships.
candidates() {
  local from commits w wfs green
  from=$(since "$WINDOW_HOURS") || return 1
  commits=$("$GH" api --paginate "repos/$REPO/commits?sha=main&since=$from&per_page=100" --jq '.[].sha') || return 1
  read -ra wfs <<<"$FULL_RUN_WORKFLOWS"
  [ "${#wfs[@]}" -gt 0 ] || return 1
  green=''
  for w in "${wfs[@]}"; do
    local runs
    runs=$("$GH" api --paginate "repos/$REPO/actions/workflows/$w/runs?branch=main&status=completed&created=%3E%3D$from&per_page=100" \
      --jq '.workflow_runs[] | select(.event == "push" or .event == "schedule") | {head_sha, conclusion, created_at, id}') || return 1
    # Newest completed run per commit; keep the commits where it passed.
    runs=$(jq -rs '[group_by(.head_sha)[] | sort_by(.created_at, .id) | last | select(.conclusion == "success") | .head_sha] | .[]' <<<"$runs") || return 1
    if [ -z "$green" ]; then green=$runs; else green=$(comm -12 <(sort <<<"$green") <(sort <<<"$runs")); fi
  done
  local c
  while read -r c; do
    [ -n "$c" ] && grep -qxF "$c" <<<"$green" && echo "$c"
  done <<<"$commits"
  return 0
}

pick() {
  local version=$1 list c n=0 max=$MAX_CANDIDATES first='' below='' found at
  [ -f "$GATE" ] || { echo "NONE scripts/release-gate.sh is not on main yet (#4209), so no commit can be proved"; return 0; }
  list=$(candidates) || { echo "NONE could not read main's commits or full runs"; return 0; }
  [ -n "$list" ] || { echo "NONE no main commit of the last $WINDOW_HOURS h has a green full run"; return 0; }
  while read -r c; do
    # Rule 6 named a merge with no PM GO: every candidate that holds it would
    # refuse the same way, so it is passed over without asking the gate, and
    # it does not count against MAX_CANDIDATES.
    if [ -n "$below" ]; then
      holds "$c" "$below" && continue
      # Below it, main may read an older VERSION: v<previous> is not
      # back-merged there (or that commit shipped already), so no release
      # commit can follow v<previous> from it or from anything older. An
      # unread VERSION goes on: the plan checks it again.
      if at=$(version_at "$c") && [ "$at" != "$version" ]; then
        echo "NONE no commit can be cut below merge ${below:0:12}, which has no PM GO: main reads $at at ${c:0:12}, before v$version was back-merged, so the release waits for the PM's GO (newest, $first)"
        return 0
      fi
    fi
    [ "$n" -lt "$max" ] || break
    n=$((n + 1))
    local answer
    answer=$(cut_answer "$version" "$c")
    if cuttable "$answer"; then
      echo "P $c"
      return 0
    fi
    [ -n "$first" ] || first="${c:0:12}: ${answer#REFUSE }"
    found=$(pm_go_below "$answer")
    if [ -n "$found" ]; then
      # The ask that found the merge is not counted either, once: a refusal for
      # the PM's GO must not use up the last ask and leave the P below untried.
      [ -n "$below" ] || max=$((max + 1))
      below=$found
    fi
  done <<<"$list"
  echo "NONE none of the newest $n main commits with a green full run passed the gate (newest, $first)"
}

# pm_go_below <gate answer>: for a refusal for the PM's GO alone on a merge in
# the range (release-gate.sh rule 6), the squash it names, so the cut steps
# below it (DOR-5741: PM-owned text ships only with the PM's GO, and the rest
# of main still ships). Empty for any other answer, a pick included.
pm_go_below() {
  [[ "$1" =~ ^REFUSE\ no\ PM\ GO\ for\ \#[1-9][0-9]*\ at\ its\ merged\ head\ [0-9a-f]{40}\ \([^\)]*\),\ merged\ as\ ([0-9a-f]{40})[\;\ ] ]] &&
    echo "${BASH_REMATCH[1]}" || :
}

# version_at <commit>: VERSION in main's <commit>. Fails when it cannot be read.
version_at() {
  local raw
  raw=$("$GH" api "repos/$REPO/contents/VERSION?ref=$1" --jq '.content | @base64d | gsub("\\s"; "")' 2>/dev/null) &&
    [[ "$raw" =~ $SEMVER ]] && echo "$raw"
}

# holds <commit> <squash>: whether main's <commit> has <squash> in its history
# (GitHub's compare says ahead or identical). A read that fails answers no, so
# the gate is asked, and the gate decides.
holds() {
  local st
  st=$("$GH" api "repos/$REPO/compare/$2...$1?per_page=1" --jq .status 2>/dev/null) || return 1
  [ "$st" = ahead ] || [ "$st" = identical ]
}

# cuttable <gate answer>: whether the cut may take P. SHIP, or a refusal for
# QA's GO alone: the gate checks it last (rule 5 of release-gate.sh), so that
# refusal means every other rule held. QA's GO names the exact version and P,
# which only exist after the cut; TAG and Release Publish's gate need it. Only
# for the cut's own reads, with no release-branch tip.
cuttable() {
  [ "$1" = SHIP ] || [[ "$1" == "REFUSE no QA GO "* ]]
}

# gate_answer <version> <sha> [<release-branch tip>]: the gate's one line for
# P, or a refusal when it cannot read or decide.
gate_answer() {
  local tmp answer
  tmp=$(mktemp) || err "no temp file"
  if bash "$GATE" facts "$1" "$2" ${3:+"$3"} >"$tmp" 2>/dev/null </dev/null; then
    answer=$(bash "$GATE" decide "$tmp" 2>/dev/null </dev/null) || answer="REFUSE the gate could not decide"
  else
    answer="REFUSE the gate could not read its facts"
  fi
  rm -f "$tmp"
  echo "$answer"
}

# cut_answer <previous X.Y.Z> <sha>: the gate's one line for a new cut at
# <sha> after release v<previous>, asked with a version that cut makes, never
# <previous> itself: the gate reads the range since the newest tag below the
# version it is given, so <previous> would read two releases (seen Dec 23, at v0.160.0).
# A dispatch's version (IN_VERSION) is the cut's. Otherwise the plan picks it
# after this, from P's fragments (fragments.ts decideBump): the next minor when
# one adds something, else the next patch; a major needs a person. So the gate
# is asked at the next minor, and again at the next patch only when the first
# answer is a refusal a Security RELEASE-OK for that version could lift. The
# range, and so the PR set read, is the same for both; only RELEASE-OK and the
# QA GO name a version, and TAG and Release Publish ask with the planned one.
cut_answer() {
  local major minor patch answer
  if [[ "${IN_VERSION:-}" =~ $SEMVER ]]; then
    gate_answer "$IN_VERSION" "$2"
    return
  fi
  IFS=. read -r major minor patch <<<"$1"
  answer=$(gate_answer "$major.$((minor + 1)).0" "$2")
  if [[ "$answer" == "REFUSE "*"Security RELEASE-OK for v$major.$((minor + 1)).0 at P "* ]]; then
    local again
    again=$(gate_answer "$major.$minor.$((patch + 1))" "$2")
    cuttable "$again" && answer=$again
  fi
  echo "$answer"
}

# pinned <P> <gate answer>: `P <P>` when a cut may take it, else why not.
pinned() {
  if cuttable "$2"; then echo "P $1"; else echo "NONE the gate refuses ${1:0:12}: ${2#REFUSE }"; fi
}

pin() {
  [ -f "$GATE" ] || { echo "NONE scripts/release-gate.sh is not on main, so no commit can be proved"; return 0; }
  pinned "$2" "$(gate_answer "$1" "$2")"
}

# pin_cut <previous X.Y.Z> <P>: pin, for a dispatch's p on a new cut after
# v<previous>, asked as cut_answer asks.
pin_cut() {
  [ -f "$GATE" ] || { echo "NONE scripts/release-gate.sh is not on main, so no commit can be proved"; return 0; }
  pinned "$2" "$(cut_answer "$1" "$2")"
}

commits() {
  local dir=$1 previous=$2 p=$3 c
  [[ "$previous" =~ $SEMVER ]] && [[ "$p" =~ ^[0-9a-f]{40}$ ]] || usage
  git -C "$dir" rev-parse -q --verify "v$previous^{commit}" >/dev/null || err "no tag v$previous in $dir"
  for c in $(git -C "$dir" rev-list "v$previous..$p") ; do
    printf '%s %s' "$c" "$(git -C "$dir" log -1 --format=%s "$c")"
    git -C "$dir" diff-tree --no-commit-id --name-only --no-renames --diff-filter=A -r "$c" | while IFS= read -r path; do
      printf '\t%s' "$path"
    done
    printf '\n'
  done
}

# --- The steps after npm (DOR-5574) ---------------------------------------

run_url() { echo "${GITHUB_SERVER_URL:-https://github.com}/$REPO/actions/runs/${GITHUB_RUN_ID:-0}"; }

# needs_hand <title> <why> [<detail file>]: open one issue (none if an open
# issue already has the title), then fail the step. GH_TOKEN, issues: write.
needs_hand() {
  local title=$1 why=$2 detail=${3:-} body open
  echo "::error::daily-release: $why" >&2
  body="daily-release refused this step and wrote nothing for it: $why

Run: $(run_url)

The next daily cut waits until this release is finished (main's VERSION moves only when its back-merge lands). Fix the cause and dispatch \`daily-release.yml\` with \`action=advance\`, or finish the step by hand (\`/system-release\`)."
  if [ -n "$detail" ] && [ -s "$detail" ]; then
    # Tool output, as data: indented in the log (no line can start a workflow
    # command), and fenced in the issue with every backtick in it replaced.
    head -c 3000 "$detail" | sed 's/^/  | /' >&2
    body+="

\`\`\`text
$(head -c 3000 "$detail" | tr '`' "'")
\`\`\`"
  fi
  if open=$("$GH" api "repos/$REPO/issues?state=open&per_page=100" \
    --jq "any(.[]; .pull_request == null and .title == \"$title\")") && [ "$open" = true ]; then
    echo "The issue \"$title\" is already open." >&2
  else
    jq -n --arg title "$title" --arg body "$body" '{title: $title, body: $body}' |
      "$GH" api --method POST "repos/$REPO/issues" --input - --jq .html_url >&2 ||
      echo "::error::daily-release: could not open the issue \"$title\"." >&2
  fi
  exit 1
}

# tag_commit <version>: set T to the commit tag v<version> names, an annotated
# tag peeled once; otherwise set WHY and return 1. GET only.
T=''
tag_commit() {
  local v=$1 raw type sha
  if ! raw=$("$GH" api "repos/$REPO/git/ref/tags/v$v" --jq '"\(.object.type) \(.object.sha)"'); then
    WHY="tag v$v could not be read"
    return 1
  fi
  read -r type sha <<<"$raw"
  if [ "$type" = tag ] && [[ "$sha" =~ $SHA_RE ]]; then
    # An annotated tag: peel it once.
    raw=$("$GH" api "repos/$REPO/git/tags/$sha" --jq '"\(.object.type) \(.object.sha)"') || raw=''
    read -r type sha <<<"$raw"
  fi
  if [ "$type" != commit ] || ! [[ "$sha" =~ $SHA_RE ]]; then
    WHY="tag v$v does not name a commit"
    return 1
  fi
  T=$sha
}

# release_commit <version>: set R to the commit tag v<version> names, which
# must be the tip of release/v<version>; otherwise set WHY and return 1.
R='' WHY=''
release_commit() {
  local v=$1 tip
  if ! tip=$("$GH" api "repos/$REPO/git/ref/heads/release/v$v" --jq .object.sha) || ! [[ "$tip" =~ $SHA_RE ]]; then
    WHY="release/v$v could not be read"
    return 1
  fi
  tag_commit "$v" || return 1
  if [ "$T" != "$tip" ]; then
    WHY="tag v$v is at ${T:0:12}, not at the tip of release/v$v (${tip:0:12})"
    return 1
  fi
  R=$T
}

# release_point <B>: step R, the tag's commit (release_commit), down to the
# release commit over the cherry-picks of main above it; set ABOVE to their
# sources and RPARENTS to the release commit's parents. Release/* PRs merge
# rebase-only, so a pick that lands after the cut sits above the release
# commit, and the tag goes on the pick (v0.159.0: the tag at a pick of
# fe9b95f1 on the release commit 5ea44ffc). Each commit stepped over has one
# parent and exactly one `(cherry picked from commit <sha>)` line, whose source
# is on main at B (compare <source>...B reads ahead or identical; B may be the
# name main); at most 20. The first commit with no such line is the release
# commit, which the caller checks as before. A commit with a pick line that is
# not such a pick sets WHY and returns 1; a read that fails sets WHY and
# returns 2. GET only. Used by backmerge, the rehearsal and previous_facts.
ABOVE=() RPARENTS=''
# A commit's parents, then the sources of its pick lines, each on one line.
PICK_JQ='([.parents[].sha] | join(" ")), ([.message | split("\n")[] | (capture("^\\s*\\(cherry picked from commit (?<s>[0-9a-f]{40})\\)\\s*$") | .s)?] | join(" "))'
release_point() {
  local b=$1 raw parents sources on at
  ABOVE=() RPARENTS=''
  at=" at ${b:0:12}"
  [ "$b" != main ] || at=''
  while :; do
    if ! raw=$("$GH" api "repos/$REPO/git/commits/$R" --jq "$PICK_JQ"); then
      WHY="the commit ${R:0:12} could not be read"
      return 2
    fi
    # No pick line leaves the second line empty, and $(...) drops it: read it as empty.
    { IFS= read -r parents && { IFS= read -r sources || sources=''; }; } <<<"$raw"
    if [ -z "$sources" ]; then
      RPARENTS=$parents
      return 0
    fi
    if ! [[ "$parents" =~ $SHA_RE && "$sources" =~ $SHA_RE ]]; then
      WHY="${R:0:12} above the release commit is not a cherry-pick of one main commit with one parent"
      return 1
    fi
    if [ "${#ABOVE[@]}" -ge 20 ]; then
      WHY="more than 20 cherry-picks above the release commit, from ${R:0:12} down"
      return 1
    fi
    if ! on=$("$GH" api "repos/$REPO/compare/$sources...$b?per_page=1" --jq .status); then
      WHY="whether ${sources:0:12}, picked as ${R:0:12}, is on main could not be read"
      return 2
    fi
    case $on in
      ahead | identical) ;;
      *)
        WHY="${R:0:12} above the release commit is a cherry-pick of ${sources:0:12}, which is not on main$at"
        return 1
        ;;
    esac
    ABOVE+=("$sources")
    R=$parents
  done
}

# release_notes <version> <R> <out>: the notes for the GitHub release: the
# `## [X.Y.Z]` section of CHANGELOG.md at R, read as data, an update line and
# the compare link from the section below it. Sets WHY and returns 1 when there
# is no such section, or main's release_mentions.py does not pass the notes.
release_notes() {
  local v=$1 r=$2 out=$3 log prev
  log=$(mktemp) || err "no temp file"
  if ! "$GH" api -H 'Accept: application/vnd.github.raw+json' "repos/$REPO/contents/CHANGELOG.md?ref=$r" >"$log.md"; then
    WHY="CHANGELOG.md at ${r:0:12} could not be read"
    return 1
  fi
  awk -v h="## [$v]" 'index($0, h) == 1 {on = 1; next} on && /^## / {exit} on' "$log.md" |
    awk '{line[NR] = $0} /[^[:space:]]/ {if (!s) s = NR; e = NR} END {for (i = s; s && i <= e; i++) print line[i]}' >"$log"
  if ! [ -s "$log" ]; then
    WHY="CHANGELOG.md at ${r:0:12} has no \`## [$v]\` section"
    return 1
  fi
  prev=$(awk -v h="## [$v]" 'index($0, h) == 1 {on = 1; next} on && /^## \[/ {sub(/^## \[/, ""); sub(/\].*/, ""); print; exit}' "$log.md")
  {
    cat "$log"
    # shellcheck disable=SC2016 # literal backticks: markdown code
    printf '\n---\n\nUpdate with `npm update -g dorkos`.\n'
    if [[ "$prev" =~ $SEMVER ]]; then
      printf '\n**Full changes:** https://github.com/%s/compare/v%s...v%s\n' "$REPO" "$prev" "$v"
    fi
  } >"$out"
  rm -f "$log" "$log.md"
  if ! "$PYTHON" -I "$TOOLS/.claude/scripts/release_mentions.py" "$out" 2>"$out.err"; then
    WHY="the notes for v$v hold a bare @mention (release_mentions.py), or could not be checked"
    return 1
  fi
}

surfaces() {
  local v=$1 title="Release surfaces v$1 need a hand" desktop docker raw lines n id draft work
  [ -n "${APP_TOKEN:-}" ] || err "APP_TOKEN is not set"
  release_commit "$v" || needs_hand "$title" "$WHY"
  desktop=$(surface_run desktop-release.yml "$DESKTOP_RUN" "$v") || err "could not read the desktop release runs"
  docker=$(surface_run publish-docker.yml "$DOCKER_RUN" "$v") || err "could not read the Docker runs"
  if [ "$desktop" != none ] && [ "$docker" != none ]; then
    echo "Both surfaces have a run for v$v already." >&2
    return 0
  fi
  if [ "$desktop" = none ]; then
    # The draft desktop-release.yml publishes: this repository's release for
    # the tag, read with the app token (only a writer sees a draft).
    lines=$(GH_TOKEN=$APP_TOKEN "$GH" api "repos/$REPO/releases?per_page=100" \
      --jq ".[] | select(.tag_name == \"v$v\") | \"\\(.id) \\(.draft)\"") || err "could not read the releases"
    n=$(grep -c . <<<"$lines")
    read -r id draft <<<"$lines"
    if [ "$n" -gt 1 ]; then needs_hand "$title" "there are $n releases for tag v$v"; fi
    if [ "$n" -eq 1 ] && [ "$draft" != true ]; then
      needs_hand "$title" "release v$v is published, but desktop-release.yml has no run for the tag, so this flow did not publish it"
    fi
    [ "$n" -eq 0 ] || [[ "$id" =~ ^[0-9]+$ ]] || err "the release for v$v has no id"
    work=$(mktemp -d) || err "no temp dir"
    release_notes "$v" "$R" "$work/notes.md" || needs_hand "$title" "$WHY" "$work/notes.md.err"
    if [ "$n" -eq 0 ]; then
      jq -n --arg tag "v$v" --rawfile body "$work/notes.md" '{tag_name: $tag, name: $tag, body: $body, draft: true}' >"$work/req.json"
      raw=$(GH_TOKEN=$APP_TOKEN "$GH" api --method POST "repos/$REPO/releases" --input "$work/req.json" \
        --jq '"\(.tag_name) \(.draft)"') || err "could not create the draft release v$v"
    else
      # An existing draft gets exactly the computed notes.
      jq -n --arg tag "v$v" --rawfile body "$work/notes.md" '{name: $tag, body: $body}' >"$work/req.json"
      raw=$(GH_TOKEN=$APP_TOKEN "$GH" api --method PATCH "repos/$REPO/releases/$id" --input "$work/req.json" \
        --jq '"\(.tag_name) \(.draft)"') || err "could not set the notes of the draft release v$v"
    fi
    [ "$raw" = "v$v true" ] || err "GitHub did not leave release v$v a draft for the tag"
    rm -rf "$work"
    echo desktop-release.yml
  fi
  [ "$docker" != none ] || echo publish-docker.yml
}

homebrew() {
  local v=$1 raw
  raw=$("$GH" api "repos/$REPO/releases/tags/v$v" --jq '"\(.draft) \([.assets[]?.name | select(endswith(".dmg"))] | length)"') ||
    err "release v$v could not be read"
  [[ "$raw" =~ ^false\ [1-9][0-9]*$ ]] || err "release v$v is not published with a .dmg yet"
  echo update-homebrew.yml
}

backmerge() {
  local v=$1 dir=$2 b=$3 title="Release back-merge v$1 needs a hand" raw parents ahead mb work out sha url tag above
  [ -n "${APP_TOKEN:-}" ] || err "APP_TOKEN is not set"
  release_commit "$v" || needs_hand "$title" "$WHY"
  tag=$R
  # R steps down from the tag to the release commit. The picks above it are
  # already on main (release_point checks each source is on B), so they need
  # no back-merge: only the release commit is picked onto main.
  release_point "$b" || needs_hand "$title" "$WHY"
  # R is one commit on top of main: its only parent is the merge base with B.
  parents=$RPARENTS
  raw=$("$GH" api "repos/$REPO/compare/$b...$R" --jq '"\(.ahead_by) \(.merge_base_commit.sha)"') ||
    needs_hand "$title" "main could not be compared with ${R:0:12}"
  read -r ahead mb <<<"$raw"
  if ! [[ "$parents" =~ $SHA_RE ]] || [ "$ahead" != 1 ] || [ "$mb" != "$parents" ]; then
    needs_hand "$title" "the release commit ${R:0:12} is not one commit on top of main (ahead by ${ahead:-?}; its one parent must be the merge base)"
  fi
  work=$(mktemp -d) || err "no temp dir"
  # Main's tool; the checkout and R are data. It commits with the app token.
  if ! GH_TOKEN=$APP_TOKEN GITHUB_REPOSITORY=$REPO "$NODE" "$TOOLS/scripts/release/backmerge.ts" \
    --version "$v" --repo "$dir" --base "$b" --release "$R" >"$work/out" 2>"$work/err"; then
    needs_hand "$title" "the back-merge of ${R:0:12} onto main at ${b:0:12} was refused or failed" "$work/err"
  fi
  out=$(tail -n 1 "$work/out")
  [[ "$out" =~ ^(COMMIT|REUSE)\ ([0-9a-f]{40})$ ]] || needs_hand "$title" "backmerge.ts printed no commit" "$work/err"
  sha=${BASH_REMATCH[2]}
  above=''
  if [ "${#ABOVE[@]}" -gt 0 ]; then
    above=$(printf ' Tag v%s is at %s, %s cherry-pick(s) of main above the release commit (%s); they are on main already, so they are not picked again.' \
      "$v" "$tag" "${#ABOVE[@]}" "${ABOVE[*]}")
  fi
  printf 'Back-merges release v%s to main: the release commit %s (VERSION, the package versions, the changelogs and the fragments it removed), picked onto main, plus the agent release notes it shipped stamped %s.%s\n\nOpened by daily-release: %s\n' \
    "$v" "$R" "$v" "$above" "$(run_url)" >"$work/body.md"
  url=$(GH_TOKEN=$APP_TOKEN "$GH" pr create --repo "$REPO" --base main --head "release-backmerge/v$v" \
    --title "chore(release): back-merge v$v" --body-file "$work/body.md" --label skip-changelog) ||
    needs_hand "$title" "release-backmerge/v$v is at ${sha:0:12}, but its pull request could not be opened"
  echo "Opened $url"
  GH_TOKEN=$APP_TOKEN "$GH" pr merge "$url" --repo "$REPO" --auto --match-head-commit "$sha" ||
    needs_hand "$title" "the back-merge PR $url is open, but auto-merge could not be turned on at ${sha:0:12}"
  rm -rf "$work"
}

case "${1:-}" in
  facts) [ $# -eq 1 ] || usage; facts ;;
  decide) [ $# -eq 2 ] || usage; decide "$2" ;;
  pick) [ $# -eq 2 ] && [[ "$2" =~ $SEMVER ]] || usage; pick "$2" ;;
  pin) [ $# -eq 3 ] && [[ "$2" =~ $SEMVER ]] && [[ "$3" =~ ^[0-9a-f]{40}$ ]] || usage; pin "$2" "$3" ;;
  commits) [ $# -eq 4 ] || usage; commits "$2" "$3" "$4" ;;
  summary | step-outputs)
    { [ "$1" = summary ] && [ $# -eq 2 ]; } || { [ "$1" = step-outputs ] && [ $# -eq 1 ]; } || usage
    # shellcheck source=release/daily-release-summary.sh
    . "$(dirname "${BASH_SOURCE[0]}")/release/daily-release-summary.sh"
    if [ "$1" = summary ]; then summary "$2"; else step_outputs; fi
    ;;
  plan | cut | inputs | inputs-cut | inputs-pin)
    # shellcheck source=release/daily-release-cut.sh
    . "$(dirname "${BASH_SOURCE[0]}")/release/daily-release-cut.sh"
    cut_command "$@"
    ;;
  surfaces) [ $# -eq 2 ] && [[ "$2" =~ $SEMVER ]] || usage; surfaces "$2" ;;
  homebrew) [ $# -eq 2 ] && [[ "$2" =~ $SEMVER ]] || usage; homebrew "$2" ;;
  backmerge) [ $# -eq 4 ] && [[ "$2" =~ $SEMVER ]] && [ -d "$3" ] && [[ "$4" =~ $SHA_RE ]] || usage; backmerge "$2" "$3" "$4" ;;
  rebackmerge)
    [ $# -eq 2 ] && [[ "$2" =~ $SEMVER ]] || usage
    # shellcheck source=release/daily-release-rebackmerge.sh
    . "$(dirname "${BASH_SOURCE[0]}")/release/daily-release-rebackmerge.sh"
    rebackmerge "$2"
    ;;
  rehearse)
    [ $# -eq 3 ] && [ -d "$2" ] && [[ "$3" =~ $SHA_RE ]] || usage
    # shellcheck source=release/daily-release-rehearse.sh
    . "$(dirname "${BASH_SOURCE[0]}")/release/daily-release-rehearse.sh"
    rehearse "$2" "$3"
    ;;
  *) usage ;;
esac
