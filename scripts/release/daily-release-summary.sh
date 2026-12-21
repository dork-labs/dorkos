# shellcheck shell=bash
# daily-release-summary.sh — the daily release's step summary (DOR-5123).
# Sourced by scripts/daily-release.sh for `summary` and `step-outputs`, never
# run on its own: it uses that file's `err`, NODE and TOOLS.
#
#   scripts/daily-release.sh summary <state.json>
#   scripts/daily-release.sh step-outputs
#
# Renders the step summary from the state the plan job assembled:
# {live, decision, pick, plan, planExit, planError}. planExit is
# release-commit.ts's exit (3: no fragments), or 4 when the fallback Chromium at
# P is over the age limit, 5 when its age could not be measured and 6 when the
# check failed with no verdict (scripts/release/daily-release-cut.sh
# `chromium`, DOR-3876), 7 when a deprecation marker is due at the version and
# 8 when the markers could not be checked (`deprecations`, DOR-5744).
# Fixtures: scripts/test-daily-release-cut.sh.

summary() {
  local f=$1
  jq -e 'type == "object"' "$f" >/dev/null 2>&1 || err "unreadable state: $f"
  jq -r '
    def code: "`" + . + "`";
    . as $s
    | ($s.decision // "REFUSE no decision") as $d
    | ($d | split(" ")) as $w
    | ($s.plan) as $plan
    | (($s.pick // "") | if startswith("P ") then .[2:] else null end) as $p
    | (if $s.live then "LIVE" else "DRY RUN: nothing was written" end) as $mode
    | ($w[0] == "ROLLBACK") as $rb
    | ($w[0] == "RESUME") as $resume
    | ($w[0] == "CUT" or $resume or $rb) as $cutting
    | (if $rb then "no rollback" else "no release today" end) as $none
    | [ "## Daily release (\($mode))", "" ]
      + (if $cutting and $p != null and $s.planExit == 0 and $plan != null then
          ("v" + $plan.version) as $v
          | [ (if $rb then "Decision: **roll back v\($w[1])**: cut \($v) at P, the commit v\($w[2]) was cut at, with the notes of v\($w[2]) under \("Rolled back \($w[1])." | code)."
               elif $resume then "Decision: **resume \($v)**: \("release/" + $v | code) is at P with no release PR (a cut that stopped before its PR); write the release commit again and open the PR."
               else "Decision: **cut \($v)**." end), "",
              "| | |", "|---|---|",
              "| Release point P | \($p | code) |",
              "| Version | \($plan.previous) → \($plan.version) (\($plan.bump): \($plan.bumpReason)) |",
              "| Breaking | \(if $plan.breaking then "yes, shipped as a flagged 0.x minor" else "no" end) |",
              "| Fragments | \($plan.fragments | length) |",
              "| Files in the release commit | \($plan.files | length) |",
              "| feat/fix commits with no fragment | \($plan.unfragmentedCommits | length) |",
              "",
              (if $s.live then "### What it does now" else "### What it would do" end) ]
            + ((if $rb then
                 ["Open an issue labelled `release-hold` (unless one is open): no daily cut runs while it is open. Close it once the fix for v\($w[1]) is on main."]
               else [] end)
               + [ "Commit \($plan.subject | code) on \("release-commit/" + $v | code) through the Git Data API (signed by GitHub), in place of any \("release-commit/" + $v | code) an earlier attempt left with no open PR." ]
               + (if $resume then [] elif $rb then [ "Only then create branch \("release/" + $v | code) at P, unless a rollback that stopped before its PR left it there." ]
                  else [ "Only then create branch \("release/" + $v | code) at P." ] end)
               + [ "Open the release PR \("release-commit/" + $v | code) → \("release/" + $v | code), titled \($plan.subject | code), labelled `skip-changelog`, auto-merge by rebase.",
                   "Once it merges: tag \($v | code) at the tip and dispatch `browser-native-release-artifact.yml --ref \($v)`.",
                   "Once that run is green: dispatch `release-publish.yml` on main with `version=\($plan.version)`, `expected_sha=<the merged tip>`, `mode=routine`, `base=\($p)`.",
                   "Once npm has it: the GitHub release from the changelog section, the other surfaces, and the back-merge PR \("release-backmerge/" + $v | code) to main." ]
               | to_entries | map("\(.key + 1). \(.value)"))
            + (if ($plan.unfragmentedCommits | length) > 0 then
                ["", "Commits with no fragment (listed in the release PR body):"]
                + [$plan.unfragmentedCommits[] | "- \(.sha[0:12] | code) \(.subject)"]
              else [] end)
        elif $cutting and $p == null then
          [ "Decision: **\($none)**. \(($s.pick // "NONE no pick") | sub("^NONE "; ""))." ]
        elif $cutting and $s.planExit == 4 then
          [ "Decision: **\($none)**. The fallback Chromium at P \($p | code) is over its age limit (DOR-3876): \($s.planError // "")" ]
        elif $cutting and $s.planExit == 5 then
          [ "Decision: **\($none)**. The age of the fallback Chromium at P \($p | code) could not be measured, and a check that cannot measure never passes (DOR-3876): \($s.planError // "")" ]
        elif $cutting and $s.planExit == 6 then
          [ "Decision: **\($none)**. The Chromium age check failed for P \($p | code), with no over-the-limit verdict, and a check that fails never passes (DOR-3876): \($s.planError // "")" ]
        elif $cutting and $s.planExit == 7 then
          [ "Decision: **\($none)**. Deprecated code at P \($p | code) falls due at this version, and its back-merge would fail lint after npm (DOR-5744): \($s.planError // "")" ]
        elif $cutting and $s.planExit == 8 then
          [ "Decision: **\($none)**. The deprecation markers at P \($p | code) could not be checked, and a check that cannot read never passes (DOR-5744): \($s.planError // "")" ]
        elif $cutting and $s.planExit == 3 then
          [ "Decision: **\($none)**. P \($p | code) has no new changelog fragments." ]
        elif $cutting then
          [ "Decision: **\($none)**. The release commit for P \($p | code) was refused: \($s.planError // "unknown error")" ]
        elif $w[0] == "QA" and ($w | length) == 4 then
          [ "Decision: **QA for v\($w[1])**: dispatch `release-qa.yml` on main with `version=\($w[1])`, `p=\($w[2])` and `tip=\($w[3])`. A green run is the GO of QA for this exact version, P and release-branch tip; the release-ok issue asking QA stays open for a person." ]
        elif $w[0] == "TAG" then
          [ "Decision: **tag v\($w[1])** at the merged release PR tip and dispatch `browser-native-release-artifact.yml --ref v\($w[1])`." ]
        elif $w[0] == "PUBLISH" then
          [ "Decision: **publish v\($w[1])**: dispatch `release-publish.yml` on main with `version=\($w[1])`, `expected_sha=<release/v\($w[1]) tip>`, `mode=routine`, `base=<P>`." ]
        elif $w[0] == "SURFACES" then
          [ "Decision: **surfaces for v\($w[1])**: the draft GitHub release v\($w[1]) with the \("## [" + $w[1] + "]" | code) section of CHANGELOG.md at the tag (checked by `release_mentions.py`), then dispatch `desktop-release.yml` (it publishes the draft, and marks it Latest when newest) and `publish-docker.yml` on main with `tag=v\($w[1])`, each only while it has no run for the tag. Homebrew follows once the release is published with its .dmg." ]
        elif $w[0] == "HOMEBREW" then
          [ "Decision: **Homebrew for v\($w[1])**: the release is published with its .dmg; dispatch `update-homebrew.yml` on main with `tag=v\($w[1])`." ]
        elif $w[0] == "REBACKMERGE" then
          [ "Decision: **re-back-merge v\($w[1])**: the back-merge PR the app opened conflicts with main. Close it with a fixed comment and delete \("release-backmerge/v" + $w[1] | code), so the next run back-merges onto the new tip of main. When two of its back-merge PRs were already closed, open the back-merge issue instead and close nothing." ]
        elif $w[0] == "BACKMERGE" then
          [ "Decision: **back-merge v\($w[1])**: pick the tagged release commit onto the tip of main, stamp the agent release notes, commit through the Git Data API onto \("release-backmerge/v" + $w[1] | code), and open its PR to main (`skip-changelog`, auto-merge at that commit, through the merge queue). A conflict or a failed check writes nothing and opens one issue." ]
        else
          [ "Decision: **\($w[0] | ascii_downcase)**. \($w[1:] | join(" "))" ]
        end)
      + (if $s.live then [] else ["", "Writes are off until the repository variable `DAILY_RELEASE_LIVE` is `on` (design build order row 11)."] end)
    | .[]' "$f" || err "could not render the summary"
}

# step_outputs: the plan job's last step ("Write the step summary"). Goes live
# only when DAILY_RELEASE_LIVE (LIVE_VAR) is on and this is no rehearsal,
# renders the summary into GITHUB_STEP_SUMMARY (and the log), and prints the
# job's outputs: step, version, p, qa_tip, previous, rollback, live, and day (today,
# UTC: the day a dispatched cut's slot marker names). From the env: DECISION,
# PICK, P, PLAN_EXIT, VERSION, PREVIOUS, ROLLBACK, LIVE_VAR, REHEARSE and
# RUNNER_TEMP, which holds the plan step's plan.json and plan.err.
step_outputs() {
  local live=false probe plan=null perr='' step version
  if [ "${LIVE_VAR:-}" = on ]; then
    # Refuse to go live before the release commit can be written.
    probe=$("$NODE" "$TOOLS/scripts/release/release-commit.ts" --commit 2>&1 || true)
    if grep -q 'not wired' <<<"$probe"; then
      echo "::error::DAILY_RELEASE_LIVE is on, but release-commit.ts --commit is not wired yet. Nothing was written." >&2
      exit 1
    fi
    live=true
  fi
  # A rehearsal never goes live, whatever DAILY_RELEASE_LIVE says.
  [ "${REHEARSE:-}" != true ] || live=false
  [ "${PLAN_EXIT:-}" = 0 ] && plan=$(cat "$RUNNER_TEMP/plan.json")
  [ -f "$RUNNER_TEMP/plan.err" ] && perr=$(head -c 500 "$RUNNER_TEMP/plan.err")
  jq -n --argjson live "$live" --arg decision "${DECISION:-}" --arg pick "${PICK:-}" \
    --argjson plan "$plan" --arg exit "${PLAN_EXIT:-}" --arg err "$perr" \
    '{live: $live, decision: $decision, pick: $pick, plan: $plan,
      planExit: (if $exit == "" then null else ($exit | tonumber) end), planError: $err}' \
    >"$RUNNER_TEMP/state.json" || err "could not assemble the state"
  summary "$RUNNER_TEMP/state.json" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}" >&2
  step=$(tr '[:upper:]' '[:lower:]' <<<"${DECISION%% *}" | sed 's/^resume$/cut/')
  version=${DECISION#* }
  if [ "$step" = cut ] || [ "$step" = rollback ]; then
    [ "${PLAN_EXIT:-}" = 0 ] && [ -n "${P:-}" ] || step=none
    version=${VERSION:-}
  fi
  [ "$step" = rollback ] && [ -n "${ROLLBACK:-}" ] || ROLLBACK=''
  # `QA <X.Y.Z> <P> <tip>`: the version, P and the release-branch tip
  # release-qa.yml tests (DOR-5740). The tip is its own output, qa_tip, so the
  # tag's checked tip (the decide step's `tip`) stays as it is.
  local qaTip=''
  if [ "$step" = qa ]; then
    local qv qp qt rest
    read -r _ qv qp qt rest <<<"$DECISION"
    if [[ "$qv" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] && [[ "$qp" =~ ^[0-9a-f]{40}$ ]] &&
      [[ "$qt" =~ ^[0-9a-f]{40}$ ]] && [ -z "$rest" ]; then
      version=$qv P=$qp qaTip=$qt
    else step=none; fi
  fi
  case "$step" in cut | rollback | qa | tag | publish | surfaces | homebrew | backmerge | rebackmerge) ;; *) step=none version='' ;; esac
  echo "step=$step"
  echo "version=$version"
  echo "p=${P:-}"
  echo "qa_tip=$qaTip"
  echo "previous=${PREVIOUS:-}"
  echo "rollback=$ROLLBACK"
  echo "live=$live"
  echo "day=$(date -u +%F)"
}
