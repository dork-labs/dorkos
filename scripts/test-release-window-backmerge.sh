#!/usr/bin/env bash
# Fixture suite for rule 2 of scripts/release-window-check.sh: a PR into main
# that changes VERSION passes only as the merge-tail app's back-merge, proven
# against tag vX.Y.Z's commit (Security, DOR-5098 Q9), or as a hand release
# RELEASE_HAND_PR names at its exact head that changes only release files.
# MERGE_FREEZE lets no release through. A stubbed `gh` serves three trees (the
# merge base, the PR head and the tag's commit) from files, and a stubbed `curl` answers npm, so
# nothing reaches GitHub or npm (scripts/release/release-window-fixtures.sh,
# shared with scripts/test-release-window-queue.sh). Needs bash, git, jq, awk.
#
#   bash scripts/test-release-window-backmerge.sh
# shellcheck disable=SC2154 # pass, fail, out, rc and tmp are set by the fixtures
set -uo pipefail

# shellcheck source=release/release-window-fixtures.sh
. "$(dirname "${BASH_SOURCE[0]}")/release/release-window-fixtures.sh"

# --- accept ---
fresh
run pr 31
check 'the back-merge, proven, passes' 0 "$rc"
check 'it says what it proved' yes "$(has "$out" "is the merge-tail app's back-merge of v1.3.0")"
check 'it peels the annotated tag' yes "$(has "$(cat "$GH_LOG")" "git/tags/$AT")"
check 'it reads files at the tag commit' yes "$(has "$(cat "$GH_LOG")" "git/trees/$TG")"
check 'it reads each file'"'"'s bytes as its tree entry'"'"'s blob' yes "$(has "$(cat "$GH_LOG")" "git/blobs/")"
check 'it reads nothing through the contents API' no "$(has "$(cat "$GH_LOG")" 'contents/')"
check 'it asks npm for the branch version' yes "$(has "$(cat "$GH_LOG")" 'registry.npmjs.org/dorkos/1.3.0')"
check 'it makes no write call' no "$(grep -qE -- '-X|--method|-f |--field|--input' "$GH_LOG" && echo yes || echo no)"
check 'it never reads main' no "$(has "$(cat "$GH_LOG")" 'git/trees/main')"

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
check '(a) refuses having read only VERSION'"'"'s tree entry' no \
  "$(grep -E 'contents/|git/blobs/|%3A' "$GH_LOG" >/dev/null && echo yes || echo no)"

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
refused '(d) a symlink in place of a release file' "is not a regular file (its tree entry is '120000 blob"
fresh
mv "$FAKE_TREES/$HD/package.json" "$FAKE_TREES/$HD/root.json" && ln -s root.json "$FAKE_TREES/$HD/package.json"
run pr 31
refused '(b) a manifest read through a link' "package.json at ${HD:0:12} is not a regular file (its tree entry is '120000 blob"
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
for f in files pull tag mergebase blob "tree:$TG" "tree:$MB" "tree:$HD:${NOTES%/*}"; do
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
FAKE_FAIL="tree:$TG" run pr 31
check 'a failed tree read names the file and the ref' yes "$(has "$out" "could not read the git tree for VERSION at ${TG:0:12}")"
fresh
FAKE_FAIL=blob run pr 31
check 'a failed blob read names it' yes "$(has "$out" "(git/blobs API)")"
fresh
FAKE_NPM_CODE=503 run pr 31
check 'an npm outage is exit 2' 2 "$rc"
fresh
PR_BASE_REF='' run pr 31
check 'an unknown base is exit 2' 2 "$rc"

# --- a non-release PR is unaffected; a PR into release/v* is judged there ---
fresh
put main VERSION $'1.2.3\n'
put "$HD" VERSION $'1.2.3\n'
FAKE_FILES=$'modified\tCHANGELOG.md\t\nmodified\tpackage.json\t' PR_AUTHOR=someone run pr 32
check 'a PR that does not change VERSION skips rule 2' 0 "$rc"
check 'and reads neither main nor npm' nono \
  "$(has "$(cat "$GH_LOG")" 'git/trees/main ')$(has "$(cat "$GH_LOG")" 'registry.npmjs.org')"
FAKE_FILES=$'modified\tsrc/a.ts\t' PR_AUTHOR=someone run pr 32
check 'an ordinary PR passes as before' 0 "$rc"
check 'it reads VERSION'"'"'s tree entry at the merge base' yes "$(has "$(cat "$GH_LOG")" "git/trees/$MB ")"
check 'and at the head' yes "$(has "$(cat "$GH_LOG")" "git/trees/$HD ")"
check 'it reads neither pulls/<n> nor its files' no "$(has "$(cat "$GH_LOG")" 'repos/made-up/repo/pulls/32')"

fresh
PR_BASE_REF=release/v1.3.0 PR_AUTHOR=someone run pr 33
check 'a VERSION change into release/v* passes here' 0 "$rc"
check 'it reads the merge base with release/v*' yes "$(has "$(cat "$GH_LOG")" "compare/release/v1.3.0...$HD")"
check 'it says release-branch-contents judges it' yes "$(has "$out" 'release-branch-contents judges it')"

# --- the hand release: only while RELEASE_HAND_PR names it at its head ---
# Security's conditions (#4966, Dec 8): the repository variable only, exactly
# "<pr>@<head sha>"; only release files by name and status; each pass leaves a
# notice and a summary line; MERGE_FREEZE passes no release.
hand() { PR_AUTHOR=dorian PR_AUTHOR_TYPE=User PR_HEAD_REF=release-commit/v1.3.0 FAKE_AUTHOR=dorian FAKE_TYPE=User FAKE_HEAD_REF=release-commit/v1.3.0 "$@"; }
fresh
hand run pr 34
refused 'a hand release with no RELEASE_HAND_PR' "needs RELEASE_HAND_PR to be '34@<its head sha>'"
fresh
: >"$tmp/summary"
RELEASE_HAND_PR="34@$HD" GITHUB_STEP_SUMMARY="$tmp/summary" hand run pr 34
check 'a hand release RELEASE_HAND_PR names at its head passes' 0 "$rc"
check 'it prints a notice naming the PR and head' yes \
  "$(has "$out" '::notice title=release-window::#34 passed rule 2 as a hand release RELEASE_HAND_PR names at bbbbbbbbbbbb.')"
check 'and writes a job summary line' yes \
  "$(has "$(cat "$tmp/summary")" '- release-window: #34 passed rule 2 as a hand release RELEASE_HAND_PR names at bbbbbbbbbbbb.')"
check 'it asks npm nothing and reads no tag' nono \
  "$(has "$(cat "$GH_LOG")" 'registry.npmjs.org')$(has "$(cat "$GH_LOG")" 'git/ref/tags')"
check 'it makes no write call' no "$(grep -qE -- '-X|--method|-f |--field|--input' "$GH_LOG" && echo yes || echo no)"
fresh
add_file $'modified\tapps/server/src/a.ts\t'
RELEASE_HAND_PR="34@$HD" hand run pr 34
refused 'a named hand release that changes code' 'changes apps/server/src/a.ts (modified), which is not a release file'
check 'and leaves no notice' no "$(has "$out" '::notice')"
fresh
add_file $'added\tchangelog/unreleased/261208-000000-new.md\t'
RELEASE_HAND_PR="34@$HD" hand run pr 34
refused 'a named hand release that adds a fragment' 'which is not a release file'
fresh
RELEASE_HAND_PR="34@$MB" hand run pr 34
refused 'RELEASE_HAND_PR naming an older head' "needs RELEASE_HAND_PR to be '34@<its head sha>'"
fresh
RELEASE_HAND_PR="34@$HD" PR_HEAD_REPO=someone/fork hand run pr 34
refused 'a named hand release from a fork' "a hand release's head is in made-up/repo"
fresh
: >"$tmp/summary"
MERGE_FREEZE='34 release v1.3.0' GITHUB_STEP_SUMMARY="$tmp/summary" hand run pr 34
refused 'a hand release MERGE_FREEZE names' 'needs RELEASE_HAND_PR'
check 'and leaves no notice' no "$(has "$out" '::notice')"
check 'and no job summary line' no "$(grep -q . "$tmp/summary" && echo yes || echo no)"
fresh
MERGE_FREEZE='31 release v1.3.0' FAKE_NPM=1.2.3 run pr 31
refused 'a back-merge that fails the proof is not let through by the freeze' 'dorkos@1.3.0 is not on npm'
fresh
RELEASE_HAND_PR="31@$HD" FAKE_NPM=1.2.3 run pr 31
refused 'nor by RELEASE_HAND_PR (the merge-tail app is always proven)' 'dorkos@1.3.0 is not on npm'
fresh
MERGE_FREEZE='35 release v1.3.0' RELEASE_HAND_PR="34@$HD" hand run pr 34
refused 'a freeze naming another PR stops a named hand release first' 'only #35 may merge'
fresh
MERGE_FREEZE='- incident' run pr 31
refused 'the freeze-everything form stops the back-merge too' 'only nothing may merge'
fresh
put "$GB" VERSION $'1.2.3\n'
FAKE_AUTHOR=dorian FAKE_TYPE=User FAKE_HEAD_REF=release-commit/v1.3.0 RELEASE_HAND_PR="31@$HD" qrun
check 'the queue takes a hand release RELEASE_HAND_PR names, with a notice' yes \
  "$(has "$out" '::notice title=release-window::#31 passed rule 2')"
check 'and it still checks the group is alone' yes "$(has "$(cat "$GH_LOG")" "compare/$GB...$QH")"
fresh
put "$GB" VERSION $'1.2.3\n'
FAKE_GROUP_FILES="$FAKE_FILES"$'\nmodified\tapps/server/src/a.ts\t' \
  FAKE_AUTHOR=dorian FAKE_TYPE=User FAKE_HEAD_REF=release-commit/v1.3.0 RELEASE_HAND_PR="31@$HD" qrun
refused 'the queue refuses a named hand release whose group squash carries an unlisted file' \
  'changes apps/server/src/a.ts, which #31 does not list'
check 'with no notice' no "$(has "$out" '::notice')"
fresh
put "$GB" VERSION $'1.2.3\n'
FAKE_AUTHOR=dorian FAKE_TYPE=User FAKE_HEAD_REF=release-commit/v1.3.0 MERGE_FREEZE='31 release' qrun
refused 'the queue refuses a hand release MERGE_FREEZE names' 'needs RELEASE_HAND_PR'
check 'with no notice' no "$(has "$out" '::notice')"

# --- the queue ---
fresh
put "$GB" VERSION $'1.2.3\n'
FAKE_COMMITS=1 qrun
check 'a VERSION-changing group of one, proven, passes' 0 "$rc"
check 'it proves the PR in the queue too' yes "$(has "$(cat "$GH_LOG")" "git/trees/$TG")"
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

# --- backmerge: pr-gates' proof that a PR at a head is the app's back-merge ---
# The facts come from pulls/<n> only (FAKE_*), never the event's PR_* env.
brun() { PR_AUTHOR='' PR_AUTHOR_TYPE='' PR_HEAD_REPO='' PR_HEAD_REF='' PR_HEAD_SHA='' PR_BASE_REF='' run backmerge 31 "${1:-$HD}"; }
last_line() { tail -n 1 <<<"$out"; }
fresh
brun
check 'backmerge: the app'"'"'s proven back-merge passes' 0 "$rc"
check 'backmerge: its last line names the version, PR and head' "backmerge v1.3.0 pr=31 head=$HD" "$(last_line)"
check 'backmerge: it proves the files against the tag' yes "$(has "$(cat "$GH_LOG")" "git/trees/$TG")"
check 'backmerge: it asks npm' yes "$(has "$(cat "$GH_LOG")" 'registry.npmjs.org/dorkos/1.3.0')"
check 'backmerge: it makes no write call' no "$(grep -qE -- '-X|--method|-f |--field|--input' "$GH_LOG" && echo yes || echo no)"
fresh
FAKE_AUTHOR=someone FAKE_TYPE=User PR_AUTHOR='dorkos-merge-tail[bot]' PR_AUTHOR_TYPE=Bot \
  run backmerge 31 "$HD"
refused 'backmerge: a person'"'"'s PR on the release-backmerge branch' "author is not dorkos-merge-tail[bot]"
check 'backmerge: ... and it never gets to the tag' no "$(has "$(cat "$GH_LOG")" 'git/ref/tags')"
fresh
FAKE_TYPE=User brun
refused 'backmerge: a user named like the app' "author is not dorkos-merge-tail[bot]"
fresh
add_file $'modified\tapps/server/src/index.ts\t'
brun
refused 'backmerge: the app'"'"'s PR with one extra non-release file' 'apps/server/src/index.ts (modified), which is not a release file'
check 'backmerge: ... prints no proof line' no "$(has "$out" 'backmerge v')"
fresh
FAKE_HEAD_REPO=someone/fork brun
refused 'backmerge: a fork' "another repository's branch"
fresh
FAKE_HEAD_REPO='' brun
check 'backmerge: a head repository that is gone fails closed' 2 "$rc"
check 'backmerge: ... with no proof line' no "$(has "$out" 'backmerge v')"
fresh
FAKE_HEAD_REF=feat/x brun
check 'backmerge: not a back-merge branch: exit 1' 1 "$rc"
check 'backmerge: ... quietly' '' "$out"
check 'backmerge: ... after one read' 1 "$(grep -c . "$GH_LOG")"
fresh
brun "$QH"
refused 'backmerge: a head that moved' 'head is now bbbbbbbbbb, not ffffffffff'
fresh
FAKE_HEAD_SHA_AGAIN=$QH brun
refused 'backmerge: a head that moves while its files are read (force-push)' 'head moved while this check read it'
check 'backmerge: ... prints no proof line' no "$(has "$out" 'backmerge v')"
fresh
FAKE_PR_STATE=closed brun
refused 'backmerge: a closed PR' '#31 is not open'
fresh
FAKE_BASE_REF=release/v1.3.0 brun
refused 'backmerge: a PR into another branch' '#31 is not into main'
fresh
put "$HD" VERSION $'1.2.3\n'
brun
refused 'backmerge: a back-merge branch that does not change VERSION' 'does not change VERSION'
fresh
FAKE_NPM=1.2.3 brun
refused 'backmerge: a version not on npm' 'dorkos@1.3.0 is not on npm'
fresh
put "$HD" CHANGELOG.md $'# Changelog\n\n## [1.3.0]\n- something else\n'
brun
refused 'backmerge: a file that differs from the tag' "CHANGELOG.md at the PR head is not the file at tag v1.3.0's commit"
fresh
FAKE_AUTHOR=dorian FAKE_TYPE=User RELEASE_HAND_PR="31@$HD" brun
refused 'backmerge: RELEASE_HAND_PR never makes a hand release a back-merge' "author is not dorkos-merge-tail[bot]"
check 'backmerge: ... with no notice' no "$(has "$out" '::notice')"
fresh
MERGE_FREEZE='- incident' brun
check 'backmerge: a freeze is release-window'"'"'s to judge, not this proof'"'"'s' 0 "$rc"
fresh
FAKE_FAIL=pull brun
check 'backmerge: a failed pulls read is exit 2' 2 "$rc"
fresh
FAKE_NPM_CODE=503 brun
check 'backmerge: an npm outage is exit 2' 2 "$rc"
run backmerge 31
check 'backmerge: no head is a usage error' 2 "$rc"
run backmerge 31 abc
check 'backmerge: a short head is a usage error' 2 "$rc"

echo "release-window back-merge fixtures: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
