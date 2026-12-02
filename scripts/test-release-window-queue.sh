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
  refused "$m: a VERSION that is not a regular file" "is not a regular file (GitHub calls it 'symlink')"
  for at in base head; do
    fresh
    case $m:$at in pr:base) r=$MB ;; pr:head) r=$HD ;; group:base) r=$GB ;; group:head) r=$QH ;; esac
    FAKE_FAIL="contents:VERSION@$r" go
    check "$m: a failed read of VERSION's blob at the $at is exit 2" 2 "$rc"
    check "$m: and names it" yes "$(has "$out" "could not read VERSION's blob at ${r:0:12}")"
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
check 'an ordinary PR queued behind a back-merge passes on rule 3' 0 "$rc"
check 'it reads VERSION at the group head for rule 3' yes "$(has "$(cat "$GH_LOG")" "contents/VERSION?ref=$QH -H Accept: application/vnd.github.raw")"
behind
FAKE_NPM=1.2.3 qrun
refused 'an ordinary PR behind a back-merge not yet on npm' 'this merge group would land on 1.3.0'
fresh
FAKE_COMMITS=2 qrun
refused 'a PR that itself changes VERSION must still be alone' '#31 changes VERSION: a release must go into the queue alone, and its group holds 2 commits'
fresh
FAKE_COMMITS=1 FAKE_FAIL="contents:CHANGELOG.md@$TG" qrun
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
check 'it reads the manifest at the group head'"'"'s parent' yes "$(has "$(cat "$GH_LOG")" "package.json?ref=$GB")"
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

echo "release-window queue fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
