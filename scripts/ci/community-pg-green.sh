#!/usr/bin/env bash
# community-pg-green.sh — refuse to publish a Spaces image unless the space server's Postgres
# suite (test.yml's community-pg job) passed on the code being published.
#
#   REPO=<owner/name> SHA=<commit> GH_TOKEN=<token with actions: read> scripts/ci/community-pg-green.sh
#
# The census of every space route against real Postgres runs in community-pg, which runs after
# merge (DOR-5130), not in the queue. A release is where it must have passed. Reads the test.yml
# runs at SHA and each run's jobs, and lets community-pg-green.jq decide. Exits 0 only on PASS.
#
# THE DAILY RELEASE COMMIT (v0.154.0, run 49690395707). A daily release tags its release commit
# T on release/vX.Y.Z, never on main, so no push or canary run of test.yml ever has T as its
# head, and the check above alone can never pass. When, and only when, no such run exists for the
# tagged commit SHA, the run of T's parent P counts instead, if all of these hold, each read GET
# only (T is SHA, or the release commit under the picks of 0):
#   0. a release branch may carry cherry-picks of main ABOVE its release commit: release/* PRs
#      merge rebase-only, so a pick that lands after the cut sits on top of the release commit
#      and the tag goes on the pick (v0.159.0: the tag at a pick of fe9b95f1 on the release
#      commit 5ea44ffc). From the tag's commit, each commit with a `(cherry picked from commit
#      <sha>)` line must have one parent and exactly one such line, and its source must be on
#      main (compare <source>...main reads ahead or identical); it is stepped over and its source
#      kept with those of 2b, at most 20 of them. The first commit with no such line is the
#      release commit, called T in 1 to 5 below;
#   1. T has exactly one parent, P;
#   2. T changes only release files, read from GitHub's list of T's files (so P..T): the names
#      and statuses scripts/release-window-check.sh (release_names_only) lets a release change on
#      main, less agent-release-notes.ts, which is server code; each is also a release file in
#      packages/cli/scripts/release-branch/rules.ts (isReleaseFileChange). The five package.json
#      files must equal P's apart from `version`, and docs/api/openapi.json apart from
#      `info.version`. GitHub lists at most 300 files on a commit; 300 or more is refused.
#      scripts/test-community-pg-green.sh checks the list against both;
#   2b. a release branch may carry cherry-picks of main between P and T (release-publish.yml,
#      DOR-4636). From T's parent, each commit not on main (compare <commit>...main does not read
#      ahead or identical) must have one parent and exactly one `(cherry picked from commit
#      <sha>)` line; it is stepped over and its source kept, at most 20 of them. The first commit
#      on main is the P the rest checks. A pick's bytes are not compared here: tag-is-on-main,
#      which this job needs, ran main's release-branch check, which refuses any commit after P
#      that is not a byte-exact cherry-pick of main or the metadata-only release commit;
#   3. P is on main's first-parent history, read as scripts/release-gate.sh reads it: compare
#      P...main reads ahead or identical, behind by 0, every commit listed, and following first
#      parents back from main's head reaches P;
#   4. P passes exactly the check above (community-pg-green.jq at P);
#   5. with picks (above T in 0 or below it in 2b), community-pg ran after merge, so a pick's own
#      merge may never have passed it, and a later run passing may be a later fix the branch did
#      not pick: for each pick's
#      source, the FIRST completed push or canary run of test.yml on main that held it (newest
#      first among the latest 100, not a bisect, not cancelled or skipped; held means compare
#      <source>...<run head> reads ahead or identical) must have passed community-pg. No such run
#      yet, or every one of the 100 holding it (so the first is out of sight), refuses.
# Anything else refuses, naming the commit and the condition. A read that fails refuses.
#
# GH overrides the gh binary (the fixture suite's stub).
set -euo pipefail
: "${REPO:?REPO is required}" "${SHA:?SHA is required}"
GH=${GH:-gh}
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SHA_RE='^[0-9a-f]{40}$'
# The changelog roll and fragments, as scripts/release-window-check.sh names them.
ARCHIVE_RE='^changelog/archive/CHANGELOG-v0\.1\.0-to-v[0-9]+\.[0-9]+\.[0-9]+\.md$'
FRAGMENT_RE='^changelog/unreleased/[A-Za-z0-9][A-Za-z0-9._-]*\.md$'

refuse() {
  echo "FAIL $*"
  echo "::error title=community-pg::FAIL $*. The Spaces image is not published."
  exit 1
}

# verdict <sha>: VERDICT is community-pg-green.jq's line for the test.yml runs at <sha>.
VERDICT=''
verdict() {
  local sha=$1 runs facts id jobs run
  runs=$("$GH" api "repos/$REPO/actions/workflows/test.yml/runs?head_sha=$sha&per_page=100" \
    --jq '[.workflow_runs[] | {id, event, status, conclusion, head_branch, head_sha, display_title}]') ||
    refuse "cannot read the test.yml runs on $sha"
  facts=$(jq -n --arg sha "$sha" '{sha: $sha, runs: []}')
  for id in $(jq -r '.[] | select(.event == "push" or .event == "schedule") | .id' <<<"$runs"); do
    jobs=$("$GH" api --paginate "repos/$REPO/actions/runs/$id/jobs?per_page=100" \
      --jq '.jobs[] | {name, status, conclusion}' | jq -s '.') ||
      refuse "cannot read the jobs of test.yml run $id on $sha"
    run=$(jq --argjson id "$id" '.[] | select(.id == $id)' <<<"$runs")
    facts=$(jq --argjson run "$run" --argjson jobs "$jobs" '.runs += [$run + {jobs: $jobs}]' <<<"$facts")
  done
  VERDICT=$(jq -r -f "$here/community-pg-green.jq" <<<"$facts") || refuse "cannot decide on $sha"
}

# same_json <file> <P> <T> <jq filter>: the file at P and at T agree once the filter drops the
# version from both.
same_json() {
  local before after
  before=$("$GH" api -H 'Accept: application/vnd.github.raw' "repos/$REPO/contents/$1?ref=$2" | jq -S "$4") ||
    refuse "cannot read $1 at P $2"
  after=$("$GH" api -H 'Accept: application/vnd.github.raw' "repos/$REPO/contents/$1?ref=$3" | jq -S "$4") ||
    refuse "cannot read $1 at T $3"
  [ "$before" = "$after" ]
}

verdict "$SHA"
v=$VERDICT
# T's own run decides whenever one exists: a pass, a failure, a suite still running.
if [[ "$v" != "FAIL no push or canary run of test.yml on main has tested $SHA" ]]; then
  echo "$v"
  if [[ "$v" != PASS* ]]; then
    echo "::error title=community-pg::$v. The Spaces image is not published."
    exit 1
  fi
  exit 0
fi

# --- No run has tested T: T's parent P counts, if T is a release commit on P (header) ---
echo "$v; checking whether $SHA is a release commit whose parent's run counts"
not="no run has tested $SHA, and its parent's run cannot stand in"

head=$("$GH" api "repos/$REPO/commits/main" --jq .sha) || refuse "cannot read main's head"
[[ "$head" =~ $SHA_RE ]] || refuse "cannot read main's head"

# 0. Step over the cherry-picks of main above the release commit RC (header).
picks=()
RC=$SHA
while :; do
  pick=$("$GH" api "repos/$REPO/commits/$RC" --jq '([.parents[].sha] | join(" ")),
    ([.commit.message | split("\n")[] | (capture("^\\s*\\(cherry picked from commit (?<s>[0-9a-f]{40})\\)\\s*$") | .s)?] | join(" "))') ||
    refuse "cannot read commit $RC"
  # No pick line leaves the second line empty, and $(...) drops it: read it as empty.
  { IFS= read -r parent && { IFS= read -r source || source=''; }; } <<<"$pick"
  [ -n "$source" ] || break
  [[ "$parent" =~ $SHA_RE && "$source" =~ $SHA_RE ]] ||
    refuse "$not: $RC, above the release commit, is not a cherry-pick of one main commit with one parent"
  [ "${#picks[@]}" -lt 20 ] || refuse "$not: more than 20 cherry-picks above the release commit, from $RC down"
  on=$("$GH" api "repos/$REPO/compare/$source...$head?per_page=1" --jq .status) ||
    refuse "cannot read whether $source, picked as $RC, is on main"
  case $on in
    ahead | identical) ;;
    *) refuse "$not: $RC, above the release commit, is a cherry-pick of $source, which is not on main" ;;
  esac
  picks+=("$source")
  RC=$parent
done
[ "${#picks[@]}" -eq 0 ] || echo "$SHA is ${#picks[@]} cherry-pick(s) of main above the release commit $RC"

# 1. One parent.
raw=$("$GH" api "repos/$REPO/commits/$RC" --jq '([.parents[].sha] | join(" ")), (.files | length | tostring),
  (.files[] | [.status, .filename, (.previous_filename // "")] | @tsv)') ||
  refuse "cannot read commit $RC"
{ IFS= read -r P && IFS= read -r n; } <<<"$raw"
[[ "$P" =~ $SHA_RE ]] ||
  refuse "$not: $RC has $(wc -w <<<"$P" | tr -d ' ') parents, not the one a release commit has"

# 2. Only release files.
if ! [[ "$n" =~ ^[1-9][0-9]*$ ]] || [ "$n" -ge 300 ]; then
  refuse "$not: GitHub lists ${n:-no} files on $RC, so they cannot all be checked"
fi
while IFS=$'\t' read -r status file prev; do
  case "$status:$file" in
    modified:VERSION | modified:CHANGELOG.md | modified:docs/changelog.mdx | modified:docs/changelog-archive.mdx) ;;
    modified:package.json | modified:packages/cli/package.json | modified:packages/cloud-api/package.json | \
      modified:packages/connector-providers/package.json | modified:apps/desktop/package.json)
      same_json "$file" "$P" "$RC" 'del(.version)' ||
        refuse "$not: $RC changes $file beyond its version" ;;
    modified:docs/api/openapi.json)
      same_json "$file" "$P" "$RC" 'del(.info.version)' ||
        refuse "$not: $RC changes $file beyond its info.version" ;;
    added:* | removed:*)
      [[ "$file" =~ $ARCHIVE_RE ]] || { [ "$status" = removed ] && [[ "$file" =~ $FRAGMENT_RE ]]; } ||
        refuse "$not: $RC changes $file ($status), which is not a release file" ;;
    renamed:*)
      [[ "$file" =~ $ARCHIVE_RE && "$prev" =~ $ARCHIVE_RE ]] ||
        refuse "$not: $RC renames a file to $file, which is not the changelog archive roll" ;;
    *) refuse "$not: $RC changes $file ($status), which is not a release file" ;;
  esac
done < <(tail -n +3 <<<"$raw")

# 3. P on main's first-parent history (as scripts/release-gate.sh reads it); main's head was read above.

# 2b. Step over the release branch's cherry-picks below RC to the first commit on main.
below=0
while :; do
  on=$("$GH" api "repos/$REPO/compare/$P...$head?per_page=1" --jq .status) ||
    refuse "cannot read whether $P is on main"
  # P...main reads ahead (main holds P) or identical (P is main's head) only when P is on main.
  case $on in ahead | identical) break ;; esac
  [ "$below" -lt 20 ] || refuse "$not: more than 20 commits between $RC and main"
  pick=$("$GH" api "repos/$REPO/commits/$P" --jq '([.parents[].sha] | join(" ")),
    ([.commit.message | split("\n")[] | (capture("^\\s*\\(cherry picked from commit (?<s>[0-9a-f]{40})\\)\\s*$") | .s)?] | join(" "))') ||
    refuse "cannot read commit $P"
  # No pick line leaves the second line empty, and $(...) drops it: read it as empty.
  { IFS= read -r parent && { IFS= read -r source || source=''; }; } <<<"$pick"
  [[ "$parent" =~ $SHA_RE && "$source" =~ $SHA_RE ]] ||
    refuse "$not: $P is neither on main nor a cherry-pick of one main commit with one parent"
  picks+=("$source")
  below=$((below + 1))
  P=$parent
done
[ "$below" -eq 0 ] || echo "$RC is on $below cherry-pick(s) of main; P is $P"

raw=$("$GH" api --paginate "repos/$REPO/compare/$P...$head?per_page=100" \
  --jq '{status, ahead_by, behind_by, commits: [.commits[] | {sha, parents: [.parents[].sha]}]}') ||
  refuse "cannot read main's history from P $P"
first_parent=$(jq -rs --arg p "$P" --arg head "$head" '
  if length == 0 then "unread"
  else (map(.commits) | add // []) as $c | .[0] as $f
  | if (["ahead", "identical"] | index($f.status)) == null or $f.behind_by != 0 then "off"
    elif ($c | length) != $f.ahead_by then "unread"
    else ($c | map({key: .sha, value: (.parents[0] // "")}) | from_entries) as $parent
    | if $head == $p or ([$head | recurse($parent[.] // empty)] | index($p)) != null then "yes" else "no" end
    end end' <<<"$raw") || refuse "cannot read main's history from P $P"
case $first_parent in
  yes) ;;
  off) refuse "$not: its parent $P is not on main" ;;
  no) refuse "$not: its parent $P is not on main's first-parent history" ;;
  *) refuse "cannot read main's history from P $P in full" ;;
esac

# 4. P's own run, by exactly the rule T's would have met.
verdict "$P"
pv=$VERDICT
if [[ "$pv" != PASS* ]]; then
  refuse "$RC is a release commit on $P, but $P has no passing run: ${pv#FAIL }"
fi
if [ "${#picks[@]}" -eq 0 ]; then
  echo "$pv (on $P, the parent of release commit $RC, which changes only release files)"
  exit 0
fi

# 5. The picks, above RC and below it: the first run on main that tested each pick's source must
# have passed.
echo "$pv (on $P, the release point under ${#picks[@]} cherry-pick(s) and release commit $RC)"
cand=$("$GH" api "repos/$REPO/actions/workflows/test.yml/runs?branch=main&status=completed&per_page=100" \
  --jq '.workflow_runs[] | select((.event == "push" or .event == "schedule") and .head_branch == "main")
    | select((.display_title // "") | startswith("bisect ") | not)
    | select(.conclusion != "cancelled" and .conclusion != "skipped") | "\(.id) \(.head_sha)"') ||
  refuse "cannot read the latest test.yml runs on main"
for s in "${picks[@]}"; do
  # Newest first: the runs that hold s run back to the first one that tested it.
  first='' seen_out=''
  while read -r id hsha; do
    [[ "$id" =~ ^[0-9]+$ && "$hsha" =~ $SHA_RE ]] || continue
    st=$("$GH" api "repos/$REPO/compare/$s...$hsha?per_page=1" --jq .status) ||
      refuse "cannot read whether test.yml run $id on main holds cherry-picked $s"
    case $st in
      ahead | identical) first=$id ;;
      *) seen_out=1 && break ;;
    esac
  done <<<"$cand"
  [ -n "$first" ] ||
    refuse "$SHA carries a cherry-pick of $s, which no run of test.yml on main has tested yet; run this job again once one has passed"
  [ -n "$seen_out" ] ||
    refuse "$SHA carries a cherry-pick of $s, older than the latest 100 runs of test.yml on main, so the first run that tested it cannot be read"
  ok=$("$GH" api --paginate "repos/$REPO/actions/runs/$first/jobs?per_page=100" \
    --jq '.jobs[] | select(.name == "community-pg") | "\(.status) \(.conclusion)"') ||
    refuse "cannot read the jobs of test.yml run $first"
  grep -qx 'completed success' <<<"$ok" ||
    refuse "$SHA carries a cherry-pick of $s, but community-pg did not pass in test.yml run $first, the first on main that tested it; if that was a flake, re-run it, then this job"
  echo "PASS cherry-pick of $s: test.yml run $first, the first on main that tested it, passed community-pg"
done
