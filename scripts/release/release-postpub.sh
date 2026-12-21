#!/usr/bin/env bash
# release-postpub.sh — the decisions of .github/workflows/release-postpub.yml,
# which runs QA's post-publish check (scripts/release-qa/postpub.sh) on GitHub
# after each release, so nobody has to run it by hand.
#
#   REPO=<owner/name> EVENT=<event name> GITHUB_OUTPUT=<file> scripts/release/release-postpub.sh due
#   GITHUB_OUTPUT=<file> scripts/release/release-postpub.sh check <X.Y.Z> <out dir>
#
# `due` reads the version fresh, never from an event payload: GitHub's
#   releases/latest, whose tag must be exactly vX.Y.Z. It writes `due=true`,
#   `version=X.Y.Z` and `issue=<number or empty>` when that release was
#   published under 24 hours ago, no PASS is recorded for it, npm's `latest`
#   dorkos is the same version (while they differ the release is still on its
#   way, and checking the older one would fail its npm row for nothing), and,
#   on the hourly schedule only, its last FAIL is 6 hours old or more (an
#   event, such as a publish workflow finishing, always checks again).
#   Otherwise `due=false` and a `why=` line. Between 24 and 25 hours with no
#   verdict at all it fails instead: a check that never happened is a red run,
#   not a quiet skip.
#   A verdict is recorded two ways, so it needs no issue: the check job's
#   marker artifact (`release-postpub-vX.Y.Z-pass` or `-fail`), and the record
#   job's marker comment, on a line of its own, from github-actions[bot]:
#     <!-- dorkos-postpub v1 version=X.Y.Z state=pass -->
#     <!-- dorkos-postpub v1 version=X.Y.Z state=fail hash=<hash> -->
#   `issue` is the newest issue labelled release-ok titled
#   `QA GO needed: vX.Y.Z at <P>`, the title scripts/release/qa-go-ask.sh
#   opens, open or closed.
# `check` runs postpub.sh and maps its exit code to `result=`:
#   0 pass, 1 fail, 3 pending (a publish run is still going: a later wake
#   checks again). For a fail it also writes `hash=` (12 hex characters over
#   the failing rows' ids and names, so one set of failing rows is one record)
#   and `rows` (the FAIL lines of summary.txt, capped). Exit 2, any other code,
#   an unreadable summary or one that does not match the exit code is
#   `result=error` and this exits 1: a bug in the wiring, not a verdict.
#
# GH, CURL and POSTPUB name the gh, curl and postpub.sh to run, and NOW the
# current time in epoch seconds (all for the fixtures:
# scripts/test-release-postpub.sh). Exit 0: done. 1: a read failed, the check
# errored, or a release went unchecked. 2: usage.
set -uo pipefail

GH=${GH:-gh}
CURL=${CURL:-curl}
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
POSTPUB=${POSTPUB:-$here/../release-qa/postpub.sh}
SEMVER='^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'
HOUR=3600
WINDOW=$((24 * HOUR))
# After the window, one more hour in which a release with no verdict fails the run.
GRACE=$((25 * HOUR))
# The hourly net re-checks a recorded FAIL at most this often.
FAIL_RECHECK=$((6 * HOUR))
# The only author whose marker comments count (a person quoting one changes nothing).
BOT='github-actions[bot]'

usage() {
  sed -n '6,7p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
  exit 2
}

out() { printf '%s\n' "$@" >>"${GITHUB_OUTPUT:?GITHUB_OUTPUT is not set}"; }

skip() {
  echo "Not due: $1"
  out due=false "why=$1"
  exit 0
}

hash12() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum; else shasum -a 256; fi | cut -c1-12
}

# artifact_time <name>: the newest unexpired artifact of that exact name, in epoch seconds, or empty.
artifact_time() {
  "$GH" api --hostname github.com "repos/$REPO/actions/artifacts?name=$1&per_page=100" \
    --jq '[.artifacts[] | select(.expired == false) | .created_at | fromdateiso8601] | max // empty'
}

due() {
  local raw tag version published now age npm issues issue='' comments='' pass_at fail_at verdict=''
  [ -n "${REPO:-}" ] || usage
  if ! raw=$("$GH" api --hostname github.com "repos/$REPO/releases/latest" --jq '{tag_name, published_at} | tojson'); then
    echo "::error::release-postpub: could not read the latest release" >&2
    return 1
  fi
  tag=$(jq -r '.tag_name // ""' <<<"$raw" 2>/dev/null) || tag=
  published=$(jq -r '.published_at // ""' <<<"$raw" 2>/dev/null) || published=
  if [[ ! "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || [[ ! "${tag#v}" =~ $SEMVER ]]; then
    echo "::error::release-postpub: the latest release's tag is not vX.Y.Z" >&2
    return 1
  fi
  version=${tag#v}
  if [[ ! "$published" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]] ||
    ! published=$(jq -rn --arg p "$published" '$p | fromdateiso8601'); then
    echo "::error::release-postpub: v$version has no readable published_at" >&2
    return 1
  fi
  now=${NOW:-$(date +%s)}
  age=$((now - published))
  [ "$age" -lt "$GRACE" ] || skip "v$version was published over 25 hours ago."

  # The recorded verdicts: the marker artifacts first, then the issue's marker comments.
  if ! pass_at=$(artifact_time "release-postpub-v$version-pass") ||
    ! fail_at=$(artifact_time "release-postpub-v$version-fail"); then
    echo "::error::release-postpub: could not read this workflow's marker artifacts" >&2
    return 1
  fi
  if ! issues=$("$GH" api --hostname github.com "repos/$REPO/issues?labels=release-ok&state=all&sort=created&direction=desc&per_page=100" \
    --jq '.[] | select(.pull_request == null) | {number, title} | tojson'); then
    echo "::error::release-postpub: could not read the release-ok issues" >&2
    return 1
  fi
  issue=$(jq -rs --arg p "QA GO needed: v$version at " \
    'map(select(.title | startswith($p))) | max_by(.number) | .number // empty' <<<"$issues") || issue=
  if [ -n "$issue" ]; then
    if ! comments=$("$GH" api --hostname github.com --paginate "repos/$REPO/issues/$issue/comments?per_page=100" \
      --jq ".[] | select(.user.login == \"$BOT\") | .body"); then
      echo "::error::release-postpub: could not read the comments on issue #$issue" >&2
      return 1
    fi
    comments=$(tr -d '\r' <<<"$comments")
  fi
  local pass_line="<!-- dorkos-postpub v1 version=$version state=pass -->"
  if [ -n "$pass_at" ] || grep <<<"$comments" -qxF -- "$pass_line"; then
    verdict=pass
  elif [ -n "$fail_at" ] || grep <<<"$comments" -qxE -- "<!-- dorkos-postpub v1 version=${version//./\\.} state=fail hash=[0-9a-f]{12} -->"; then
    verdict=fail
  fi

  if [ "$age" -ge "$WINDOW" ]; then
    if [ -z "$verdict" ]; then
      echo "::error::v$version was not checked within 24 h: no release-postpub verdict for it (no marker artifact, no marker comment). Run scripts/release-qa/postpub.sh --version $version by hand."
      out due=false "why=v$version was not checked within 24 h."
      return 1
    fi
    skip "v$version's 24 hours are over; its last verdict was $verdict."
  fi
  [ "$verdict" != pass ] || skip "v$version already has a PASS."

  # The GitHub release goes Latest after npm has the version; until both agree, wait.
  if ! npm=$("$CURL" -fsS --max-time 30 https://registry.npmjs.org/-/package/dorkos/dist-tags | jq -r '.latest // ""'); then
    echo "::error::release-postpub: could not read npm's dist-tags for dorkos" >&2
    return 1
  fi
  [ "$npm" = "$version" ] || skip "npm's latest dorkos is ${npm:-unknown}, GitHub's latest release is v$version; one is still on its way."

  if [ "${EVENT:-}" = schedule ] && [ -n "$fail_at" ] && [ $((now - fail_at)) -lt "$FAIL_RECHECK" ]; then
    skip "v$version failed $(((now - fail_at) / 60)) minutes ago; the hourly net re-checks a FAIL every 6 hours."
  fi
  echo "Due: v$version, published ${age}s ago; last verdict: ${verdict:-none}; release-ok issue: ${issue:-none}"
  out due=true "version=$version" "issue=$issue"
}

check() {
  local version=$1 dir=$2 rc result want got failing hash rows
  [[ "$version" =~ $SEMVER ]] || usage
  bash "$POSTPUB" --version "$version" --out "$dir"
  rc=$?
  case $rc in
    0) result=pass want=PASS ;;
    1) result=fail want=FAIL ;;
    3) result=pending want=PENDING ;;
    *)
      echo "::error::release-postpub: postpub.sh exited $rc (2 is a usage error); this is a wiring bug, not a verdict"
      out result=error
      return 1
      ;;
  esac
  if ! got=$(jq -r '"\(.version) \(.result)"' "$dir/summary.json"); then
    echo "::error::release-postpub: postpub.sh exited $rc but its summary.json does not read"
    out result=error
    return 1
  fi
  if [ "$got" != "$version $want" ]; then
    echo "::error::release-postpub: postpub.sh exited $rc but summary.json says '$got', not 'v$version $want'"
    out result=error
    return 1
  fi
  echo "Post-publish check of v$version: $want"
  if [ "$result" != fail ]; then
    out "result=$result"
    return 0
  fi
  if ! failing=$(jq -r '[.rows[] | select(.status == "FAIL") | "\(.row) \(.name)"] | sort | join("\n")' "$dir/summary.json"); then
    echo "::error::release-postpub: summary.json has no readable rows"
    out result=error
    return 1
  fi
  hash=$(printf '%s' "$failing" | hash12)
  # The FAIL lines as postpub wrote them, at most 20 of 300 characters, with no
  # backtick (they cannot close the comment's code block) and no HTML comment
  # delimiter (they cannot hide text or fake a marker).
  rows=$(grep -E '^FAIL ' "$dir/summary.txt" 2>/dev/null | head -n 20 | cut -c1-300 | tr -d '`\r' | sed -e ':a' -e 's/<!--//g' -e 's/-->//g' -e 'ta')
  out "result=$result" "hash=$hash" 'rows<<POSTPUB_ROWS_END' "$rows" POSTPUB_ROWS_END
}

case "${1:-}" in
  due)
    [ $# -eq 1 ] || usage
    due
    ;;
  check)
    [ $# -eq 3 ] || usage
    check "$2" "$3"
    ;;
  *) usage ;;
esac
