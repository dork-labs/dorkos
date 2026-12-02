#!/usr/bin/env bash
# Fixture suite for rule 2 of scripts/release-window-check.sh: a PR into main
# that changes VERSION passes only as the merge-tail app's back-merge, proven
# against tag vX.Y.Z's commit (Security, DOR-5098 Q9), or as a hand release
# MERGE_FREEZE names. A stubbed `gh` serves three trees (the merge base, the PR
# head and the tag's commit) from files, and a stubbed `curl` answers npm, so
# nothing reaches GitHub or npm. Needs bash, git, jq and awk.
#
#   bash scripts/test-release-window-backmerge.sh
set -uo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SCRIPT=$repo_root/scripts/release-window-check.sh
tmp=$(mktemp -d -t release-window-backmerge.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
pass=0
fail=0

MB=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa # the merge base, main at B
HD=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb # the PR head
TG=cccccccccccccccccccccccccccccccccccccccc # the commit tag v1.3.0 names
AT=dddddddddddddddddddddddddddddddddddddddd # the annotated tag object
GB=eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee # a merge group's base
QH=ffffffffffffffffffffffffffffffffffffffff # a merge group's head
NOTES=apps/server/src/services/session/new-since/agent-release-notes.ts

# gh stub. Contents come from $FAKE_TREES/<ref>/<path>: `object` answers
# "<type>\t<blob>\t<path>", `raw` the bytes, and a missing path is a 404.
#   FAKE_FILES     the PR's files, "<status>\t<file>\t<previous>" per line
#   FAKE_AUTHOR, FAKE_TYPE, FAKE_HEAD_REPO, FAKE_HEAD_REF, FAKE_HEAD_SHA,
#   FAKE_CHANGED   what pulls/<n> answers
#   FAKE_TAG_REF   what git/ref/tags/v<V> answers ("" is a 404)
#   FAKE_COMMITS   the merge group's total_commits
#   FAKE_FAIL      a read that answers HTTP 502: files, pull, tag, mergebase,
#                  compare, or contents:<path>@<ref>
cat >"$tmp/gh" <<'EOF'
#!/usr/bin/env bash
printf 'gh %s\n' "$*" >>"$GH_LOG"
[ "$1" = api ] || { echo "stub gh: unexpected $*" >&2; exit 1; }
shift
accept='' url=''
while [ $# -gt 0 ]; do
  case $1 in
    -H) accept=$2; shift 2 ;;
    --jq) shift 2 ;;
    --paginate) shift ;;
    -*) echo "stub gh: unexpected flag $1" >&2; exit 1 ;;
    *) url=$1; shift ;;
  esac
done
nf() { echo 'gh: Not Found (HTTP 404)' >&2; exit 1; }
down() { [ "${FAKE_FAIL:-}" != "$1" ] || { echo 'gh: Bad Gateway (HTTP 502)' >&2; exit 1; }; }
case $url in
  */pulls/*/files*) down files; printf '%s\n' "$FAKE_FILES" ;;
  */pulls/*)
    down pull
    printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$FAKE_AUTHOR" "$FAKE_TYPE" "$FAKE_HEAD_REPO" "$FAKE_HEAD_REF" \
      "$FAKE_HEAD_SHA" "${FAKE_CHANGED:-$(printf '%s\n' "$FAKE_FILES" | wc -l | tr -d ' ')}" ;;
  */contents/*)
    path=${url#*/contents/} ref=${url##*\?ref=}
    path=${path%%\?ref=*}
    down "contents:$path@$ref"
    f=$FAKE_TREES/$ref/$path
    [ -e "$f" ] || [ -L "$f" ] || nf
    case $accept in
      *object*) t=file; [ ! -L "$f" ] || t=symlink
        printf '%s\t%s\t%s\n' "$t" "$(git hash-object --no-filters "$f")" "$path" ;;
      *raw*) cat "$f" ;;
      *) echo "stub gh: no media type for $url" >&2; exit 1 ;;
    esac ;;
  */git/ref/tags/*) down tag; [ -n "$FAKE_TAG_REF" ] || nf; printf '%s\n' "$FAKE_TAG_REF" ;;
  */git/tags/*) down tag; printf 'commit\t%s\n' "$TG" ;;
  */compare/main...*) down mergebase; echo "$MB" ;;
  */compare/*) down compare; echo "${FAKE_COMMITS:-1}" ;;
  *) echo "stub gh: unexpected $url" >&2; exit 1 ;;
esac
EOF
cat >"$tmp/curl" <<'EOF'
#!/usr/bin/env bash
printf 'curl %s\n' "$*" >>"$GH_LOG"
url=${*: -1}
if [ -n "${FAKE_NPM_CODE:-}" ]; then printf '%s' "$FAKE_NPM_CODE"; exit 0; fi
case " ${FAKE_NPM-1.2.3 1.3.0} " in *" ${url##*/} "*) printf 200 ;; *) printf 404 ;; esac
EOF
chmod +x "$tmp/gh" "$tmp/curl"
export GH="$tmp/gh" CURL="$tmp/curl" GH_LOG="$tmp/gh.log" REPO=made-up/repo MERGE_FREEZE=
export FAKE_TREES="$tmp/trees" MB HD TG

put() { mkdir -p "$(dirname "$FAKE_TREES/$1/$2")" && printf '%s' "$3" >"$FAKE_TREES/$1/$2"; }
manifest() { printf '{\n  "name": "%s",\n  "version": "%s",\n  "dependencies": { "a": "%s" }\n}\n' "$@"; }
api() { printf '{\n  "openapi": "3.1.0",\n  "info": { "title": "DorkOS", "version": "%s" },\n  "paths": {%s}\n}\n' "$@"; }
notes() { # one line per note: <version> <name>
  printf "/** notes */\nexport const AGENT_RELEASE_NOTES: readonly AgentReleaseNote[] = [\n"
  while read -r v n; do
    printf "  {\n    version: '%s',\n    name: '%s',\n    can: 'x',\n    covers: [],\n  },\n" "$v" "$n"
  done
  printf "];\n\nexport function f() {\n  return { version: 'next' };\n}\n"
}

# A daily release of 1.3.0: P had the "Shipped" note as next and fragment a;
# main (B) has since gained dependency a@1.0.0, the "Later" note and fragment
# b. The tag's commit is the release commit on P; the head is it picked onto B,
# with "Shipped" stamped 1.3.0. The archive rolled from -to-v1.0.0 to -to-v1.1.0.
fresh() {
  rm -rf "$FAKE_TREES"
  local r
  for r in "$MB" "$HD" "$TG"; do
    put "$r" docs/changelog-archive.mdx $'archive docs\n'
  done
  put "$MB" VERSION $'1.2.3\n'
  put "$MB" CHANGELOG.md $'# Changelog\n\n## [1.2.3]\n- old\n'
  put "$MB" docs/changelog.mdx $'docs 1.2.3\n'
  put "$MB" package.json "$(manifest root 1.2.3 1.0.0)"
  put "$MB" packages/cli/package.json "$(manifest dorkos 1.2.3 1.0.0)"
  put "$MB" docs/api/openapi.json "$(api 1.2.3 '"/a": {}')"
  put "$MB" "$NOTES" "$(printf '0.133.0 Old\nnext Shipped\nnext Later\n' | notes)"
  put "$MB" changelog/unreleased/261130-a.md $'a\n'
  put "$MB" changelog/unreleased/261201-b.md $'b\n'
  put "$MB" changelog/archive/CHANGELOG-v0.1.0-to-v1.0.0.md $'old archive\n'

  put "$TG" VERSION $'1.3.0\n'
  put "$TG" CHANGELOG.md $'# Changelog\n\n## [1.3.0]\n- a\n\n## [1.2.3]\n- old\n'
  put "$TG" docs/changelog.mdx $'docs 1.3.0\n'
  put "$TG" package.json "$(manifest root 1.3.0 0.9.0)"
  put "$TG" packages/cli/package.json "$(manifest dorkos 1.3.0 0.9.0)"
  put "$TG" docs/api/openapi.json "$(api 1.3.0 '')"
  put "$TG" "$NOTES" "$(printf '0.133.0 Old\nnext Shipped\n' | notes)"
  put "$TG" changelog/archive/CHANGELOG-v0.1.0-to-v1.1.0.md $'rolled archive\n'

  put "$HD" VERSION $'1.3.0\n'
  cp "$FAKE_TREES/$TG/CHANGELOG.md" "$FAKE_TREES/$HD/CHANGELOG.md"
  put "$HD" docs/changelog.mdx $'docs 1.3.0\n'
  put "$HD" package.json "$(manifest root 1.3.0 1.0.0)"
  put "$HD" packages/cli/package.json "$(manifest dorkos 1.3.0 1.0.0)"
  put "$HD" docs/api/openapi.json "$(api 1.3.0 '"/a": {}')"
  put "$HD" "$NOTES" "$(printf '0.133.0 Old\n1.3.0 Shipped\nnext Later\n' | notes)"
  put "$HD" changelog/unreleased/261201-b.md $'b\n'
  put "$HD" changelog/archive/CHANGELOG-v0.1.0-to-v1.1.0.md $'rolled archive\n'

  FAKE_FILES=$(printf '%s\n' \
    $'modified\tVERSION\t' $'modified\tCHANGELOG.md\t' $'modified\tdocs/changelog.mdx\t' \
    $'modified\tpackage.json\t' $'modified\tpackages/cli/package.json\t' \
    $'modified\tdocs/api/openapi.json\t' "modified	$NOTES	" \
    $'removed\tchangelog/unreleased/261130-a.md\t' \
    $'renamed\tchangelog/archive/CHANGELOG-v0.1.0-to-v1.1.0.md\tchangelog/archive/CHANGELOG-v0.1.0-to-v1.0.0.md')
  export FAKE_FILES FAKE_AUTHOR='dorkos-merge-tail[bot]' FAKE_TYPE=Bot FAKE_HEAD_REPO=made-up/repo
  export FAKE_HEAD_REF=release-backmerge/v1.3.0 FAKE_HEAD_SHA=$HD FAKE_TAG_REF=$'tag\t'$AT
  export PR_BASE_REF=main PR_AUTHOR='dorkos-merge-tail[bot]' PR_AUTHOR_TYPE=Bot
  export PR_HEAD_REPO=made-up/repo PR_HEAD_REF=release-backmerge/v1.3.0 PR_HEAD_SHA=$HD
  unset FAKE_CHANGED FAKE_FAIL FAKE_NPM FAKE_COMMITS
  export MERGE_FREEZE=
}

out=""
rc=0
run() {
  : >"$GH_LOG"
  out=$("$SCRIPT" "$@" 2>&1)
  rc=$?
}
check() { # name, expected, actual
  if [ "$2" = "$3" ]; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    printf 'FAIL  %s\n        expected: %s\n        actual:   %s\n        output:   %s\n' \
      "$1" "$2" "$3" "$out" >&2
  fi
}
has() { grep -qF -- "$2" <<<"$1" && echo yes || echo no; }
refused() { # name, reason text
  check "$1: exit 1" 1 "$rc"
  check "$1: says why" yes "$(has "$out" "$2")"
}
add_file() { FAKE_FILES+=$'\n'"$1"; }

# --- accept ---
fresh
run pr 31
check 'the back-merge, proven, passes' 0 "$rc"
check 'it says what it proved' yes "$(has "$out" "is the merge-tail app's back-merge of v1.3.0")"
check 'it peels the annotated tag' yes "$(has "$(cat "$GH_LOG")" "git/tags/$AT")"
check 'it reads files at the tag commit' yes "$(has "$(cat "$GH_LOG")" "CHANGELOG.md?ref=$TG")"
check 'it asks npm for the branch version' yes "$(has "$(cat "$GH_LOG")" 'registry.npmjs.org/dorkos/1.3.0')"
check 'it makes no write call' no "$(grep -qE -- '-X|--method|-f |--field|--input' "$GH_LOG" && echo yes || echo no)"
check 'it never reads main (no rule 3 for the back-merge)' no "$(has "$(cat "$GH_LOG")" 'ref=main')"

fresh
FAKE_TAG_REF=$'commit\t'$TG run pr 31
check 'a lightweight tag is read as the commit' 0 "$rc"

fresh
FAKE_FILES=$(grep -v "$NOTES" <<<"$FAKE_FILES")
cp "$FAKE_TREES/$MB/$NOTES" "$FAKE_TREES/$HD/$NOTES"
run pr 31
check 'a back-merge with no notes to stamp passes' 0 "$rc"

fresh
FAKE_FILES=$(sed '/archive/d' <<<"$FAKE_FILES")
add_file $'removed\tchangelog/archive/CHANGELOG-v0.1.0-to-v1.0.0.md\t'
add_file $'added\tchangelog/archive/CHANGELOG-v0.1.0-to-v1.1.0.md\t'
run pr 31
check 'the archive roll as a delete and an add passes' 0 "$rc"

# --- (a) the author and the head ---
fresh
PR_AUTHOR=someone PR_AUTHOR_TYPE=User run pr 31
refused '(a) another author' 'its author is not dorkos-merge-tail[bot]'
fresh
PR_AUTHOR_TYPE=User run pr 31
refused '(a) a user named like the app' 'its author is not dorkos-merge-tail[bot]'
fresh
PR_HEAD_REF=release-backmerge/v1.3 run pr 31
refused '(a) a branch that is not release-backmerge/vX.Y.Z' 'head branch is not release-backmerge/vX.Y.Z'
fresh
PR_HEAD_REF=release-backmerge/v01.3.0 run pr 31
refused '(a) a leading zero in the branch version' 'head branch is not release-backmerge/vX.Y.Z'
fresh
PR_HEAD_REF=feature/release-backmerge/v1.3.0 run pr 31
refused '(a) a branch that only contains the shape' 'head branch is not release-backmerge/vX.Y.Z'
fresh
PR_HEAD_REPO=someone/repo run pr 31
refused '(a) a fork head' "another repository's branch"
fresh
PR_HEAD_REPO='' run pr 31
refused '(a) a head repository that is gone' "another repository's branch"
check '(a) refuses before reading a file' no "$(has "$(cat "$GH_LOG")" 'contents/')"

# --- (b) only release files ---
fresh
add_file $'modified\tapps/server/src/index.ts\t'
run pr 31
refused '(b) the right author and branch plus one extra file' 'apps/server/src/index.ts (modified), which is not a release file'
fresh
add_file $'added\tchangelog/unreleased/261201-c.md\t'
run pr 31
refused '(b) an added fragment' 'changelog/unreleased/261201-c.md (added), which is not a release file'
fresh
add_file $'modified\tchangelog/archive/CHANGELOG-v0.1.0-to-v1.0.0.md\t'
run pr 31
refused '(b) an archive edited in place' 'which is not a release file'
fresh
add_file $'renamed\tchangelog/archive/CHANGELOG-v0.1.0-to-v1.1.0.md\tscripts/x.sh'
run pr 31
refused '(b) a rename from outside the archive' 'not the changelog archive roll'
fresh
add_file $'modified\tblog/dorkos-1-3-0.mdx\t'
run pr 31
refused '(b) a blog post (not written by the release commit)' 'blog/dorkos-1-3-0.mdx (modified)'
fresh
put "$HD" package.json "$(manifest root 1.3.0 2.0.0)"
run pr 31
refused '(b) a manifest with a non-version field changed' 'package.json changes more than .version'
fresh
put "$HD" docs/api/openapi.json "$(api 1.3.0 '"/a": {}, "/b": {}')"
run pr 31
refused '(b) the API document with more than info.version' 'openapi.json changes more than .info.version'
fresh
put "$HD" docs/api/openapi.json "$(api 1.3.0 '"/a": {}' | sed 's/"DorkOS"/"DorkOS 2"/')"
run pr 31
refused '(b) the API document with another info field changed' 'openapi.json changes more than .info.version'
fresh
put "$HD" docs/api/openapi.json "$(api 1.3.0 '"/a": {}' | sed 's/^  "paths"/    "paths"/')"
run pr 31
refused '(b) the API document reformatted around the version' 'openapi.json changes more than its one "version": "1.2.3" line'
fresh
put "$HD" docs/api/openapi.json "$(api 1.3.0 '"/a": {}')"$'\n'
run pr 31
refused '(b) the API document that only gains a newline' 'openapi.json changes more than its version bytes'
fresh
put "$HD" docs/api/openapi.json "$(api 1.3.0 '"/a": {}' | tr -d '\n')"
run pr 31
refused '(b) the API document folded onto one line' 'changes more than its one "version": "1.2.3" line'
fresh
put "$HD" package.json '{"name": "root"} {"version": "1.3.0"}'
run pr 31
refused '(b) a manifest that is not one JSON object' 'is not one JSON object'
fresh
FAKE_CHANGED=12 run pr 31
refused '(b) GitHub lists fewer files than the PR changes' 'lists 9 of #31'"'"'s 12 changed files'

# The notes stamp.
fresh
put "$HD" "$NOTES" "$(printf '0.133.0 Old\n1.3.0 Shipped\n1.3.0 Later\n' | notes)"
run pr 31
refused '(b) a note stamped that the release did not ship' 'is not next at the tag'
fresh
put "$HD" "$NOTES" "$(printf '0.133.0 Old\n1.3.0 Shipped\nnext Later\n' | notes | sed 's/can: .x./can: '"'y'"'/')"
run pr 31
refused '(b) a notes change beyond the stamp' 'changes more than version'
fresh
put "$HD" "$NOTES" "$(printf '0.133.0 Old\n1.3.0 Shipped\nnext Later\n' | notes)"$'\n'
run pr 31
refused '(b) a notes file that only gains a newline' 'changes more than the stamped version lines'
fresh
put "$HD" "$NOTES" "$(printf '0.133.0 Old\n1.3.0 Shipped\nnext Later\n' | notes | sed "s/return { version: 'next' }/return { version: '1.3.0' }/")"
run pr 31
refused '(b) a version line outside the notes' 'changes more than version'
fresh
put "$HD" "$NOTES" "$(printf '0.133.0 Old\n1.3.0 Shipped\nnext Later\nnext Extra\n' | notes)"
run pr 31
refused '(b) a note added beside the stamp' 'the head has'
fresh
put "$HD" "$NOTES" "$(printf '0.133.0 Old\n1.3.0 Shipped\n' | notes)"
run pr 31
refused '(b) a note removed beside the stamp' 'the head has'
fresh
put "$HD" "$NOTES" "$(printf '0.133.0 Old\n1.3.0 Renamed\nnext Later\n' | notes)"
run pr 31
refused '(b) a stamped note renamed' 'changes more than version'
fresh
put "$HD" "$NOTES" "$(printf '0.133.0 Old\n1.3.0 Shipped\nnext Later\n' | notes | sed "s/version: '1.3.0'/version:  '1.3.0'/")"
run pr 31
refused '(b) a stamp that also changes spacing' 'changes more than version'
fresh
put "$HD" "$NOTES" "$(printf '0.133.0 Old\n1.2.0 Shipped\nnext Later\n' | notes)"
run pr 31
refused '(b) a note stamped with another version' 'changes more than version'

# --- (c) VERSION and npm ---
fresh
put "$HD" VERSION $'1.3.1\n'
run pr 31
refused '(c) VERSION different from the branch' 'VERSION at #31'"'"'s head is not 1.3.0'
fresh
FAKE_NPM=1.2.3 run pr 31
refused '(c) VERSION not on npm' 'dorkos@1.3.0 is not on npm'
fresh
put "$HD" package.json "$(manifest root 1.3.1 1.0.0)"
run pr 31
refused '(c) a manifest version that is not the branch version' "package.json's .version at the PR head is not 1.3.0"

# --- (d) against the tag's commit ---
fresh
put "$HD" CHANGELOG.md $'# Changelog\n\n## [1.3.0]\n- something else\n\n## [1.2.3]\n- old\n'
run pr 31
refused '(d) contents differ from the tag commit' "CHANGELOG.md at the PR head is not the file at tag v1.3.0's commit"
fresh
put "$HD" changelog/archive/CHANGELOG-v0.1.0-to-v1.1.0.md $'rolled archive, edited\n'
run pr 31
refused '(d) an archive that differs from the tag' 'CHANGELOG-v0.1.0-to-v1.1.0.md at the PR head is not the file'
fresh
put "$TG" changelog/unreleased/261130-a.md $'a\n'
run pr 31
refused '(d) a deleted fragment the tag still holds' 'which tag v1.3.0'"'"'s commit'
fresh
put "$TG" package.json "$(manifest root 1.2.9 0.9.0)"
run pr 31
refused '(d) a manifest whose version at the tag differs' "package.json's .version at tag v1.3.0's commit is not 1.3.0"
fresh
rm "$FAKE_TREES/$HD/docs/changelog.mdx"
ln -s ../CHANGELOG.md "$FAKE_TREES/$HD/docs/changelog.mdx"
run pr 31
refused '(d) a symlink in place of a release file' "GitHub calls it 'symlink'"
fresh
FAKE_TAG_REF='' run pr 31
refused '(d) no tag for the version' 'there is no tag v1.3.0'
fresh
FAKE_TAG_REF=$'blob\t'$TG run pr 31
refused '(d) a tag that names no commit' 'tag v1.3.0 does not name a commit'
fresh
PR_HEAD_SHA=$QH run pr 31
refused 'a head that moved after the event' 'head moved after this run started'

# --- an API read failure refuses, with its own reason (exit 2) ---
for f in files pull tag mergebase "contents:CHANGELOG.md@$TG" "contents:package.json@$MB" "contents:$NOTES@$HD"; do
  fresh
  FAKE_FAIL=$f run pr 31
  check "a failed read ($f) is exit 2" 2 "$rc"
done
fresh
FAKE_FAIL=pull run pr 31
check 'a failed pulls read names it' yes "$(has "$out" 'could not read #31 (pulls API)')"
fresh
FAKE_FAIL=mergebase run pr 31
check 'a failed merge-base read names it' yes "$(has "$out" 'merge base with main (compare API)')"
fresh
FAKE_FAIL="contents:CHANGELOG.md@$TG" run pr 31
check 'a failed contents read names the file and the ref' yes "$(has "$out" "could not read CHANGELOG.md at ${TG:0:12}")"
fresh
FAKE_NPM_CODE=503 run pr 31
check 'an npm outage is exit 2' 2 "$rc"
fresh
PR_BASE_REF='' run pr 31
check 'an unknown base is exit 2' 2 "$rc"

# --- a non-release PR is unaffected; a PR into release/v* is judged there ---
fresh
put main VERSION $'1.2.3\n'
FAKE_FILES=$'modified\tCHANGELOG.md\t\nmodified\tpackage.json\t' PR_AUTHOR=someone run pr 32
check 'a PR that does not change VERSION skips rule 2' 0 "$rc"
check 'and reads main for rule 3, not the PR' yes "$(has "$(cat "$GH_LOG")" 'contents/VERSION?ref=main')"
FAKE_FILES=$'modified\tsrc/a.ts\t' PR_AUTHOR=someone run pr 32
check 'an ordinary PR passes as before' 0 "$rc"
check 'it never reads pulls/<n>' no "$(has "$(cat "$GH_LOG")" 'repos/made-up/repo/pulls/32 ')"
fresh
PR_BASE_REF=release/v1.3.0 PR_AUTHOR=someone run pr 33
check 'a VERSION change into release/v* passes here' 0 "$rc"
check 'it says release-branch-contents judges it' yes "$(has "$out" 'release-branch-contents judges it')"

# --- the hand release: only while MERGE_FREEZE names it ---
fresh
PR_AUTHOR=dorian PR_AUTHOR_TYPE=User PR_HEAD_REF=release/v1.3.0 run pr 34
refused 'a hand release with no freeze' 'A release by hand needs MERGE_FREEZE to name it'
fresh
MERGE_FREEZE='34 release v1.3.0' PR_AUTHOR=dorian PR_AUTHOR_TYPE=User PR_HEAD_REF=release/v1.3.0 run pr 34
check 'a hand release MERGE_FREEZE names passes' 0 "$rc"
check 'it says it is the hand path' yes "$(has "$out" 'as a hand release, and MERGE_FREEZE names it')"
fresh
MERGE_FREEZE='31 release v1.3.0' FAKE_NPM=1.2.3 run pr 31
refused 'a back-merge that fails the proof is not let through by the freeze' 'dorkos@1.3.0 is not on npm'

# Security's conditions on the transitional path (#4966): MERGE_FREEZE is the
# repository variable only, each pass leaves a notice and a summary line naming
# the PR (not the freeze text), and nothing but a freeze naming this PR passes.
qrun() { # group mode: the facts come from pulls/<n>, not the event
  PR_BASE_REF='' PR_AUTHOR='' PR_AUTHOR_TYPE='' PR_HEAD_REPO='' PR_HEAD_REF='' PR_HEAD_SHA='' \
    run group 31 "$GB" "$QH"
}
hand() { PR_AUTHOR=dorian PR_AUTHOR_TYPE=User PR_HEAD_REF=release/v1.3.0 "$@"; }
fresh
: >"$tmp/summary"
MERGE_FREEZE='34 secret-reason' GITHUB_STEP_SUMMARY="$tmp/summary" hand run pr 34
check 'the hand path prints a notice naming the PR' yes \
  "$(has "$out" '::notice title=release-window::#34 passed rule 2 as a hand release under MERGE_FREEZE.')"
check 'and writes a job summary line naming the PR' yes \
  "$(has "$(cat "$tmp/summary")" '- release-window: #34 passed rule 2 as a hand release under MERGE_FREEZE.')"
check 'the record leaves out the freeze text' no \
  "$(grep -F secret-reason <<<"$(grep -F '::notice' <<<"$out")$(cat "$tmp/summary")" >/dev/null && echo yes || echo no)"
fresh
MERGE_FREEZE='35 release v1.3.0' hand run pr 34
refused 'a freeze naming another PR passes nothing here' 'only #35 may merge'
check 'and leaves no record' no "$(has "$out" '::notice')"
fresh
unset MERGE_FREEZE
hand run pr 34
refused 'an unset MERGE_FREEZE passes no hand release' 'needs MERGE_FREEZE to name it'
fresh
MERGE_FREEZE='   ' hand run pr 34
refused 'a blank MERGE_FREEZE passes no hand release' 'needs MERGE_FREEZE to name it'
fresh
MERGE_FREEZE='- release v1.3.0' hand run pr 34
refused 'the freeze-everything form passes no hand release' 'only nothing may merge'
check 'and leaves no record' no "$(has "$out" '::notice')"
fresh
put "$GB" VERSION $'1.2.3\n'
FAKE_AUTHOR=dorian FAKE_TYPE=User FAKE_HEAD_REF=release/v1.3.0 MERGE_FREEZE='31 release' qrun
check 'the queue takes a hand release MERGE_FREEZE names, with a notice' yes \
  "$(has "$out" '::notice title=release-window::#31 passed rule 2')"
check 'and it still checks the group is alone' yes "$(has "$(cat "$GH_LOG")" "compare/$GB...$QH")"

# --- the queue ---
fresh
put "$GB" VERSION $'1.2.3\n'
FAKE_COMMITS=1 qrun
check 'a VERSION-changing group of one, proven, passes' 0 "$rc"
check 'it proves the PR in the queue too' yes "$(has "$(cat "$GH_LOG")" "CHANGELOG.md?ref=$TG")"
check 'it checks the group is alone' yes "$(has "$(cat "$GH_LOG")" "compare/$GB...$QH")"
fresh
put "$GB" VERSION $'1.2.3\n'
FAKE_COMMITS=2 qrun
refused 'a VERSION-changing group of more than one' 'must go into the queue alone, and its group holds 2 commits'
fresh
put "$GB" VERSION $'1.2.3\n'
FAKE_AUTHOR=someone FAKE_TYPE=User qrun
refused 'the queue reads the author from pulls/<n>' 'its author is not dorkos-merge-tail[bot]'
fresh
put "$GB" VERSION $'1.2.3\n'
add_file $'modified\tsrc/a.ts\t'
qrun
refused 'the queue applies (b)' 'src/a.ts (modified), which is not a release file'
fresh
put "$GB" VERSION $'1.2.2\n'
qrun
refused 'a back-merge whose group base is not on npm' 'the previous release, dorkos@1.2.2, is not on npm yet'
fresh
FAKE_FAIL=pull qrun
check 'the queue fails closed on a pulls read' 2 "$rc"

echo "release-window back-merge fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
