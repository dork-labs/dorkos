#!/usr/bin/env bash
# Fixture suite for how scripts/release-window-check.sh decides that a PR
# changes VERSION (Security's M1 on #4966): VERSION's blob, never the file
# list, in each mode; and in the queue the named PR's own diff, only while main's
# merge queue groups ALLGREEN, bound to the commit the group took for it. Rule
# 2's proof itself is scripts/test-release-window-backmerge.sh; both share
# scripts/release/release-window-fixtures.sh.
#
#   bash scripts/test-release-window-queue.sh
# shellcheck disable=SC2154 # pass, fail, out, rc and tmp are set by the fixtures
set -uo pipefail

# shellcheck source=release/release-window-fixtures.sh
. "$(dirname "${BASH_SOURCE[0]}")/release/release-window-fixtures.sh"

# --- M1 (Security): the VERSION blob decides, never the file list ---
go() { if [ "$m" = pr ]; then run pr 31; else qrun; fi; }
same_version() { cp "$FAKE_TREES/$MB/VERSION" "$FAKE_TREES/$HD/VERSION" && cp "$FAKE_TREES/$GB/VERSION" "$FAKE_TREES/$QH/VERSION"; }
for m in pr group; do
  fresh
  FAKE_FILES=$(grep -v $'\tVERSION\t' <<<"$FAKE_FILES") FAKE_CHANGED=3001 go
  refused "$m: more than 3000 files, VERSION missing from the list" 'GitHub lists 8 of #31'"'"'s 3001 changed files'
  fresh
  FAKE_FILES=$(grep -v $'\tVERSION\t' <<<"$FAKE_FILES") go
  refused "$m: a full list that does not name a changed VERSION" 'its files does not name it'
  fresh
  FAKE_FILES=$(sed $'s/^modified\tVERSION/removed\tVERSION/' <<<"$FAKE_FILES")
  rm "$FAKE_TREES/$HD/VERSION" "$FAKE_TREES/$QH/VERSION"
  go
  refused "$m: VERSION removed is a change to VERSION" 'VERSION (removed), which is not a release file'
  fresh
  rm "$FAKE_TREES/$HD/VERSION" "$FAKE_TREES/$QH/VERSION"
  ln -s CHANGELOG.md "$FAKE_TREES/$HD/VERSION" && ln -s CHANGELOG.md "$FAKE_TREES/$QH/VERSION"
  go
  refused "$m: a VERSION that is not a regular file" "VERSION at ${HD:0:12} is not a regular file (its tree entry is '120000 blob"
  for at in base head; do
    fresh
    case $m:$at in pr:base) r=$MB ;; pr:head) r=$HD ;; group:base) r=$GB ;; group:head) r=$QH ;; esac
    FAKE_FAIL="tree:$r" go
    check "$m: a failed read of VERSION's blob at the $at is exit 2" 2 "$rc"
    check "$m: and names it" yes "$(has "$out" "could not read the git tree for VERSION at ${r:0:12}")"
  done
  fresh
  put main VERSION $'1.2.3\n'
  same_version
  export FAKE_AUTHOR=someone FAKE_TYPE=User PR_AUTHOR=someone PR_AUTHOR_TYPE=User FAKE_CHANGED=3500 FAKE_COMMITS=40
  go
  check "$m: a large ordinary change, its list cut short, passes while VERSION's blob is the same" 0 "$rc"
  check "$m: and reads no file list" no "$(has "$(cat "$GH_LOG")" 'pulls/31/files')"
  FAKE_FILES=$'modified\tVERSION\t' go
  check "$m: a list naming VERSION is not a release while its blob is the same" 0 "$rc"
done
fresh
FAKE_CHANGED=3500 FAKE_COMMITS=40 qrun
refused 'a large group that changes VERSION, its list cut short' 'GitHub lists 9 of #31'"'"'s 3500 changed files'

# --- the queue judges the named PR's own diff (Security, M1 follow-up) ---
XB=9999999999999999999999999999999999999999 # the back-merge's group head, ahead of #31
behind() { # #31 is an ordinary PR built on the back-merge's commit in the queue
  fresh
  rm -rf "${FAKE_TREES:?}/$QH" "${FAKE_TREES:?}/$HD"
  put "$HD" VERSION $'1.2.3\n' && put "$XB" VERSION $'1.3.0\n' && put "$QH" VERSION $'1.3.0\n'
  export FAKE_FILES=$'modified\tsrc/a.ts\t' FAKE_AUTHOR=someone FAKE_TYPE=User FAKE_COMMITS=2 FAKE_PARENT=$XB
  export FAKE_HEAD_REF=feature/x
}
behind
qrun
check 'an ordinary PR queued behind a back-merge passes' 0 "$rc"
check 'it reads VERSION'"'"'s tree entry at the group head' yes "$(has "$(cat "$GH_LOG")" "git/trees/$QH ")"
check 'and asks npm nothing' no "$(has "$(cat "$GH_LOG")" 'registry.npmjs.org')"
behind
FAKE_NPM=1.2.3 qrun
check 'an ordinary PR behind a release not yet on npm passes (releases never hold main)' 0 "$rc"
behind
FAKE_NPM=1.2.3 MERGE_FREEZE='- incident' qrun
refused 'a freeze still stops an ordinary queue entry' 'only nothing may merge'
fresh
FAKE_COMMITS=2 qrun
refused 'a PR that itself changes VERSION must still be alone' '#31 changes VERSION: a release must go into the queue alone, and its group holds 2 commits'
fresh
FAKE_COMMITS=1 FAKE_FAIL="tree:$TG" qrun
check 'a PR that itself changes VERSION gets the full proof in the queue' 2 "$rc"
fresh
FAKE_GROUPING=HEADGREEN qrun
refused 'a HEADGREEN queue is refused' "groups 'HEADGREEN', not ALLGREEN"
fresh
FAKE_GROUPING='' qrun
refused 'no merge queue rule on main is refused' "groups 'nothing', not ALLGREEN"
fresh
FAKE_FAIL=rules qrun
check 'an unreadable merge queue rule is exit 2' 2 "$rc"
check 'and says so' yes "$(has "$out" "could not read main's merge queue rule")"
fresh
FAKE_PARENTS=2 qrun
refused 'a group head with two parents' "is not #31's squash commit"
fresh
FAKE_TITLE='other (#32)' qrun
refused 'a group head that is another PR'"'"'s squash' "is not #31's squash commit"
fresh
FAKE_FAIL=commit qrun
check 'an unreadable group head is exit 2' 2 "$rc"
fresh
put "$HD" VERSION $'1.2.3\n'
qrun
refused 'head moved: the group took a VERSION change the PR head does not have' "#31's head moved"
behind
put "$QH" VERSION $'1.4.0\n'
FAKE_PARENT=$GB qrun
refused 'head moved: the PR head keeps VERSION and the group changes it' "#31's head moved"
fresh
put "$QH" CHANGELOG.md $'# Changelog\n\n## [1.3.0]\n- moved\n'
qrun
refused 'head moved: a release file the group took is not the one proven' "the merge group's CHANGELOG.md is not the one proven"
fresh
put "$QH" changelog/unreleased/261130-a.md $'a\n'
qrun
refused 'head moved: the group keeps a file the PR head removes' "the merge group's changelog/unreleased/261130-a.md is not the one proven"
fresh
put "$QH" changelog/archive/CHANGELOG-v0.1.0-to-v1.0.0.md $'old archive\n'
qrun
refused 'head moved: the group keeps the archive the PR head renames' 'still holds changelog/archive/CHANGELOG-v0.1.0-to-v1.0.0.md'


# The group's squash: whole files as proven at the PR head; the manifests, the
# API document and the notes only their version change against its parent.
bumped() { # main took a dependency bump, an API path and a note after #31's merge base
  fresh
  put "$GB" package.json "$(manifest root 1.2.3 2.0.0)"
  put "$QH" package.json "$(manifest root 1.3.0 2.0.0)"
  put "$GB" docs/api/openapi.json "$(api 1.2.3 '"/a": {}, "/b": {}')"
  put "$QH" docs/api/openapi.json "$(api 1.3.0 '"/a": {}, "/b": {}')"
  put "$GB" "$NOTES" "$(printf '0.133.0 Old\nnext Shipped\nnext Later\nnext Newer\n' | notes)"
  put "$QH" "$NOTES" "$(printf '0.133.0 Old\n1.3.0 Shipped\nnext Later\nnext Newer\n' | notes)"
}
bumped
qrun
check 'a back-merge passes the queue after main bumped a manifest, the API and the notes' 0 "$rc"
check 'it reads the manifest at the group head'"'"'s parent' yes "$(has "$(cat "$GH_LOG")" "git/trees/$GB ")"
bumped
put "$QH" package.json "$(manifest root 1.3.0 3.0.0)"
qrun
refused 'the group changes a manifest beyond .version' 'package.json changes more than .version'
bumped
put "$QH" package.json "$(manifest root 1.3.1 2.0.0)"
qrun
refused 'the group stamps a manifest with another version' "package.json's .version at the merge group's head is not 1.3.0"
bumped
put "$QH" docs/api/openapi.json "$(api 1.3.0 '"/a": {}, "/b": {}' | sed 's/"DorkOS"/"DorkOS 2"/')"
qrun
refused 'the group changes another field of the API document' 'openapi.json changes more than .info.version'
bumped
put "$QH" docs/api/openapi.json "$(api 1.3.0 '"/a": {}, "/b": {}')"$'\n'
qrun
refused 'the group adds bytes beside the API version' 'openapi.json changes more than its version bytes'
bumped
put "$QH" "$NOTES" "$(printf '0.133.0 Old\n1.3.0 Shipped\nnext Later\n1.3.0 Newer\n' | notes)"
qrun
refused 'the group stamps a note the release did not ship' 'is not next at the tag'
bumped
put "$QH" "$NOTES" "$(printf '0.133.0 Old\n1.3.0 Shipped\nnext Later\nnext Newer\n' | notes | sed 's/can: .x./can: '"'y'"'/')"
qrun
refused 'the group changes a note beyond its stamp' 'changes more than version'
bumped
put "$QH" docs/changelog.mdx $'docs 1.3.0, edited\n'
qrun
refused 'a whole release file still matches the proven PR head exactly' "the merge group's docs/changelog.mdx is not the one proven"


# --- VERSION's tree entry, not the contents API (Security, after #4977) ---
NB=7777777777777777777777777777777777777777 # a commit GitHub does not have
linked() { # an ordinary PR whose VERSION is a link whose text is the current version
  fresh
  export FAKE_FILES=$'modified\tsrc/a.ts\t' FAKE_AUTHOR=someone FAKE_TYPE=User PR_AUTHOR=someone PR_AUTHOR_TYPE=User
  put main VERSION '1.2.3'
  local r
  for r in "$MB" "$GB"; do put "$r" VERSION '1.2.3'; done
  for r in "$HD" "$QH"; do
    rm "$FAKE_TREES/$r/VERSION" && put "$r" 1.2.3 $'1.2.0\n' && ln -s 1.2.3 "$FAKE_TREES/$r/VERSION"
  done
}
for m in pr group; do
  linked
  check "$m: the contents API calls the link a file with today's VERSION blob" yes "$(has \
    "$("$GH" api -H 'Accept: application/vnd.github.object+json' "repos/made-up/repo/contents/VERSION?ref=$HD")" \
    "file	$(printf '1.2.3' | git hash-object --stdin)")"
  go
  refused "$m: a VERSION link whose text is the current version" "VERSION at ${HD:0:12} is not a regular file (its tree entry is '120000 blob"
  fresh
  export FAKE_FILES=$'modified\tsrc/a.ts\t' FAKE_AUTHOR=someone FAKE_TYPE=User PR_AUTHOR=someone PR_AUTHOR_TYPE=User
  put main VERSION $'1.2.3\n'
  same_version
  chmod +x "$FAKE_TREES/$HD/VERSION" "$FAKE_TREES/$QH/VERSION"
  go
  refused "$m: VERSION made executable is a change to VERSION" 'its author is not dorkos-merge-tail[bot]'
  fresh
  if [ "$m" = pr ]; then PR_HEAD_SHA=$NB go; else FAKE_HEAD_SHA=$NB go; fi
  check "$m: a commit GitHub does not have is exit 2" 2 "$rc"
  check "$m: and names it" yes "$(has "$out" "could not read the git tree for VERSION at ${NB:0:12}")"
done
for m in pr group; do # S-c: a submodule VERSION (tree mode 160000)
  fresh
  for r in "$HD" "$QH"; do
    rm "$FAKE_TREES/$r/VERSION" && mkdir "$FAKE_TREES/$r/VERSION" && printf '%s' "$NB" >"$FAKE_TREES/$r/VERSION/.submodule"
  done
  go
  refused "$m: a submodule VERSION" "VERSION at ${HD:0:12} is not a regular file (its tree entry is '160000 commit"
done
fresh
mv "$FAKE_TREES/$HD/docs" "$FAKE_TREES/$HD/docs-real" && ln -s docs-real "$FAKE_TREES/$HD/docs"
run pr 31
check 'a release file under a linked folder is exit 2 (GitHub answers 422)' 2 "$rc"
check 'and names it' yes "$(has "$out" "could not read the git tree for docs/changelog.mdx at ${HD:0:12}")"
fresh
FAKE_NO_FILES=1 qrun
check 'a group head commit read with no files array is exit 2' 2 "$rc"
check 'and says so' yes "$(has "$out" "could not read the files of the merge group's head")"
fresh
put main 1.2.3 $'1.2.3\n' && ln -s 1.2.3 "$FAKE_TREES/main/VERSION"
cp "$FAKE_TREES/$MB/VERSION" "$FAKE_TREES/$HD/VERSION"
FAKE_FILES=$'modified\tsrc/a.ts\t' PR_AUTHOR=someone PR_AUTHOR_TYPE=User run pr 32
check 'an ordinary PR does not read VERSION at main (no rule 3)' 0 "$rc"
check 'and reads no git/trees/main' no "$(has "$(cat "$GH_LOG")" 'git/trees/main')"
fresh
rm -rf "${FAKE_TREES:?}/$TG"
FAKE_FILES=$'removed\tchangelog/unreleased/261130-a.md\t\n'"$FAKE_FILES" run pr 31
check 'a missing commit is no absent folder' 2 "$rc"
check 'and names the file read' yes "$(has "$out" "could not read the git tree for changelog/unreleased/261130-a.md at ${TG:0:12}")"

# S2: on a back-merge the group's squash changes only the PR's listed files.
fresh
FAKE_GROUP_FILES="$FAKE_FILES"$'\nmodified\tsrc/a.ts\t' qrun
refused 'the group changes a file the back-merge does not list' "#31's merge group changes src/a.ts, which #31 does not list"
fresh
FAKE_GROUP_FILES=$(for i in $(seq 300); do printf 'modified\tf%s\t\n' "$i"; done) qrun
refused 'a group file list that may be cut short' 'changes 300 or more files'
# S4: the base ref's shape before the compare URL.
for b in '../main' 'main..x' 'main?x=1' 'ma in'; do
  fresh
  PR_BASE_REF=$b run pr 31
  refused "a base ref like '$b'" 'base branch name is not one this check reads'
done

echo "release-window queue fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
