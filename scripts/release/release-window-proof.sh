# shellcheck shell=bash disable=SC2154 # work, V, HEAD, TAG and MERGE_BASE come from release-window-check.sh
# release-window-proof.sh — rule 2's file-by-file proof of a back-merge against
# tag vX.Y.Z's commit. Sourced by scripts/release-window-check.sh for a PR into
# main that changes VERSION, never run on its own: it uses that file's settings
# and helpers (GH, REPO, SHA_RE, NOTES_FILE, work, err, no, gh_read,
# tree_entry), the commits it has read (MERGE_BASE, HEAD, TAG) and the version
# V, and in the queue the PR number (pr), its files ($work/files) and the
# group's head commit ($work/commit.json).
#
# Fixtures: scripts/test-release-window-backmerge.sh and
# scripts/test-release-window-queue.sh.

BLOB='' BLOB_SHA=''
# blob_at <commit> <path>: BLOB is the path's "<mode> blob <sha>" tree entry
# at <commit> (tree_entry: git/trees, which names a symlink as one) and
# BLOB_SHA its blob, when it is a regular file there; return 3 when the
# commit has no such path.
blob_at() {
  tree_entry "$1" "$2"
  BLOB=$ENTRY BLOB_SHA=${ENTRY##* }
  [ "$BLOB" != absent ] || return 3
  [[ "$BLOB" =~ ^100(644|755)\ blob\ [0-9a-f]{40}$ ]] ||
    no "(d) $2 at ${1:0:12} is not a regular file (its tree entry is '$BLOB')."
}

# raw_at <commit> <path> <out>: the bytes of the path's blob (git/blobs), so
# what is read is the entry blob_at checked.
raw_at() {
  blob_at "$1" "$2" || err "$2 is missing at ${1:0:12}"
  gh_read "$3" -H 'Accept: application/vnd.github.raw' "repos/$REPO/git/blobs/$BLOB_SHA" ||
    err "could not read $2 at ${1:0:12} (git/blobs API)"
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
  [ "$(cat "$work/head.field")" = "$V" ] || no "(c) $file's $field at ${AT_HEAD:-the PR head} is not $V."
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

# group_files_listed: in the queue, the merge group's squash (commit.json,
# from group_commit) changes only the files #$pr lists in $work/files, so a
# group built from another head cannot carry a file the list never named. The
# commits API lists up to 300 files on its first page, so a list that long may
# be cut short and is refused. Used by group_took and by the hand release.
group_files_listed() {
  jq -e '.files | type == "array"' "$work/commit.json" >/dev/null 2>&1 ||
    err "could not read the files of the merge group's head (commits API)"
  jq -r '.files | if length >= 300 then error("cut") else .[] | .filename, (.previous_filename // empty) end' \
    "$work/commit.json" >"$work/group-files" 2>/dev/null ||
    no "#$pr's merge group changes 300 or more files, more than a release does."
  awk -F '\t' 'FNR == NR { n[$2] = 1; if ($3 != "") n[$3] = 1; next } !($0 in n) { print; exit 1 }' \
    "$work/files" "$work/group-files" >"$work/extra" ||
    no "#$pr's merge group changes $(cat "$work/extra"), which #$pr does not list."
}

# group_took <group-head>: in the queue, the commit the merge group took for
# the PR carries what was proven at the PR head. Each whole release file and
# archive is the same blob at the group head as at HEAD, and each removed or
# renamed-away file is absent there. The manifests, the API document and the
# notes file pass the same version-only checks as above between the group's
# parent and head, so a change main made after the PR's merge base (such as a
# dependency bump) is kept. GitHub names no PR head for a queue entry, so this
# binds them.
group_took() {
  local status file prev want rc proven=$HEAD
  local MERGE_BASE=$GROUP_PARENT HEAD=$1 AT_HEAD="the merge group's head"
  group_files_listed
  while IFS=$'\t' read -r status file prev; do
    case "$status:$file" in
      modified:docs/api/openapi.json) one_field "$file" .info.version && continue ;;
      *:package.json | *:packages/*/package.json | *:apps/desktop/package.json) one_field "$file" .version && continue ;;
      "modified:$NOTES_FILE") only_stamped_notes && continue ;;
    esac
    want=absent rc=0
    [ "$status" = removed ] || { blob_at "$proven" "$file" && want=$BLOB; } ||
      err "$file is missing at the PR head ${proven:0:12}"
    blob_at "$1" "$file" || rc=$?
    [ "$rc" = 0 ] || BLOB=absent
    [ "$BLOB" = "$want" ] || no "#$pr's head moved, or main changed $file after its merge base: the merge group's $file is not the one proven at ${proven:0:12}. Update the branch; the run for its new head decides."
    if [ "$status" = renamed ]; then
      rc=0
      blob_at "$1" "$prev" || rc=$?
      [ "$rc" = 3 ] || no "#$pr's merge group still holds $prev, which its head renames."
    fi
  done <"$work/files"
}
