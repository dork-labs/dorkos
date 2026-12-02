# shellcheck shell=bash disable=SC2034 # pass, fail, out and rc are read by the suites
# release-window-fixtures.sh — what scripts/test-release-window-backmerge.sh and
# scripts/test-release-window-queue.sh share: a stubbed `gh` that serves three
# trees (the merge base, the PR head and the tag's commit, plus the merge
# group's) from files, a stubbed `curl` for npm, `fresh` (a daily release of
# 1.3.0, picked onto main) and the row helpers. Sourced, never run; nothing
# reaches GitHub or npm. Needs bash, git, jq and awk.

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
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
#   FAKE_COMMITS   the merge group's total_commits (compare/<GB>...)
#   FAKE_GROUPING  main's merge queue grouping_strategy (rules/branches/main)
#   FAKE_PARENTS, FAKE_PARENT, FAKE_TITLE  what commits/<group head> answers:
#                  its parent count, first parent and title
#   FAKE_FAIL      a read that answers HTTP 502: files, pull, tag, mergebase
#                  (any other compare), compare, rules, commit, or
#                  contents:<path>@<ref>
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
  */rules/branches/*) down rules; [ -z "${FAKE_GROUPING-ALLGREEN}" ] || printf '%s\n' "${FAKE_GROUPING-ALLGREEN}" ;;
  */commits/*) down commit; printf '%s\t%s\t%s\n' "${FAKE_PARENTS:-1}" "${FAKE_PARENT:-$GB}" "${FAKE_TITLE:-chore(release): v1.3.0 (#31)}" ;;
  */git/ref/tags/*) down tag; [ -n "$FAKE_TAG_REF" ] || nf; printf '%s\n' "$FAKE_TAG_REF" ;;
  */git/tags/*) down tag; printf 'commit\t%s\n' "$TG" ;;
  */compare/"$GB"...*) down compare; echo "${FAKE_COMMITS:-1}" ;;
  */compare/*) down mergebase; echo "$MB" ;;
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
export FAKE_TREES="$tmp/trees" MB HD TG GB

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
  put "$GB" VERSION $'1.2.3\n'
  put "$QH" VERSION $'1.3.0\n'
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

  cp -R "$FAKE_TREES/$MB/." "$FAKE_TREES/$GB/"
  cp -R "$FAKE_TREES/$HD/." "$FAKE_TREES/$QH/"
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
  unset FAKE_CHANGED FAKE_FAIL FAKE_NPM FAKE_COMMITS FAKE_GROUPING FAKE_PARENTS FAKE_PARENT FAKE_TITLE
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

# The queue: the facts come from pulls/<n>, not the event.
qrun() {
  PR_BASE_REF='' PR_AUTHOR='' PR_AUTHOR_TYPE='' PR_HEAD_REPO='' PR_HEAD_REF='' PR_HEAD_SHA='' \
    run group 31 "$GB" "$QH"
}
