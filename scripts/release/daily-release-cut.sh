# shellcheck shell=bash
# daily-release-cut.sh — the daily release's cut: the plan job's dry run and
# the cut job's writes (DOR-5123 go-live, G1 and G2). Sourced by
# scripts/daily-release.sh for `plan` and `cut`, never run on its own: it uses
# that file's settings and helpers (GH, NODE, REPO, TOOLS, SEMVER, SHA_RE,
# commits, err).
#
#   DECISION=<the plan's decision> PREVIOUS=<X.Y.Z> \
#     scripts/daily-release.sh plan <checkout of P> <P> <out dir>
#   GH_TOKEN=<merge-tail app token> \
#     scripts/daily-release.sh cut <X.Y.Z> <P> <previous> <checkout of P> [<rolled-back X.Y.Z>]
#
# `plan` (job `plan`, read-only) plans the release commit for P with main's
# release-commit.ts, P's files read as data, into <out dir>/plan.json and
#   plan.err, and prints the step outputs: rollback=, previous=, exit=, and
#   version= when exit is 0. For ROLLBACK, previous is P's VERSION. For
#   RESUME <X.Y.Z>, the plan must come to X.Y.Z, or exit is 1. Once the plan
#   passes, main's scripts/release-checks/deprecations-due.ts reads P's
#   `@deprecated ... remove in` markers as the lint rule does (DOR-5744): one
#   due at the planned version is exit 7, a check that could not read them is
#   exit 8, and one due within three minor versions is a ::warning:: only.
#   Then main's scripts/release-checks/chromium-age.ts (Security's DOR-3876
#   condition, `/system-release` Check 8) measures the fallback Chromium pinned
#   in P's playwright-backend.ts: its exit 1 with its `STOP.` verdict (over the
#   limit) is exit 4, an exit 1 without it (a crash or a throw: the check
#   failed) is exit 6, and its exit 2 or anything else (could not measure) is
#   exit 5. Each refuses the cut; a check that gave no verdict never passes.
# `cut` (job `cut`) writes, in this order, so a run that stops part way leaves
#   nothing the next run cannot redo:
#   1. Reads release/vX.Y.Z. It may exist only at P (a cut that stopped before
#      its PR, which `decide` calls RESUME); anywhere else, it stops.
#   2. Deletes a release-commit/vX.Y.Z an earlier attempt left, unless a pull
#      request from it is open. No ruleset covers release-commit/*.
#   3. Commits the release commit onto release-commit/vX.Y.Z (release-commit.ts
#      --commit, Git Data API, its one parent P).
#   4. Only then creates release/vX.Y.Z at P, unless step 1 found it there.
#      The release branches ruleset forbids deleting release/*, so the branch
#      is made only once the commit it waits for exists.
#   5. Opens the release PR release-commit/vX.Y.Z -> release/vX.Y.Z and arms
#      auto-merge (rebase) at exactly that commit.
#   A dispatch's version (IN_VERSION) goes to release-commit.ts as --version,
#   in `plan` on a CUT and in `cut` only when it is <X.Y.Z>; IN_VERSION or IN_P
#   on a resumed cut stops it. Before step 2, a new cut writes CUT_RECORD,
#   when set: who started the run and with which inputs (cut_record in
#   scripts/release/daily-release-inputs.sh).
#   A stop after 3 leaves only release-commit/vX.Y.Z: the next cut deletes it
#   in step 2. A stop after 4 leaves release/vX.Y.Z at P with no PR: the next
#   run (cut or advance) decides RESUME and redoes steps 2, 3 and 5; for a
#   rollback's branch at P_prev it decides ROLLBACK again (DOR-5605), which
#   redoes them with --rollback.
# Exit 0: done. 2: usage, an unreadable state, or a step that failed.
# Fixtures: scripts/test-daily-release-cut.sh.

CHROMIUM_PIN=apps/server/src/services/session/local-browser/playwright-backend.ts
# shellcheck source=daily-release-inputs.sh
. "$(dirname "${BASH_SOURCE[0]}")/daily-release-inputs.sh"

# chromium <checkout of P>: main's chromium-age.ts on P's pin. Prints its
# verdict; returns 0 within the limit, 4 over it (exit 1 and output that
# starts with its `STOP.` verdict), 6 for any other exit 1 (the check failed),
# 5 when it could not measure.
chromium() {
  local out rc
  out=$("$NODE" "$TOOLS/scripts/release-checks/chromium-age.ts" --pin-file "$1/$CHROMIUM_PIN" 2>&1)
  rc=$?
  case "$rc" in
    0) echo "$out" ;;
    1)
      if [[ "$out" == "STOP."* ]]; then
        echo "chromium-age.ts exit 1: the fallback Chromium pinned at P is over the age limit, so no cut. $out"
        return 4
      fi
      echo "chromium-age.ts exit 1 with no STOP. verdict: the Chromium age check failed, so no cut. $out"
      return 6
      ;;
    *)
      echo "chromium-age.ts exit $rc: the fallback Chromium's age at P could not be measured, so no cut. $out"
      return 5
      ;;
  esac
}

# deprecations <checkout of P> <X.Y.Z>: main's deprecations-due.ts on P's files
# (DOR-5744). A marker due at X.Y.Z would turn the back-merge's lint red once
# VERSION moves, after npm: returns 7 and names the count and the first five.
# 8 when the markers could not be read: a check that cannot read never passes.
# Markers due within the next three minor versions print one ::warning:: to
# stderr and return 0. The verdict goes to stdout.
deprecations() {
  local out rc due soon n
  out=$("$NODE" "$TOOLS/scripts/release-checks/deprecations-due.ts" --dir "$1" --version "$2" --ahead 3 2>&1)
  rc=$?
  due=$(grep '^due ' <<<"$out" | cut -d' ' -f2-)
  soon=$(grep '^soon ' <<<"$out" | cut -d' ' -f2-)
  if [ -n "$soon" ]; then
    n=$(wc -l <<<"$soon" | tr -d ' ')
    echo "::warning::daily-release: $n deprecation marker(s) fall due within three releases of v$2; remove them on main first: $(paste -sd';' - <<<"$soon" | sed 's/;/; /g')" >&2
  fi
  case "$rc" in
    0) echo "No deprecation marker is due at v$2." ;;
    1)
      if [ -z "$due" ]; then
        echo "deprecations-due.ts exit 1 with no marker listed: the deprecation check failed, so no cut. ${out//[$'\r\n']/ }"
        return 8
      fi
      n=$(wc -l <<<"$due" | tr -d ' ')
      echo "$n deprecation marker(s) fall due at v$2, so its back-merge would fail lint; remove them on main, then cut. First: $(head -n 5 <<<"$due" | paste -sd';' - | sed 's/;/; /g')"
      return 7
      ;;
    *)
      echo "deprecations-due.ts exit $rc: the deprecation markers at P could not be checked, so no cut. ${out//[$'\r\n']/ }"
      return 8
      ;;
  esac
}

plan_release() {
  local dir=$1 p=$2 out=$3 previous=${PREVIOUS:-} want='' rc got rollback=() chosen=()
  # A dispatch's version (checked by `inputs` and `inputs-cut`): a CUT only.
  if [ -n "${IN_VERSION:-}" ]; then
    [ "${DECISION:-}" = CUT ] && [[ "$IN_VERSION" =~ $SEMVER ]] || err "version goes with a new cut only"
    chosen=(--version "$IN_VERSION")
  fi
  if [[ "${DECISION:-}" =~ ^ROLLBACK\ ([0-9]+\.[0-9]+\.[0-9]+)\  ]]; then
    # P_prev's VERSION is the release before the one rolled back to: the
    # release commit moves the version files on from there.
    rollback=(--rollback "${BASH_REMATCH[1]}")
    previous=$(tr -d '[:space:]' <"$dir/VERSION")
    echo "rollback=${BASH_REMATCH[1]}"
  elif [[ "${DECISION:-}" =~ ^RESUME\ ([0-9]+\.[0-9]+\.[0-9]+)\  ]]; then
    want=${BASH_REMATCH[1]}
  fi
  echo "previous=$previous"
  if ! [[ "$previous" =~ $SEMVER ]]; then
    echo "The release point's VERSION is not X.Y.Z." >"$out/plan.err"
    rc=2
  elif (commits "$dir" "$previous" "$p") >"$out/commits.txt" 2>"$out/plan.err"; then
    "$NODE" "$TOOLS/scripts/release/release-commit.ts" --repo "$dir" --previous "$previous" \
      --date "$(date -u +%F)" --commits "$out/commits.txt" --json ${rollback[@]+"${rollback[@]}"} ${chosen[@]+"${chosen[@]}"} \
      >"$out/plan.json" 2>"$out/plan.err"
    rc=$?
  else
    rc=2
  fi
  if [ "$rc" -eq 0 ] && [ -n "$want" ]; then
    got=$(jq -r .version "$out/plan.json" 2>/dev/null)
    if [ "$got" != "$want" ]; then
      echo "release/v$want is at P, but P plans v$got, so nothing is written for it; it needs a hand." >"$out/plan.err"
      rc=1
    fi
  fi
  if [ "$rc" -eq 0 ]; then
    deprecations "$dir" "$(jq -r .version "$out/plan.json")" >"$out/plan.err"
    rc=$?
  fi
  if [ "$rc" -eq 0 ]; then
    chromium "$dir" >"$out/plan.err"
    rc=$?
  fi
  cat "$out/plan.err" >&2
  echo "exit=$rc"
  [ "$rc" -ne 0 ] || echo "version=$(jq -r .version "$out/plan.json")"
}

# ref_sha <ref under refs/, e.g. heads/release/v1.2.3>: its SHA, or nothing
# when it does not exist; fails when it cannot be read.
ref_sha() {
  local raw
  raw=$("$GH" api "repos/$REPO/git/matching-refs/$1" --jq "[.[] | select(.ref == \"refs/$1\") | .object.sha] | first // \"\"") ||
    return 1
  [ -z "$raw" ] || [[ "$raw" =~ $SHA_RE ]] || return 1
  echo "$raw"
}

cut_release() {
  local v=$1 p=$2 previous=$3 dir=$4 bad=${5:-} branch stale open work commit url rollback=() chosen=()
  [ -n "${GH_TOKEN:-}" ] || err "GH_TOKEN is not set"
  [ -z "$bad" ] || rollback=(--rollback "$bad")
  # The plan job checked a dispatch's version; the release commit takes it.
  if [ -n "${IN_VERSION:-}" ]; then
    [ "$IN_VERSION" = "$v" ] && [ -z "$bad" ] || err "the dispatched version is not the planned v$v; nothing was written"
    chosen=(--version "$v")
  fi
  # 1. release/vX.Y.Z exists only when a cut stopped after making it: at P.
  branch=$(ref_sha "heads/release/v$v") || err "release/v$v could not be read"
  if [ -n "$branch" ] && [ "$branch" != "$p" ]; then
    err "release/v$v is at ${branch:0:12}, not at P (${p:0:12}); nothing was written"
  fi
  # A dispatch's version and p go with a new cut only, never a resumed one.
  if [ -n "$branch" ] && { [ -n "${IN_VERSION:-}" ] || [ -n "${IN_P:-}" ]; }; then
    err "release/v$v is being resumed; a dispatch's version and p are not applied to it. Nothing was written"
  fi
  [ -z "${IN_P:-}" ] || [ "$IN_P" = "$p" ] || err "the dispatched p is not the planned P; nothing was written"
  # Who started this cut, and with which inputs, for the release record. A
  # RESUME (the branch is at P) keeps the record of the cut that made it.
  [ -n "$branch" ] || [ -z "${CUT_RECORD:-}" ] || cut_record "$CUT_RECORD" "$v" "$p" || err "could not write the cut record"
  # 2. A release-commit/vX.Y.Z left by an earlier attempt, with no open PR.
  stale=$(ref_sha "heads/release-commit/v$v") || err "release-commit/v$v could not be read"
  if [ -n "$stale" ]; then
    open=$("$GH" api "repos/$REPO/pulls?state=open&head=${REPO%%/*}:release-commit/v$v&per_page=100" --jq length) ||
      err "the pull requests from release-commit/v$v could not be read"
    [ "$open" = 0 ] || err "release-commit/v$v has an open pull request; nothing was written"
    "$GH" api --method DELETE "repos/$REPO/git/refs/heads/release-commit/v$v" >/dev/null ||
      err "could not delete the release-commit/v$v an earlier attempt left"
    echo "Deleted release-commit/v$v (${stale:0:12}), left by an earlier attempt."
  fi
  # 3. The release commit: through the Git Data API onto release-commit/vX.Y.Z,
  # with P (the checkout's detached HEAD) as its only parent; prints the commit.
  work=$(mktemp -d) || err "no temp dir"
  commits "$dir" "$previous" "$p" >"$work/commits.txt"
  commit=$(GITHUB_REPOSITORY="$REPO" "$NODE" "$TOOLS/scripts/release/release-commit.ts" --repo "$dir" \
    --previous "$previous" --date "$(date -u +%F)" --commits "$work/commits.txt" \
    --out "$work/out" --target "release-commit/v$v" --parent "$p" --commit ${rollback[@]+"${rollback[@]}"} \
    ${chosen[@]+"${chosen[@]}"}) ||
    err "release-commit.ts wrote no release commit; release/v$v was not created"
  [[ "$commit" =~ $SHA_RE ]] || err "release-commit.ts printed no commit"
  # 4. Only now the release branch, at P.
  if [ -z "$branch" ]; then
    "$GH" api --method POST "repos/$REPO/git/refs" -f ref="refs/heads/release/v$v" -f sha="$p" >/dev/null ||
      err "could not create release/v$v at P"
  fi
  # 5. The release PR. Only the commit made here merges: a push to the branch
  # after it disarms auto-merge.
  url=$("$GH" pr create --repo "$REPO" --base "release/v$v" --head "release-commit/v$v" \
    --title "chore(release): v$v" --body-file "$work/out/pr-body.md" --label skip-changelog) ||
    err "release/v$v is at P, but its release PR could not be opened; the next run opens it"
  echo "Opened $url"
  "$GH" pr merge "$url" --repo "$REPO" --auto --rebase --match-head-commit "$commit" ||
    err "the release PR $url is open, but auto-merge could not be turned on"
  rm -rf "$work"
}

# cut_command plan|cut <arguments>: checks the arguments, then runs the step.
cut_command() {
  local what=$1
  shift
  case "$what" in
    plan)
      [ $# -eq 3 ] && [ -d "$1" ] && [[ "$2" =~ $SHA_RE ]] && [ -d "$3" ] || usage
      plan_release "$@"
      ;;
    cut)
      { [ $# -eq 4 ] || { [ $# -eq 5 ] && [[ "$5" =~ $SEMVER ]]; }; } && [[ "$1" =~ $SEMVER ]] &&
        [[ "$2" =~ $SHA_RE ]] && [[ "$3" =~ $SEMVER ]] && [ -d "$4" ] || usage
      cut_release "$@"
      ;;
    inputs*) inputs_command "$what" "$@" ;;
  esac
}
