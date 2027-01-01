#!/usr/bin/env bash
# daily-sweep.sh — the day's merges, for QA's, the designer's and Security's
# batch review.
#
#   scripts/daily-sweep.sh since <release-created-at> <issue-title>
#   scripts/daily-sweep.sh collect <since-iso> <out-dir>
#   scripts/daily-sweep.sh render <out-dir> <since-label> [previous-body-file]
#
# DOR-5120, under DOR-5098 (the owner, Nov 23: no local agent reviews an open PR;
# QA and the designer review everything merged since the last release, once a
# day). The rules are the ones that used to gate each PR, unchanged:
# scripts/design-ok.sh (something a person sees) and scripts/qa-real-data.sh
# (config, migration or upgrade-floor code). A PR either rule flags is on that
# reviewer's list. Their labels are no longer merge gates (pr-gates prints them
# as notes); this list is where the review happens now.
#
# Security reviews the merges that touched a security path, by the gate's own
# list: main's .github/scripts/fixtures/security-path-pattern.regex, matched by
# touchesSecurity() in .github/scripts/security-gate.mjs (either side of a
# rename), as security-paths-check.mjs and open-pr.sh call it. A PR on the
# deep-review list (security-deep-path-pattern.regex), or that changes a workflow
# or one of the files that decide the lists (workflowFiles() and judgeFiles() in
# security-gate.mjs), is marked P0. This list does not replace pr-gates, the
# merge gate; it is Security's after-merge read.
#
# since:   prints where the sweep starts: the release's created_at, or an hour
#          before the last sweep of an earlier release when that is older. A PR
#          merged after that sweep and before the release commit is otherwise on
#          no list. The hour covers GitHub's search index running behind. This
#          release's own issues (same title) don't count: each run rewrites the
#          issue, so the start must stay put until the next release. Reads only.
# collect: reads every PR that landed on main since <since-iso> and writes, per PR,
#          <out-dir>/<n>/{meta.json,labels.txt,files.txt,patches.txt}. A stacked PR
#          keeps the branch below it as its base even when it lands on main, so
#          the search takes every base; a PR based on another branch is kept only
#          when its merge commit is on main. Reads only (GH overrides the gh
#          binary; REPO defaults to $GITHUB_REPOSITORY, then dork-labs/dorkos).
# render:  pure (reads only <out-dir> and the repo's own rule files). Prints the
#          markdown list: a design section, a QA section, a Security section,
#          and a count of the rest. A PR whose inputs cannot be read is listed
#          under all three, so nothing silently leaves the review. With the issue's
#          previous body, a PR already ticked there stays ticked, in the section
#          it was ticked in: one reviewer's tick never ticks another's item.
#
# Public text only: PR numbers, titles, authors and the rule's own reason
# (paths). Never a finding: Security files those privately. No
# @-mentions: they would notify whatever GitHub account has that name.
# Exit codes: 0 done; 2 usage or a failed read.
# Fixtures: scripts/test-daily-sweep.sh.
set -uo pipefail

GH=${GH:-gh}
REPO=${REPO:-${GITHUB_REPOSITORY:-dork-labs/dorkos}}
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
gate_dir=$here/../.github/scripts

usage() {
  sed -n '5,7p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
  exit 2
}
err() {
  echo "daily-sweep: $*" >&2
  exit 2
}

since() {
  local release=$1 title=$2 issues
  [[ "$release" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]] && [ -n "$title" ] || usage
  # Newest first, so one page is the last 100 sweeps. The workflow's own closing
  # line says when each one ran; updated_at also moves on a tick or a comment.
  issues=$("$GH" api -X GET "repos/$REPO/issues" -f state=all -f labels=daily-sweep -f per_page=100) ||
    err "could not read the earlier sweep issues"
  jq -er --arg release "$release" --arg title "$title" '
    [.[]
      | select(.pull_request == null and .user.login == "github-actions[bot]" and .title != $title)
      | (.body // "")
      | scan("(?m)^Updated ([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2})Z by ")[0]
      | "\(.):00Z" | fromdateiso8601 - 3600]
    | [(max // empty), ($release | fromdateiso8601)] | min | todateiso8601' <<<"$issues" ||
    err "could not work out where the last sweep stopped"
}

# on_main <base> <merge-commit>: prints yes or no; non-zero when it cannot tell.
on_main() {
  local status
  [ "$1" = main ] && echo yes && return 0
  [[ "$2" =~ ^[0-9a-f]{40}$ ]] || return 1
  status=$("$GH" api "repos/$REPO/compare/main...$2" --jq .status) || return 1
  case "$status" in
    behind | identical) echo yes ;;
    ahead | diverged) echo no ;;
    *) return 1 ;;
  esac
}

collect() {
  local since=$1 out=$2 n pjq base merge landed
  [[ "$since" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]+Z$ ]] || usage
  mkdir -p "$out" || err "no out dir"
  pjq=$(bash "$here/qa-real-data.sh" patches-jq) || err "could not load qa-real-data.sh's patch filter"
  "$GH" api --paginate -X GET search/issues \
    -f q="repo:$REPO is:pr is:merged merged:>=$since" -f per_page=100 \
    --jq '.items[].number' >"$out/merged.txt" || err "could not search merged PRs"
  : >"$out/prs.txt"
  while IFS= read -r n; do
    [[ "$n" =~ ^[1-9][0-9]*$ ]] || continue
    mkdir -p "$out/$n"
    if ! "$GH" api "repos/$REPO/pulls/$n" \
      --jq '{number, title, author: .user.login, merged_at, base: .base.ref, merge: .merge_commit_sha}' >"$out/$n/meta.json" ||
      ! base=$(jq -r '.base // ""' "$out/$n/meta.json") ||
      ! merge=$(jq -r '.merge // ""' "$out/$n/meta.json") ||
      ! landed=$(on_main "$base" "$merge"); then
      echo "$n" >>"$out/prs.txt"
      : >"$out/$n/unreadable"
      continue
    fi
    [ "$landed" = yes ] || continue
    echo "$n" >>"$out/prs.txt"
    "$GH" api --paginate "repos/$REPO/issues/$n/labels?per_page=100" --jq '.[].name' >"$out/$n/labels.txt" &&
      "$GH" api --paginate "repos/$REPO/pulls/$n/files?per_page=100" \
        --jq '.[] | {filename, previous_filename, status, additions, deletions, patch} | tojson' >"$out/$n/files.jsonl" &&
      jq -r '.filename' "$out/$n/files.jsonl" >"$out/$n/files.txt" &&
      jq -r -s "$pjq" "$out/$n/files.jsonl" >"$out/$n/patches.txt" ||
      : >"$out/$n/unreadable"
  done <"$out/merged.txt"
}

# One line from a rule's reason: its first flagged path and how many more.
summarize() {
  local paths first count
  paths=$(grep -E '^  [^ ]' <<<"$1" | sed 's/^  //' | sort -u)
  first=$(head -n 1 <<<"$paths")
  count=$(grep -c . <<<"$paths" || true)
  if [ -z "$first" ]; then
    head -n 1 <<<"$1"
  elif [ "$count" -gt 1 ]; then
    echo "\`$first\` and $((count - 1)) more"
  else
    echo "\`$first\`"
  fi
}

# security_needs <pr-dir>: the security gate's verdict on one collected PR.
# Prints nothing when no path matches; otherwise a tier line ("P0" for the
# deep-review list, else "security") and each matching path, indented, like
# the other rules' reasons. Reads files.jsonl (with renames) or, failing that,
# files.txt. Non-zero when it cannot decide.
security_needs() {
  # shellcheck disable=SC2016 # the JavaScript is literal; its arguments follow
  node --input-type=module -e '
    import { existsSync, readFileSync } from "node:fs";
    const [dir, gate] = process.argv.slice(1);
    const { securityPathPattern, securityDeepPathPattern, touchesSecurity, workflowFiles, judgeFiles } =
      await import(gate);
    const lines = (f) => readFileSync(f, "utf8").split("\n").filter(Boolean);
    const files = existsSync(`${dir}/files.jsonl`)
      ? lines(`${dir}/files.jsonl`).map((l) => JSON.parse(l))
      : lines(`${dir}/files.txt`).map((filename) => ({ filename }));
    if (files.some((f) => typeof f.filename !== "string")) throw new Error("bad file list");
    const hits = files.filter((f) => touchesSecurity([f], securityPathPattern()));
    if (!hits.length) process.exit(0);
    const deep =
      touchesSecurity(files, securityDeepPathPattern()) ||
      workflowFiles(files).length > 0 ||
      judgeFiles(files).length > 0;
    console.log(deep ? "P0" : "security");
    for (const f of hits)
      console.log(`  ${f.previous_filename && f.previous_filename !== f.filename ? `${f.previous_filename} -> ` : ""}${f.filename}`);
  ' "$1" "file://$gate_dir/security-gate.mjs"
}

# ticks <body-file>: "<section> <n>" for each ticked item, by the section heading
# above it (Design, QA or Security).
ticks() {
  awk '/^### /{s = $2} /^- \[[xX]\] #[0-9]+ /{sub(/^#/, "", $3); if (s != "") print s, $3}' "$1"
}

# box <section> <n> <ticks>: the item's checkbox, ticked when that section ticked it.
box() {
  grep -qxF "$1 $2" <<<"$3" && printf '%s' '- [x]' || printf '%s' '- [ ]'
}

render() {
  local out=$1 since=$2 prev=${3:-} d n title author item reason design="" qa="" security="" rest=0 total=0 ticked=""
  if [ -n "$prev" ] && [ -f "$prev" ]; then
    ticked=$(ticks "$prev")
  fi
  [ -d "$out" ] && [ -f "$out/prs.txt" ] || err "no collected sweep in $out"
  while IFS= read -r n; do
    [[ "$n" =~ ^[1-9][0-9]*$ ]] || continue
    d=$out/$n
    total=$((total + 1))
    title=$(jq -r '.title // "?"' "$d/meta.json" 2>/dev/null) || title="?"
    author=$(jq -r '.author // "?"' "$d/meta.json" 2>/dev/null) || author="?"
    item="#$n $title (by $author)"
    if [ -e "$d/unreadable" ]; then
      design+="$(box Design "$n" "$ticked") $item: could not read this PR, check it by hand"$'\n'
      qa+="$(box QA "$n" "$ticked") $item: could not read this PR, check it by hand"$'\n'
      security+="$(box Security "$n" "$ticked") $item: could not read this PR, check it by hand"$'\n'
      continue
    fi
    local hit=0
    if reason=$(bash "$here/design-ok.sh" needs "$d/labels.txt" "$d/files.txt" "$title" 2>/dev/null); then
      design+="$(box Design "$n" "$ticked") $item: $(summarize "$reason")"$'\n'
      hit=1
    fi
    if reason=$(bash "$here/qa-real-data.sh" needs "$d/labels.txt" "$d/files.txt" "$d/patches.txt" 2>/dev/null); then
      qa+="$(box QA "$n" "$ticked") $item: $(summarize "$reason")"$'\n'
      hit=1
    fi
    if ! reason=$(security_needs "$d" 2>/dev/null); then
      security+="$(box Security "$n" "$ticked") $item: could not classify its paths, check it by hand"$'\n'
      hit=1
    elif [ -n "$reason" ]; then
      if [ "$(head -n 1 <<<"$reason")" = P0 ]; then
        security+="$(box Security "$n" "$ticked") $item: $(summarize "$reason") (P0, deep-review list)"$'\n'
      else
        security+="$(box Security "$n" "$ticked") $item: $(summarize "$reason")"$'\n'
      fi
      hit=1
    fi
    [ "$hit" = 1 ] || rest=$((rest + 1))
  done <"$out/prs.txt"

  echo "## Daily sweep: merged since $since"
  echo
  echo "$total PR(s) merged. Review each one listed for you once, at main, then tick it here. Fix what is wrong with a PR, note anything smaller in one comment here (Security: in your private review file, never here), and file a Linear issue only for a Must. Nothing to do is a fine tick. Nothing here blocks a merge or the release (DOR-5120)."
  echo
  echo "### Design (the designer agent): $(grep -c . <<<"$design" || true)"
  echo
  [ -n "$design" ] && printf '%s' "$design" || echo "Nothing a person sees changed."
  echo
  echo "### QA (the QA agent): $(grep -c . <<<"$qa" || true)"
  echo
  [ -n "$qa" ] && printf '%s' "$qa" || echo "No config, migration or upgrade-floor change."
  echo
  echo "### Security (the Security agent): $(grep -c . <<<"$security" || true)"
  echo
  [ -n "$security" ] && printf '%s' "$security" || echo "No security path changed."
  echo
  echo "$rest other PR(s) need none of these reviews."
}

case "${1:-}" in
  since) [ $# -eq 3 ] || usage; since "$2" "$3" ;;
  collect) [ $# -eq 3 ] || usage; collect "$2" "$3" ;;
  render) [ $# -eq 3 ] || [ $# -eq 4 ] || usage; render "$2" "$3" "${4:-}" ;;
  *) usage ;;
esac
