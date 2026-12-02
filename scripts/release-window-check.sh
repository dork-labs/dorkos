#!/usr/bin/env bash
# release-window-check.sh — may this PR merge now, given freezes and releases?
#
#   scripts/release-window-check.sh pr <pr-number>
#   scripts/release-window-check.sh group <pr-number> <base-sha> <head-sha>
#   scripts/release-window-check.sh open
#   scripts/release-window-check.sh rerun-list <runs.json> <open-heads.txt>
#
# --help
# Purpose: may this PR merge now, given a merge freeze and an unreleased version?
# Runs in: the required `release-window` check, and release-window-refresh.yml.
# To fix:  nothing on your PR: wait for the freeze to lift or the release to
#          reach npm. It re-runs by itself. The WAIT line says which.
# Usage:   scripts/release-window-check.sh pr <pr> | group <pr> <base> <head> | open
#          scripts/release-window-check.sh rerun-list <runs.json> <open-heads.txt>
# --help end
#
# The decision behind .github/workflows/release-window.yml (DOR-5102, DOR-5098),
# a required check, so GitHub enforces it whoever turns on auto-merge.
#
# THE RULES
#   1. Freeze. While the repository variable MERGE_FREEZE is set, only the PR
#      it names may merge. Format: "<pr-number> <reason>", or "- <reason>" to
#      freeze everything. Set and clear it with `gh variable set MERGE_FREEZE`
#      / `gh variable delete MERGE_FREEZE`: no PR is needed, so a freeze can
#      always be lifted. (It replaces .temp/coord/FREEZE.)
#   2. A release on main is the back-merge, proven. A PR into main that
#      changes VERSION passes only as the merge-tail app's back-merge, and
#      only when all of these hold (Security, DOR-5098 Q9):
#        (a) its author is dorkos-merge-tail[bot] (a Bot) and its head is
#            release-backmerge/vX.Y.Z in this repository;
#        (b) it changes only the release files below;
#        (c) VERSION at its head is X.Y.Z from the branch name, and dorkos@X.Y.Z
#            is on npm;
#        (d) each release file matches the file at tag vX.Y.Z's commit.
#      Release files (what scripts/release/plan.ts and backmerge-pick.ts write):
#        - VERSION, CHANGELOG.md, docs/changelog.mdx, docs/changelog-archive.mdx:
#          modified, each the same blob as at the tag;
#        - the five package.json files (version-files.ts PACKAGE_FILES): only
#          `version` changes (the JSON against the merge base's, with it
#          removed), and it is X.Y.Z at the head and at the tag;
#        - docs/api/openapi.json: only `info.version`, the same way, and byte
#          for byte the one `"version": "<old>"` becomes `"version": "X.Y.Z"`;
#        - changelog/archive/CHANGELOG-v0.1.0-to-vA.B.C.md: added as the tag's
#          blob, or removed and absent at the tag; changelog/unreleased/*.md:
#          removed, and absent at the tag;
#        - agent-release-notes.ts (backmerge-checks.ts AGENT_NOTES_FILE): only
#          `version: 'next',` lines become `version: 'X.Y.Z',`, each a note
#          that is `next` at the tag.
#      Files come from pulls/N/files and are read through the contents API as
#      data. A PR into another branch (release/v*) passes this rule
#      (release-branch-contents judges it). TRANSITIONAL (Security, #4966): a
#      hand release (release.md) by any other author passes only while
#      MERGE_FREEZE names its PR, and each pass prints a ::notice and a job
#      summary line; the merge-tail app's PR is always proven. In the queue, a
#      VERSION-changing entry is alone and VERSION at the base is on npm.
#   3. A release is cut until it is on npm. Every other PR fails while the
#      VERSION it would merge onto is not yet on the registry: main's VERSION on
#      the PR, the merge group head's on a queue entry (so a PR queued behind a
#      release waits too).
#
# `open` exits 0 when the window is open for an ordinary PR, 1 when not.
# `rerun-list` prints the ids of the latest failed run of each copy of the
# workflow on a head that is still an open PR's. release-window-refresh.yml
# uses both: nothing else re-runs the check when a freeze lifts or npm publishes.
#
# Reads only, through `gh api` (GH overrides the binary) and the public npm
# registry (CURL overrides). REPO defaults to $GITHUB_REPOSITORY, then
# dork-labs/dorkos; NPM_PACKAGE defaults to dorkos. In `pr` mode the workflow
# passes the pull request's facts from its event, as env only: PR_BASE_REF,
# PR_AUTHOR, PR_AUTHOR_TYPE, PR_HEAD_REPO, PR_HEAD_REF and PR_HEAD_SHA. In
# `group` mode the same facts come from pulls/<pr>.
#
# Exit codes: 0 may merge; 1 may not (the reason is printed); 2 usage, or a
# GitHub or npm read failed (named). It fails closed (an npm outage blocks).
#
# Fixtures: scripts/test-release-window-check.sh (rules 1 and 3, the queue,
# rerun-list) and scripts/test-release-window-backmerge.sh (rule 2's proof).

# --help (DOR-4950). A gate checked out alone, as the PR-side gates are, runs without it.
gate_help="$(dirname "$0")/lib/gate-help.sh"
# shellcheck source=lib/gate-help.sh
[ ! -r "$gate_help" ] || . "$gate_help"

set -euo pipefail

GH=${GH:-gh}
CURL=${CURL:-curl}
REPO=${REPO:-${GITHUB_REPOSITORY:-dork-labs/dorkos}}
PKG=${NPM_PACKAGE:-dorkos}

# Rule 2: the merge-tail app (daily-release.sh BACKMERGE_AUTHOR), its branch
# (backmerge.ts BACKMERGE_BRANCH) and the release files named in the header.
MERGE_TAIL_APP='dorkos-merge-tail[bot]'
BACKMERGE_REF_RE='^release-backmerge/v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'
SHA_RE='^[0-9a-f]{40}$'
NOTES_FILE='apps/server/src/services/session/new-since/agent-release-notes.ts'
ARCHIVE_RE='^changelog/archive/CHANGELOG-v0\.1\.0-to-v[0-9]+\.[0-9]+\.[0-9]+\.md$'
FRAGMENT_RE='^changelog/unreleased/[A-Za-z0-9][A-Za-z0-9._-]*\.md$'

work=$(mktemp -d -t release-window.XXXXXX)
trap 'rm -rf "$work"' EXIT

usage() {
  sed -n '4,7p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
  exit 2
}
err() {
  echo "release-window-check: $*" >&2
  exit 2
}
no() {
  echo "WAIT: $*" >&2
  exit 1
}

# gh_read <out> <api args...>: 0 read, 3 when GitHub answered 404, 2 otherwise.
gh_read() {
  local out=$1
  shift
  "$GH" api "$@" >"$out" 2>"$work/stderr" && return 0
  grep -q 'HTTP 404' "$work/stderr" && return 3
  return 2
}

# VERSION at a ref, strict x.y.z.
version_at() {
  local v
  v=$("$GH" api "repos/$REPO/contents/VERSION?ref=$1" -H 'Accept: application/vnd.github.raw') ||
    err "could not read VERSION at $1"
  v=$(tr -d '[:space:]' <<<"$v")
  [[ "$v" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || err "VERSION at $1 is not x.y.z ('$v')"
  echo "$v"
}

# 0 when $PKG@$1 is on npm, 1 when npm says it is not, exit 2 otherwise.
on_npm() {
  local code
  code=$("$CURL" -s -o /dev/null -w '%{http_code}' --max-time 20 "https://registry.npmjs.org/$PKG/$1") || code=000
  case "$code" in
    200) return 0 ;;
    404) return 1 ;;
    *) err "npm answered $code for $PKG@$1" ;;
  esac
}

# 0 when MERGE_FREEZE names PR $1 ("<pr-number> <reason>", "#" allowed). It is
# only ever the repository variable (`vars.MERGE_FREEZE`, passed as env by
# main's copy of release-window.yml); nothing a PR controls sets it.
freeze_names() {
  local freeze allowed
  freeze=$(sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' <<<"${MERGE_FREEZE:-}")
  allowed=${freeze%%[[:space:]]*}
  allowed=${allowed#\#}
  [[ "$allowed" =~ ^[1-9][0-9]*$ ]] && [ "$allowed" = "$1" ]
}

# Rule 1. Prints nothing and returns when the PR may pass the freeze.
check_freeze() {
  local pr=$1 freeze allowed reason
  freeze=$(sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' <<<"${MERGE_FREEZE:-}")
  [ -n "$freeze" ] || return 0
  allowed=${freeze%%[[:space:]]*}
  reason=${freeze#"$allowed"}
  reason=${reason#"${reason%%[![:space:]]*}"}
  allowed=${allowed#\#}
  if freeze_names "$pr"; then
    echo "Freeze is on, and #$pr is the PR it lets through (${reason:-no reason given})."
    return 0
  fi
  [[ "$allowed" =~ ^[1-9][0-9]*$ ]] && allowed="#$allowed" || allowed="nothing"
  no "merges are frozen (${reason:-no reason given}); only $allowed may merge. Whoever set MERGE_FREEZE lifts it; this check re-runs within 15 minutes."
}

# The PR's changed files, "<status>\t<filename>\t<previous filename>" per line
# (@tsv, so one line each), into $work/files.
read_files() {
  "$GH" api --paginate "repos/$REPO/pulls/$1/files?per_page=100" \
    --jq '.[] | [.status, .filename, (.previous_filename // "")] | @tsv' >"$work/files" ||
    err "could not read the files of #$1"
}

# 0 when the PR changes VERSION (as the file, or the name a rename moved).
is_release() {
  awk -F '\t' '$2 == "VERSION" || $3 == "VERSION" { found = 1 } END { exit !found }' "$work/files"
}

# --- Rule 2's proof ---------------------------------------------------------

BLOB=''
# blob_at <ref> <path>: set BLOB to the path's blob at <ref> when it is a
# regular file there (the contents API names the path itself, not a symlink's
# target); return 3 when GitHub has no such path.
blob_at() {
  local rc=0 type sha path
  BLOB=''
  gh_read "$work/object" -H 'Accept: application/vnd.github.object+json' \
    "repos/$REPO/contents/$2?ref=$1" --jq '[.type, .sha, .path] | @tsv' || rc=$?
  case $rc in
    0) ;;
    3) return 3 ;;
    *) err "could not read $2 at ${1:0:12} through the contents API" ;;
  esac
  IFS=$'\t' read -r type sha path <"$work/object" || true
  [ "$type" = file ] && [ "$path" = "$2" ] && [[ "$sha" =~ $SHA_RE ]] ||
    no "(d) $2 at ${1:0:12} is not a regular file (GitHub calls it '${type:-nothing}')."
  BLOB=$sha
}

# raw_at <ref> <path> <out>: the file's bytes, through the contents API.
raw_at() {
  gh_read "$3" -H 'Accept: application/vnd.github.raw' "repos/$REPO/contents/$2?ref=$1" ||
    err "could not read $2 at ${1:0:12} through the contents API"
}

# same_as_tag <path>: (d) for a file the back-merge carries whole.
same_as_tag() {
  local head_blob rc=0
  blob_at "$HEAD" "$1" || err "$1 is missing at the PR head ${HEAD:0:12}"
  head_blob=$BLOB
  blob_at "$TAG" "$1" || rc=$?
  [ "$rc" = 0 ] || no "(d) $1 is not at tag v$V's commit ${TAG:0:12}."
  [ "$head_blob" = "$BLOB" ] || no "(d) $1 at the PR head is not the file at tag v$V's commit ${TAG:0:12}."
}

# absent_at_tag <path>: (d) for a file the back-merge deletes.
absent_at_tag() {
  local rc=0
  blob_at "$TAG" "$1" || rc=$?
  [ "$rc" = 3 ] || no "(d) the PR deletes $1, which tag v$V's commit ${TAG:0:12} still holds."
}

# one_field <path> <jq path>: (b) and (d) for a JSON file whose one release
# field is <jq path>: the file at the merge base and at the head are equal
# with that field removed, and the field is X.Y.Z at the head and at the tag.
one_field() {
  local file=$1 field=$2 ref sha
  local object="if length == 1 and (.[0] | type) == \"object\" then .[0] else error(\"not one JSON object\") end"
  for ref in "base $MERGE_BASE" "head $HEAD" "tag $TAG"; do
    read -r ref sha <<<"$ref"
    raw_at "$sha" "$file" "$work/$ref.json"
    jq -cs "$object | del($field)" "$work/$ref.json" >"$work/$ref.rest" 2>/dev/null ||
      no "(b) $file at ${sha:0:12} is not one JSON object."
    jq -rs "$object | $field | if type == \"string\" then . else \"\" end" "$work/$ref.json" \
      >"$work/$ref.field" 2>/dev/null || no "(b) $file at ${sha:0:12} has no $field."
  done
  cmp -s "$work/base.rest" "$work/head.rest" || no "(b) $file changes more than $field."
  [ "$file" != docs/api/openapi.json ] || one_line_version "$file" "$(cat "$work/base.field")"
  [ "$(cat "$work/head.field")" = "$V" ] || no "(c) $file's $field at the PR head is not $V."
  [ "$(cat "$work/tag.field")" = "$V" ] || no "(d) $file's $field at tag v$V's commit is not $V."
}

# one_line_version <path> <old>: byte for byte, the head is the merge base's
# with exactly one `"version": "<old>"` written `"version": "X.Y.Z"`.
one_line_version() {
  local old="\"version\": \"$2\"" new="\"version\": \"$V\"" before after
  awk -v old="$old" -v new="$new" 'FNR == NR { b[FNR] = $0; nb = FNR; next }
    { nh = FNR; if ($0 == b[FNR]) next; p = index(b[FNR], old)
      if (d++ || !p || $0 != substr(b[FNR], 1, p - 1) new substr(b[FNR], p + length(old))) bad = 1 }
    END { exit bad || nb != nh || d != 1 }' "$work/base.json" "$work/head.json" ||
    no "(b) $1 changes more than its one \"version\": \"$2\" line."
  before=$(($(wc -c <"$work/base.json"))) after=$(($(wc -c <"$work/head.json")))
  [ "$after" -eq $((before + ${#V} - ${#2})) ] || no "(b) $1 changes more than its version bytes."
}

# The notes check, over three files: the merge base's, the head's and the
# tag's agent-release-notes.ts. Every line of the head is the base's, except
# `version: 'next',` lines that read `version: 'X.Y.Z',`; each such line
# belongs to one note (one `{ … }` with one single-quoted name and version on
# their own lines), and that note is `next` at the tag. Prints the number of
# lines stamped, or the reason and exit 1.
NOTES_AWK='
function value(line,   s) {
  s = line; sub("^[^" q "]*" q, "", s); sub(q ",.*$", "", s); return s
}
function parse(f, line) {
  if (!inside[f]) { if (line ~ /^export const AGENT_RELEASE_NOTES/) inside[f] = 1; return }
  if (line ~ /^\]/) { inside[f] = 0; return }
  if (line ~ /^[ \t]*\{[ \t]*$/) { open[f] = 1; nn[f] = 0; nv[f] = 0; return }
  if (!open[f]) return
  if (line ~ name_re) { nn[f]++; nm[f] = value(line); return }
  if (line ~ ver_re) { nv[f]++; vr[f] = value(line); return }
  if (line ~ /^[ \t]*\},?[ \t]*$/) {
    open[f] = 0; n[f]++
    L[f, n[f]] = (nn[f] == 1 && nv[f] == 1) ? nm[f] : "\001"
    W[f, n[f]] = vr[f]
  }
}
BEGIN {
  name_re = "^[ \t]*name:[ \t]*" q "[^" q "\\\\]*" q ","
  ver_re = "^[ \t]*version:[ \t]*" q "[^" q "\\\\]*" q ","
  next_re = "^[ \t]*version:[ \t]*" q "next" q ","
}
FILENAME == ARGV[1] { f = 1 }
FILENAME == ARGV[2] { f = 2 }
FILENAME == ARGV[3] { f = 3 }
f == 1 { b[FNR] = $0; nb = FNR }
f == 2 { h[FNR] = $0; nh = FNR }
{ parse(f, $0) }
END {
  if (nb != nh) { print "the head has " nh " lines and the merge base " nb; exit 1 }
  for (i = 1; i <= nb; i++) {
    if (b[i] == h[i]) continue
    p = index(b[i], q "next" q)
    if (b[i] !~ next_re || h[i] != substr(b[i], 1, p - 1) q ver q substr(b[i], p + 6)) {
      print "line " i " changes more than version: " q "next" q " to " q ver q; exit 1
    }
    lines++
  }
  if (n[1] != n[2]) { print "the notes differ in number"; exit 1 }
  for (i = 1; i <= n[1]; i++) {
    if (L[1, i] == "\001" || L[2, i] == "\001" || L[1, i] != L[2, i]) {
      print "note " i " has no single name and version line"; exit 1
    }
    if (W[1, i] == W[2, i]) continue
    stamped++
    shipped = 0
    for (j = 1; j <= n[3]; j++) if (L[3, j] == L[1, i] && W[3, j] == "next") shipped = 1
    if (!shipped) { print "note " i " is stamped " ver " but is not next at the tag"; exit 1 }
  }
  if (stamped != lines) { print "a changed line is outside the notes"; exit 1 }
  print lines + 0
}'
only_stamped_notes() {
  local lines before after
  raw_at "$MERGE_BASE" "$NOTES_FILE" "$work/notes.base"
  raw_at "$HEAD" "$NOTES_FILE" "$work/notes.head"
  raw_at "$TAG" "$NOTES_FILE" "$work/notes.tag"
  lines=$(awk -v q="'" -v ver="$V" "$NOTES_AWK" "$work/notes.base" "$work/notes.head" "$work/notes.tag") ||
    no "(b) $NOTES_FILE: $lines."
  # Byte for byte otherwise: each stamp swaps the 4 letters of next for X.Y.Z.
  before=$(($(wc -c <"$work/notes.base")))
  after=$(($(wc -c <"$work/notes.head")))
  [ "$after" -eq $((before + lines * (${#V} - 4))) ] ||
    no "(b) $NOTES_FILE changes more than the stamped version lines."
}

# Rule 2 for PR $1 into main that changes VERSION. Returns when the PR is the
# merge-tail app's proven back-merge, or a hand release MERGE_FREEZE names;
# refuses otherwise. $2 is pr or group.
check_release() {
  local pr=$1 mode=$2 facts status file prev kind kind_sha listed raw rc=0
  # The event's facts (pr mode); the queue's come from pulls/<pr> below.
  local author=${PR_AUTHOR:-} type=${PR_AUTHOR_TYPE:-} head_repo=${PR_HEAD_REPO:-}
  local head_ref=${PR_HEAD_REF:-} head_sha=${PR_HEAD_SHA:-}
  gh_read "$work/pull" "repos/$REPO/pulls/$pr" \
    --jq '[.user.login, .user.type, (.head.repo.full_name // ""), .head.ref, .head.sha, (.changed_files | tostring)] | @tsv' ||
    err "could not read #$pr (pulls API)"
  IFS=$'\t' read -r -a facts <"$work/pull" || true
  [ "${#facts[@]}" = 6 ] || err "could not read #$pr (pulls API)"
  if [ "$mode" = group ]; then
    author=${facts[0]} type=${facts[1]} head_repo=${facts[2]} head_ref=${facts[3]} head_sha=${facts[4]}
  fi

  # (a) The author and the head. A hand release is any other author's PR.
  if [ "$author" != "$MERGE_TAIL_APP" ] || [ "$type" != Bot ]; then
    if freeze_names "$pr"; then
      # The record of each use (Security, #4966): the PR number only.
      echo "::notice title=release-window::#$pr passed rule 2 as a hand release under MERGE_FREEZE."
      [ -z "${GITHUB_STEP_SUMMARY:-}" ] ||
        echo "- release-window: #$pr passed rule 2 as a hand release under MERGE_FREEZE." >>"$GITHUB_STEP_SUMMARY"
      echo "OK: #$pr changes VERSION as a hand release, and MERGE_FREEZE names it."
      return 0
    fi
    no "(a) #$pr changes VERSION, and only the merge-tail app's back-merge may (its author is not $MERGE_TAIL_APP). A release by hand needs MERGE_FREEZE to name it."
  fi
  [ "$head_repo" = "$REPO" ] || no "(a) #$pr changes VERSION from another repository's branch; a back-merge's head is in $REPO."
  [[ "$head_ref" =~ $BACKMERGE_REF_RE ]] || no "(a) #$pr changes VERSION, and its head branch is not release-backmerge/vX.Y.Z."
  V=${head_ref#release-backmerge/v}
  [[ "$head_sha" =~ $SHA_RE ]] || err "#$pr has no head SHA"
  [ "${facts[4]}" = "$head_sha" ] || no "#$pr's head moved after this run started; the run for its new head decides."
  HEAD=$head_sha

  # (b) The names and statuses: only release files, every file listed.
  listed=$(wc -l <"$work/files" | tr -d ' ')
  [ "$listed" = "${facts[5]}" ] || no "(b) GitHub lists $listed of #$pr's ${facts[5]} changed files, so they cannot all be checked."
  while IFS=$'\t' read -r status file prev; do
    case "$status:$file" in
      modified:VERSION | modified:CHANGELOG.md | modified:docs/changelog.mdx | modified:docs/changelog-archive.mdx) ;;
      modified:package.json | modified:packages/cli/package.json | modified:packages/cloud-api/package.json) ;;
      modified:packages/connector-providers/package.json | modified:apps/desktop/package.json) ;;
      modified:docs/api/openapi.json | "modified:$NOTES_FILE") ;;
      added:* | removed:*) [[ "$file" =~ $ARCHIVE_RE ]] || { [ "$status" = removed ] && [[ "$file" =~ $FRAGMENT_RE ]]; } ||
        no "(b) #$pr changes $file ($status), which is not a release file." ;;
      renamed:*) [[ "$file" =~ $ARCHIVE_RE && "$prev" =~ $ARCHIVE_RE ]] ||
        no "(b) #$pr renames a file to $file, which is not the changelog archive roll." ;;
      *) no "(b) #$pr changes $file ($status), which is not a release file." ;;
    esac
  done <"$work/files"

  # (c) VERSION names the branch's version, and npm has it.
  raw=$(version_at "$HEAD")
  [ "$raw" = "$V" ] || no "(c) VERSION at #$pr's head is not $V, the version its branch names."
  on_npm "$V" || no "(c) $PKG@$V is not on npm, so #$pr is not a back-merge of a published release."

  # (d) Against tag vX.Y.Z's commit (an annotated tag peeled once).
  gh_read "$work/tag" "repos/$REPO/git/ref/tags/v$V" --jq '[.object.type, .object.sha] | @tsv' || rc=$?
  case $rc in 0) ;; 3) no "(d) there is no tag v$V to compare #$pr with." ;; *) err "could not read tag v$V" ;; esac
  IFS=$'\t' read -r kind kind_sha <"$work/tag" || true
  if [ "$kind" = tag ] && [[ "$kind_sha" =~ $SHA_RE ]]; then
    gh_read "$work/tag" "repos/$REPO/git/tags/$kind_sha" --jq '[.object.type, .object.sha] | @tsv' ||
      err "could not read the annotated tag v$V"
    IFS=$'\t' read -r kind kind_sha <"$work/tag" || true
  fi
  [ "$kind" = commit ] && [[ "$kind_sha" =~ $SHA_RE ]] || no "(d) tag v$V does not name a commit."
  TAG=$kind_sha
  gh_read "$work/base" "repos/$REPO/compare/main...$HEAD" --jq .merge_base_commit.sha ||
    err "could not read #$pr's merge base with main (compare API)"
  MERGE_BASE=$(cat "$work/base")
  [[ "$MERGE_BASE" =~ $SHA_RE ]] || err "could not read #$pr's merge base with main (compare API)"

  while IFS=$'\t' read -r status file prev; do
    case "$status:$file" in
      modified:docs/api/openapi.json) one_field "$file" .info.version ;;
      *:package.json | *:packages/*/package.json | *:apps/desktop/package.json) one_field "$file" .version ;;
      "modified:$NOTES_FILE") only_stamped_notes ;;
      modified:* | added:*) same_as_tag "$file" ;;
      removed:*) absent_at_tag "$file" ;;
      renamed:*) same_as_tag "$file" && absent_at_tag "$prev" ;;
    esac
  done <"$work/files"
  echo "OK: #$pr is the merge-tail app's back-merge of v$V: only release files, $PKG@$V is on npm, and each matches tag v$V's commit ${TAG:0:12}."
}

check_pr_number() { [[ "${1:-}" =~ ^[1-9][0-9]*$ ]] || usage; }
check_sha() { [[ "${1:-}" =~ ^[0-9a-f]{40}$ ]] || usage; }

mode=${1:-}
case "$mode" in
  pr)
    [ $# -eq 2 ] || usage
    check_pr_number "$2"
    pr=$2
    check_freeze "$pr"
    read_files "$pr"
    if is_release; then
      case "${PR_BASE_REF:-}" in
        main) check_release "$pr" pr ;;
        '') err "PR_BASE_REF is not set, so #$pr's base is not known" ;;
        *) echo "OK: #$pr changes VERSION into a branch other than main; release-branch-contents judges it there." ;;
      esac
      exit 0
    fi
    v=$(version_at main)
    on_npm "$v" || no "main is at $v and $PKG@$v is not on npm yet: a release is being cut. This check re-runs once it is published."
    echo "OK: #$pr may merge (no freeze; $PKG@$v is on npm)."
    ;;
  group)
    [ $# -eq 4 ] || usage
    check_pr_number "$2"
    check_sha "$3"
    check_sha "$4"
    pr=$2 base=$3 head=$4
    check_freeze "$pr"
    read_files "$pr"
    if is_release; then
      check_release "$pr" group
      n=$("$GH" api "repos/$REPO/compare/$base...$head" --jq .total_commits) || err "could not compare the merge group"
      [ "$n" = 1 ] || no "release #$pr must go into the queue alone, and its group holds $n commits. Wait for the PRs ahead of it to land, then queue it again."
      v=$(version_at "$base")
      on_npm "$v" || no "the previous release, $PKG@$v, is not on npm yet."
      echo "OK: release #$pr is alone in its merge group."
      exit 0
    fi
    v=$(version_at "$head")
    on_npm "$v" || no "this merge group would land on $v, which is not on npm yet: a release is ahead of #$pr or being cut."
    echo "OK: #$pr may merge (no freeze; $PKG@$v is on npm)."
    ;;
  open)
    [ $# -eq 1 ] || usage
    freeze=$(tr -d '[:space:]' <<<"${MERGE_FREEZE:-}")
    [ -z "$freeze" ] || {
      echo "closed: MERGE_FREEZE is set"
      exit 1
    }
    v=$(version_at main)
    on_npm "$v" || {
      echo "closed: $PKG@$v is not on npm yet"
      exit 1
    }
    echo "open: no freeze, $PKG@$v is on npm"
    ;;
  rerun-list)
    [ $# -eq 3 ] || usage
    # runs.json: the open heads' runs, one REST run object per line, each with
    # {id, workflow_id, head_sha, conclusion, created_at}. open-heads.txt: one
    # head SHA per line, of the open PRs. Only release-window's two copies
    # count, by workflow id (the repository's own and organization ruleset
    # 28474099's, in .github/scripts/required-workflow-runs.jq), each on its own.
    lib=${REQUIRED_WORKFLOW_RUNS_LIB:-$(dirname "${BASH_SOURCE[0]}")/../.github/scripts}
    jq -rs -L "$lib" --rawfile heads "$3" 'include "required-workflow-runs";
      ($heads | split("\n") | map(select(length > 0))) as $open
      | runs_of("release-window")
      | group_by([.head_sha, .workflow_id])[]
      | max_by(.created_at)
      | select(.conclusion == "failure" and (.head_sha as $h | $open | index($h)))
      | .id' "$2" || err "could not read $2"
    ;;
  *) usage ;;
esac
