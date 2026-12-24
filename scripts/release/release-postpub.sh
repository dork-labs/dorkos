#!/usr/bin/env bash
# release-postpub.sh — the decisions of .github/workflows/release-postpub.yml,
# which runs QA's post-publish check (scripts/release-qa/postpub.sh) on GitHub
# after each release, so nobody has to run it by hand.
#
#   REPO=<owner/name> EVENT=<event name> GITHUB_OUTPUT=<file> scripts/release/release-postpub.sh due
#   GITHUB_OUTPUT=<file> scripts/release/release-postpub.sh check <X.Y.Z> <out dir>
#   REPO=<owner/name> GITHUB_OUTPUT=<file> scripts/release/release-postpub.sh wake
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
#   A lost record: inside the 24 hours, when the newest marker artifact (PASS
#   first) has no matching marker comment on that issue, the record job failed
#   after the check. Then `due=record`, with `result=`, `run_id=` (the run that
#   checked), `hash=` and `rows` read from the artifact's verdict.txt, so the
#   record job posts that verdict without a new check.
#   With `due=true` or `due=record` it also writes `sha=`: the commit the tag
#   vX.Y.Z points at, read fresh from the API (an annotated tag is followed to
#   its commit), for the comment to name.
# `check` runs postpub.sh and maps its exit code to `result=`:
#   0 pass, 1 fail, 3 pending (a publish run is still going: a later wake
#   checks again). For a fail it also writes `hash=` (12 hex characters over
#   the failing rows' ids and names, so one set of failing rows is one record)
#   and `rows` (the FAIL lines of summary.txt, capped). Exit 2, any other code,
#   an unreadable summary or one that does not match the exit code is
#   `result=error` and this exits 1: a bug in the wiring, not a verdict.
# `wake` is for daily-release.yml, which dispatches the publish workflows with
#   GITHUB_TOKEN: their finish starts no workflow_run here, and the hourly net
#   drops ticks (Dec 21-23 2026: no check ran until a person dispatched one).
#   It writes `wake=true` only when `due`, asked as an event asks it, says
#   `true` or `record`; update-homebrew.yml has a dispatch on main created at
#   or after the release was published (before that, the Homebrew row fails on
#   the old formula); none of PUBLISH_WORKFLOWS has a run still going (its
#   finish is the next wake); and release-postpub.yml has no run created at or
#   after T, the later of published_at and the newest finish of a
#   PUBLISH_WORKFLOWS run. So each publish run's finish gets at most one
#   check, as the workflow_run trigger meant, and a PASS ends the wakes.
#   Otherwise `wake=false` and a `why=` line. It only reads; a read that fails
#   is a warning and `wake=false` (the hourly net and the 24-hour alarm still
#   hold), never a red run of the release.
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
# The workflows whose finish wakes release-postpub.yml (its workflow_run list), by file.
PUBLISH_WORKFLOWS='release-publish.yml desktop-release.yml publish-docker.yml update-homebrew.yml publish-community.yml'
ISO_RE='^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$'

usage() {
  sed -n '6,8p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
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

# At most 20 lines of 300 characters, with no backtick (they cannot close the
# comment's code block) and no HTML comment delimiter (they cannot hide text or
# fake a marker).
clean_rows() {
  head -n 20 | cut -c1-300 | tr -d '`\r' | sed -e ':a' -e 's/<!--//g' -e 's/-->//g' -e 'ta'
}

# artifact_newest <name>: the newest unexpired artifact of that exact name,
# made by a run of this repository's own code, as "<created, epoch seconds> <id>",
# or empty. A pull request from a fork runs its own workflows and stores their
# artifacts here too, under any name it likes, so only a run whose head is this
# repository counts.
artifact_newest() {
  "$GH" api --hostname github.com "repos/$REPO/actions/artifacts?name=$1&per_page=100" \
    --jq '[.artifacts[] | select(.expired == false
        and (.workflow_run.repository_id | type) == "number"
        and .workflow_run.head_repository_id == .workflow_run.repository_id)]
      | max_by(.created_at) | select(. != null)
      | "\(.created_at | fromdateiso8601) \(.id)"'
}

# stored_verdict <pass|fail> <version> <artifact id>: reads the marker
# artifact's verdict.txt (first line `vX.Y.Z <result> <run id> <hash or ->`,
# then the FAIL rows) into s_run, s_hash and s_rows. Returns 1 when it does not
# download or does not match.
stored_verdict() {
  local kind=$1 version=$2 id=$3 dir text v r run h
  [[ "$id" =~ ^[1-9][0-9]*$ ]] || return 1
  dir=$(mktemp -d) || return 1
  if ! "$GH" api --hostname github.com "repos/$REPO/actions/artifacts/$id/zip" >"$dir/marker.zip" ||
    ! text=$(unzip -p "$dir/marker.zip" verdict.txt); then
    rm -rf "$dir"
    return 1
  fi
  rm -rf "$dir"
  text=$(tr -d '\r' <<<"$text")
  read -r v r run h _ <<<"$(head -n 1 <<<"$text")"
  if [ "$v" != "v$version" ] || [ "$r" != "$kind" ] || [[ ! "$run" =~ ^[1-9][0-9]*$ ]]; then
    return 1
  fi
  if [ "$kind" = fail ]; then
    [[ "$h" =~ ^[0-9a-f]{12}$ ]] || return 1
  else
    h=
  fi
  s_run=$run
  s_hash=$h
  s_rows=$(tail -n +2 <<<"$text" | grep -E '^FAIL ' | clean_rows)
  return 0
}

# tag_commit <tag>: the commit that tag points at, read fresh from the API; an
# annotated tag is followed to its commit.
tag_commit() {
  local obj type sha
  obj=$("$GH" api --hostname github.com "repos/$REPO/git/ref/tags/$1" --jq '.object | "\(.type) \(.sha)"') || return 1
  for _ in 1 2 3 4 5; do
    read -r type sha <<<"$obj"
    [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || return 1
    case $type in
      commit)
        printf '%s\n' "$sha"
        return 0
        ;;
      tag) obj=$("$GH" api --hostname github.com "repos/$REPO/git/tags/$sha" --jq '.object | "\(.type) \(.sha)"') || return 1 ;;
      *) return 1 ;;
    esac
  done
  return 1
}

due() {
  local raw tag version published now age npm issues issue='' comments='' pass_art fail_art pass_at fail_at verdict=''
  local kind='' sha s_run='' s_hash='' s_rows=''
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
  if ! pass_art=$(artifact_newest "release-postpub-v$version-pass") ||
    ! fail_art=$(artifact_newest "release-postpub-v$version-fail"); then
    echo "::error::release-postpub: could not read this workflow's marker artifacts" >&2
    return 1
  fi
  pass_at=${pass_art%% *}
  fail_at=${fail_art%% *}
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

  # A lost record: the check uploaded its marker but the record job never
  # posted it (an API error, say). Post the stored verdict; no new check.
  if [ -n "$issue" ] && ! grep <<<"$comments" -qxF -- "$pass_line"; then
    if [ -n "$pass_at" ]; then
      kind=pass
    elif [ -n "$fail_at" ]; then
      kind=fail
    fi
  fi
  if [ -n "$kind" ]; then
    local art=$pass_art
    [ "$kind" = pass ] || art=$fail_art
    if ! stored_verdict "$kind" "$version" "${art#* }"; then
      echo "::warning::release-postpub: the $kind marker artifact of v$version does not read, so a lost $kind comment cannot be posted again."
    elif [ "$kind" = pass ] ||
      ! grep <<<"$comments" -qxF -- "<!-- dorkos-postpub v1 version=$version state=fail hash=$s_hash -->"; then
      if ! sha=$(tag_commit "v$version"); then
        echo "::error::release-postpub: could not read the commit of tag v$version" >&2
        return 1
      fi
      echo "Record only: v$version's $kind from run $s_run is not on issue #$issue yet; posting it, with no new check."
      out due=record "version=$version" "issue=$issue" "sha=$sha" "result=$kind" "run_id=$s_run" "hash=$s_hash" \
        'rows<<POSTPUB_ROWS_END' "$s_rows" POSTPUB_ROWS_END
      return 0
    fi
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
  if ! sha=$(tag_commit "v$version"); then
    echo "::error::release-postpub: could not read the commit of tag v$version" >&2
    return 1
  fi
  echo "Due: v$version at $sha, published ${age}s ago; last verdict: ${verdict:-none}; release-ok issue: ${issue:-none}"
  out due=true "version=$version" "issue=$issue" "sha=$sha"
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
  # The FAIL lines as postpub wrote them, cleaned (clean_rows).
  rows=$(grep -E '^FAIL ' "$dir/summary.txt" 2>/dev/null | clean_rows)
  out "result=$result" "hash=$hash" 'rows<<POSTPUB_ROWS_END' "$rows" POSTPUB_ROWS_END
}

# no_wake <why>: dispatch nothing, and say why.
no_wake() {
  echo "No wake: $1"
  printf '%s\n' wake=false "why=$1" >>"$wake_out"
  exit 0
}

# wake_unread <what>: a read failed. A warning, never a red release run.
wake_unread() {
  echo "::warning::release-postpub: could not read $1, so no wake; the hourly net and the 24-hour alarm still hold."
  no_wake "could not read $1."
}

wake() {
  local gho answer version raw tag published wf busy last t
  [ -n "${REPO:-}" ] || usage
  wake_out=${GITHUB_OUTPUT:?GITHUB_OUTPUT is not set}
  gho=$(mktemp) || wake_unread 'a temp file'
  # Asked as an event asks it, so a FAIL is checked again: the bound below
  # holds that to one check per publish run's finish. Its own alarms are
  # release-postpub.yml's to raise, so here they are plain lines.
  if ! (EVENT=wake GITHUB_OUTPUT=$gho due) 2>&1 | sed -E 's/^::(error|warning)::/(due) /'; then
    rm -f "$gho"
    wake_unread "the latest release's post-publish state"
  fi
  answer=$(sed -n 's/^due=//p' "$gho" | head -n 1)
  version=$(sed -n 's/^version=//p' "$gho" | head -n 1)
  rm -f "$gho"
  case "$answer" in
    true | record) ;;
    *) no_wake "release-postpub's due says ${answer:-nothing}." ;;
  esac
  [[ "$version" =~ $SEMVER ]] || wake_unread "the version due named"
  raw=$("$GH" api --hostname github.com "repos/$REPO/releases/latest" --jq '"\(.tag_name) \(.published_at)"') ||
    wake_unread 'the latest release'
  read -r tag published <<<"$raw"
  [ "$tag" = "v$version" ] && [[ "$published" =~ $ISO_RE ]] || no_wake "the latest release is no longer v$version as due read it."
  raw=$("$GH" api --hostname github.com \
    "repos/$REPO/actions/workflows/update-homebrew.yml/runs?event=workflow_dispatch&branch=main&created=%3E%3D$published&per_page=1" \
    --jq '(.workflow_runs | length) > 0') || wake_unread 'the Homebrew runs'
  case "$raw" in
    true) ;;
    false) no_wake "update-homebrew.yml has no dispatch since v$version was published; the Homebrew row would fail on the old formula." ;;
    *) wake_unread 'the Homebrew runs' ;;
  esac
  # T: the later of published_at and the newest finish of a publish run.
  t=$published
  for wf in $PUBLISH_WORKFLOWS; do
    raw=$("$GH" api --hostname github.com "repos/$REPO/actions/workflows/$wf/runs?per_page=10" \
      --jq '"\([.workflow_runs[] | select(.status != "completed")] | length) \([.workflow_runs[] | select(.status == "completed") | .updated_at // empty] | max // "-")"') ||
      wake_unread "the $wf runs"
    read -r busy last <<<"$raw"
    [[ "$busy" =~ ^[0-9]+$ ]] || wake_unread "the $wf runs"
    [ "$busy" -eq 0 ] || no_wake "a $wf run is still going; its finish is the next wake."
    if [[ "$last" =~ $ISO_RE ]] && [[ "$last" > "$t" ]]; then t=$last; fi
  done
  raw=$("$GH" api --hostname github.com "repos/$REPO/actions/workflows/release-postpub.yml/runs?created=%3E%3D$t&per_page=1" \
    --jq '(.workflow_runs | length) > 0') || wake_unread 'the release-postpub runs'
  case "$raw" in
    false) ;;
    true) no_wake "release-postpub.yml has a run created since $t, the last publish finish; it checks v$version." ;;
    *) wake_unread 'the release-postpub runs' ;;
  esac
  echo "Wake: v$version is due ($answer), and no release-postpub run started since $t, the last publish finish."
  printf '%s\n' wake=true "version=$version" >>"$wake_out"
}

case "${1:-}" in
  due)
    [ $# -eq 1 ] || usage
    due
    ;;
  wake)
    [ $# -eq 1 ] || usage
    wake
    ;;
  check)
    [ $# -eq 3 ] || usage
    check "$2" "$3"
    ;;
  *) usage ;;
esac
