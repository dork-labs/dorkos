# shellcheck shell=bash
# daily-release-rehearse.sh — the daily release's rehearsal (DOR-5574).
# Sourced by scripts/daily-release.sh for its `rehearse` subcommand, never run
# on its own: it uses that file's read-only helpers and settings (GH, NPM,
# NODE, REPO, TOOLS, release_commit, release_point, tag_commit, release_notes, surface_run,
# homebrew_since).
#
#   scripts/daily-release.sh rehearse <checkout of main at B> <B>
#
# daily-release.yml's `rehearse` job runs it on `-f rehearse=true`. It replays
# the steps after npm for X.Y.Z, the newest version on npm, and prints what
# each would do. It writes nothing: every GitHub call is a GET, it never
# dispatches or opens an issue, and backmerge.ts runs with --dry-run and with
# GH_TOKEN and GITHUB_TOKEN unset for that one command.
#
#   SURFACES   release_commit's tag and branch-tip check; the release notes (the
#              `## [X.Y.Z]` section of CHANGELOG.md at the tag, checked by
#              main's release_mentions.py); the draft-release request; the two
#              dispatches it would make; and main's scripts/ci/tag-is-on-main.sh
#              for the tag, run for real in a clone of its own.
#   HOMEBREW   whether the release is published with a .dmg, and whether
#              update-homebrew.yml has run since it was published.
#   BACKMERGE  the live step's checks, then backmerge.ts --dry-run on the
#              checkout of B: the real pick, stamp and content checks, ending
#              in `PLAN <tree>`.
#
# No check is relaxed for the replay: a step that the live run would refuse is
# printed as REFUSED with the same reason. Untrusted text (the notes, the
# changed paths, tool output) goes to the step summary, fenced, and to the log
# only behind a `  | ` prefix with `##[` broken, so no line of it is read as a
# workflow command. TAG_GATE overrides tag-is-on-main.sh and REPO_URL the
# clone's origin (fixtures).
#
# Exit 0: every step is OK. 1: a step refused (each one is printed). 2: usage,
# APP_TOKEN is set, or npm's newest version is unreadable or not plain X.Y.Z.
# Fixtures: scripts/test-daily-release-rehearse.sh.

SUMMARY=${GITHUB_STEP_SUMMARY:-/dev/null}
TAG_GATE=${TAG_GATE:-$TOOLS/scripts/ci/tag-is-on-main.sh}
PROBLEMS=()

# say <text>: one trusted line (versions, SHAs, fixed text) to the log and the summary.
say() {
  echo "$1"
  echo "$1" >>"$SUMMARY"
}

# data <file> <title>: untrusted text. Fenced in the summary with a fence longer
# than any backtick run in it; in the log, each line behind `  | `.
data() {
  local f=$1 title=$2 fence
  [ -s "$f" ] || return 0
  fence=$(awk '{ while (match($0, /`+/)) { if (RLENGTH > m) m = RLENGTH; $0 = substr($0, RSTART + RLENGTH) } }
    END { n = (m >= 3 ? m + 1 : 3); s = ""; for (i = 0; i < n; i++) s = s "`"; print s }' "$f")
  echo "$title:"
  sed -e 's/##\[/#-#[/g' -e 's/^/  | /' "$f"
  printf '\n<details><summary>%s</summary>\n\n%stext\n%s\n%s\n\n</details>\n\n' "$title" "$fence" "$(cat "$f")" "$fence" >>"$SUMMARY"
}

# problem <step> <why>: record a refusal (once), as the live step would give it.
problem() {
  local line="$1: $2" p
  for p in ${PROBLEMS[@]+"${PROBLEMS[@]}"}; do [ "$p" = "$line" ] && return 0; done
  PROBLEMS+=("$line")
  say "REFUSED $line"
}

# verdict <step>: OK, or every refusal recorded for the step.
verdict() {
  local p out=''
  for p in ${PROBLEMS[@]+"${PROBLEMS[@]}"}; do
    [[ "$p" == "$1: "* ]] && out+="${out:+; }${p#"$1: "}"
  done
  echo "${out:+REFUSED: }${out:-OK}"
}

rehearse_surfaces() {
  local v=$1 work=$2 run wf state desktop docker lines n clone
  T=''
  release_commit "$v" || problem SURFACES "$WHY"
  [ -n "$T" ] || tag_commit "$v" || {
    problem SURFACES "$WHY"
    return 0
  }
  say "Tag \`v$v\` names \`$T\`."
  desktop=$(surface_run desktop-release.yml "$DESKTOP_RUN" "$v") || problem SURFACES "could not read the desktop release runs"
  docker=$(surface_run publish-docker.yml "$DOCKER_RUN" "$v") || problem SURFACES "could not read the Docker runs"
  if [ "$desktop" = none ]; then
    # Only published releases are visible to this read-only token; the live
    # step reads drafts with its write token and sets an existing draft's body.
    lines=$("$GH" api "repos/$REPO/releases?per_page=100" --jq ".[] | select(.tag_name == \"v$v\") | \"\\(.id) \\(.draft)\"") ||
      problem SURFACES "could not read the releases"
    n=$(grep -c . <<<"$lines")
    if [ "$n" -gt 1 ]; then problem SURFACES "there are $n releases for tag v$v"; fi
    if [ "$n" -eq 1 ]; then
      problem SURFACES "release v$v is published, but desktop-release.yml has no run for the tag, so this flow did not publish it"
    fi
  fi
  if release_notes "$v" "$T" "$work/notes.md"; then
    data "$work/notes.md" "Release notes for v$v (the body of the draft)"
  else
    problem SURFACES "$WHY"
    data "$work/notes.md.err" "release_mentions.py"
  fi
  for run in "desktop-release.yml $desktop" "publish-docker.yml $docker"; do
    read -r wf state <<<"$run"
    case "$state" in
      none) say "Would dispatch: \`gh workflow run $wf --repo $REPO --ref main -f tag=v$v\`." ;;
      '') ;;
      *) say "\`$wf\` has a run for v$v ($state): no dispatch." ;;
    esac
  done
  if [ "$desktop" = none ]; then
    say "Would create the draft release: \`$(jq -cn --arg tag "v$v" '{tag_name: $tag, name: $tag, draft: true}')\`, its body the notes above."
  fi
  # main's tag gate for those dispatches, in a clone of its own (anonymous: the
  # repository is public), so the back-merge checkout is never touched.
  clone="$work/tag-check"
  if git init -q "$clone" && git -C "$clone" remote add origin "${REPO_URL:-https://github.com/$REPO.git}" &&
    bash "$TAG_GATE" --dir "$clone" --sha "$T" --ref "refs/tags/v$v" \
      --what 'The desktop release and the Docker images are built' --summary "$work/gate.md" >"$work/gate.out" 2>&1; then
    say "tag-is-on-main.sh lets v$v through."
  else
    problem SURFACES "tag-is-on-main.sh refuses v$v (output below)"
  fi
  cat "$work/gate.md" >>"$work/gate.out" 2>/dev/null
  data "$work/gate.out" "tag-is-on-main.sh"
}

rehearse_homebrew() {
  local v=$1 raw published ran
  if ! raw=$("$GH" api "repos/$REPO/releases/tags/v$v" --jq '"\(.draft) \(.published_at) \([.assets[]?.name | select(endswith(".dmg"))] | length)"'); then
    problem HOMEBREW "release v$v could not be read"
    return 0
  fi
  if ! [[ "$raw" =~ ^false\ ([0-9TZ:-]+)\ [1-9][0-9]*$ ]]; then
    problem HOMEBREW "release v$v is not published with a .dmg yet"
    return 0
  fi
  published=${BASH_REMATCH[1]}
  if ! ran=$(homebrew_since "$published"); then
    problem HOMEBREW "could not read the update-homebrew.yml runs"
  elif [ "$ran" = ran ]; then
    say "Release v$v is published with its .dmg, and update-homebrew.yml has run since: no dispatch."
  else
    say "Release v$v is published with its .dmg. Would dispatch: \`gh workflow run update-homebrew.yml --repo $REPO --ref main -f tag=v$v\`."
  fi
}

rehearse_backmerge() {
  local v=$1 dir=$2 b=$3 work=$4 parents raw ahead mb out
  release_commit "$v" || {
    problem BACKMERGE "$WHY"
    return 0
  }
  # As the live step: R steps down from the tag over the picks of main above
  # the release commit (release_point).
  release_point "$b" || {
    problem BACKMERGE "$WHY"
    return 0
  }
  parents=$RPARENTS
  if ! raw=$("$GH" api "repos/$REPO/compare/$b...$R" --jq '"\(.ahead_by) \(.merge_base_commit.sha)"'); then
    problem BACKMERGE "main could not be compared with ${R:0:12}"
    return 0
  fi
  read -r ahead mb <<<"$raw"
  if ! [[ "$parents" =~ $SHA_RE ]] || [ "$ahead" != 1 ] || [ "$mb" != "$parents" ]; then
    problem BACKMERGE "the release commit ${R:0:12} is not one commit on top of main (ahead by ${ahead:-?}; its one parent must be the merge base)"
    return 0
  fi
  # Main's tool, print only. No token in its env: without --dry-run it would
  # stop at its own GH_TOKEN check before any call.
  if env -u GH_TOKEN -u GITHUB_TOKEN GITHUB_REPOSITORY="$REPO" "$NODE" "$TOOLS/scripts/release/backmerge.ts" --dry-run \
    --version "$v" --repo "$dir" --base "$b" --release "$R" >"$work/bm.out" 2>"$work/bm.err"; then
    out=$(tail -n 1 "$work/bm.out")
    if [[ "$out" =~ ^PLAN\ ([0-9a-f]{40})$ ]]; then
      say "backmerge.ts --dry-run picks \`${R:0:12}\` onto main at \`${b:0:12}\`: tree \`${BASH_REMATCH[1]}\`."
    else
      problem BACKMERGE "backmerge.ts --dry-run printed no plan"
    fi
  else
    problem BACKMERGE "the back-merge of ${R:0:12} onto main at ${b:0:12} was refused or failed"
  fi
  data "$work/bm.err" "backmerge.ts (stamped files and changed paths, or its refusal)"
}

rehearse() {
  local dir=$1 b=$2 v work step
  [ -z "${APP_TOKEN:-}" ] || err "APP_TOKEN is set; a rehearsal runs with the read-only workflow token only"
  work=$(mktemp -d) || err "no temp dir"
  # One npm read, from an empty folder (no checkout's .npmrc), checked before any use.
  v=$(cd "$work" && "$NPM" view "$PACKAGE" version 2>/dev/null) || err "npm's newest $PACKAGE version could not be read"
  [[ "$v" =~ $SEMVER ]] || err "npm's newest $PACKAGE version is not plain X.Y.Z"
  say "## Daily release rehearsal (nothing was written)"
  say ""
  say "CUT, in the plan job's summary above, is a dry run of the NEXT version, from main as it is now. SURFACES, HOMEBREW and BACKMERGE below replay v$v, the newest version on npm. They are not one release."
  say ""
  say "### SURFACES v$v"
  rehearse_surfaces "$v" "$work"
  say ""
  say "### HOMEBREW v$v"
  rehearse_homebrew "$v"
  say ""
  say "### BACKMERGE v$v"
  rehearse_backmerge "$v" "$dir" "$b" "$work"
  say ""
  say "### Result"
  say ""
  say "| Step | Result |"
  say "|---|---|"
  say "| CUT | a dry run of the next version: see the plan job |"
  for step in SURFACES HOMEBREW BACKMERGE; do say "| $step v$v | $(verdict "$step") |"; done
  rm -rf "$work"
  [ ${#PROBLEMS[@]} -eq 0 ]
}
