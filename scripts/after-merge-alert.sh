#!/usr/bin/env bash
# after-merge-alert.sh — tell the author when a check fails after their merge.
#
#   scripts/after-merge-alert.sh failed <run-id> <head-sha> <workflow-name> <run-url>
#   scripts/after-merge-alert.sh passed <workflow-name> <run-url>
#   scripts/after-merge-alert.sh blame <run-id> <culprit-sha> <workflow-name> <run-url>
#   scripts/after-merge-alert.sh note <run-id> <workflow-name> <run-url> <text>
#   scripts/after-merge-alert.sh outside <run-id> <parent-sha> <workflow-name> <run-url>
#   scripts/after-merge-alert.sh superseded <run-id>
#
# DOR-5121, under DOR-5098 (the owner, Nov 23: release fast, fix forward). Checks
# that rarely catch real failures run after merge, on `push` to main. When one
# fails, the author must hear about it without anyone watching main, and hear it
# once (DOR-5648: one failure, one warning):
#
#   failed: for each failed or timed-out job of the run (at most MAX_GROUPS),
#           reads the job's log and keys it with scripts/ci/failure-key.sh
#           (check + first failing test + normalised error). One open issue per
#           key, labelled after-merge-failure and found by the marker
#           `<!-- ci-failure-key v1 k=<key> -->` in its body:
#             - no open issue for the key: opens one (Test, Key, Hits: 1, First
#               and Last lines), assigned to the author when GitHub allows it;
#             - an open issue: edits its Hits and Last lines in place, no
#               comment. A run is counted once (`<!-- ci-failure-key-run <id> -->`),
#               so re-running the alert for one run changes nothing.
#           Skipped, with the reason printed: the workflow's summary job (job
#           name = workflow name, any case) when another job of the run failed,
#           since it only reports its siblings; a job the key calls cancelled,
#           unless GitHub says it timed out; a
#           run with no failed or timed-out job at all (cancelled, or never
#           started). An unreadable log is keyed on the check alone (test `-`),
#           and gh's reason goes to stderr.
#           An infra key (outage signature) is filed the same way, with a Class
#           line; DOR-5648 step 4 will fold outages into one issue.
#           The merged PR behind <head-sha> gets one comment per run, only when
#           the run names that single PR AND at least one key of the run had no
#           open issue before it: a key already open is not this merge's doing.
#   passed: the workflow is green on main again, so its open issues are closed
#           with a comment naming the run (an all-clear, not a warning).
#   blame:  a rolling run's failure was bisected to <culprit-sha>
#           (ci-rolling-bisect.yml, DOR-5122): comments once on the culprit's PR,
#           and edits a `Culprit:` line into every open issue of the workflow
#           (no comment there), assigning its author.
#   note:   the bisect of run <run-id> could not name a merge: edits a
#           `Bisect: <text>` line into every open issue of the workflow.
#   outside: the bisect of run <run-id>, or auto-revert's own re-test of the
#           parent for a workflow that is not rolling, can blame no merge: the
#           merge before the suspect (<parent-sha>) passed earlier and fails now.
#           Edits the Bisect line like note, and comments once per run on each
#           of those issues, since no revert is coming and a person must look.
#   superseded: prints `yes` when a newer push run of the same workflow exists on
#           main, else `no`. ci-after-merge-alert.yml asks for a re-run
#           (attempt 2 and up) and says nothing on a `yes`: auto-revert re-runs
#           an older commit to compare it with the failing one, and that
#           commit's pass is no all-clear for main, nor its failure its
#           author's news.
#
# Body edits rewrite only the lines this script owns (Hits, Last, Culprit,
# Bisect and the run marker) and keep the rest. A later Hits/Last edit keeps
# the Culprit line.
#
# The red-main alarm (ci-main-red-alarm.yml) keeps one issue per red workflow,
# assigned to the owner.
#
# ROLLING=1 (DOR-5130) is for a workflow that runs once for several merges (the
# full browser suite on main: one run in flight, the newest main next). Its
# failure may belong to any merge since its previous push run, so a new issue
# lists every merged PR in that range, and the PR comment goes out only when
# the range is a single PR. An unreadable range lists nobody and says so.
#
# Text written here is public: only workflow names, job names, test ids (code
# names), the failure key, run links, shas and the author's handle. Never a log
# line: the key's hash stands for the error.
#
# GH overrides the gh binary; FAILURE_KEY the key script (default
# scripts/ci/failure-key.sh next to this one; it needs node). REPO defaults to
# $GITHUB_REPOSITORY, then dork-labs/dorkos. Reads job logs (actions: read).
# Writes only issue comments, issues, issue bodies, assignees and the label.
# Exit codes: 0 done (including nothing to do); 2 usage or a failed GitHub call.
# Fixtures: scripts/test-after-merge-alert.sh.
set -uo pipefail

GH=${GH:-gh}
REPO=${REPO:-${GITHUB_REPOSITORY:-dork-labs/dorkos}}
FAILURE_KEY=${FAILURE_KEY:-$(dirname "${BASH_SOURCE[0]}")/ci/failure-key.sh}
LABEL=after-merge-failure
MAX_GROUPS=5
BOT='github-actions[bot]'

usage() {
  sed -n '4,9p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
  exit 2
}
err() {
  echo "after-merge-alert: $*" >&2
  exit 2
}

title_for() { printf 'After merge: %s / %s fails on main' "$1" "$2"; }

ensure_label() {
  "$GH" api "repos/$REPO/labels/$LABEL" >/dev/null 2>&1 && return 0
  "$GH" api --method POST "repos/$REPO/labels" -f name="$LABEL" -f color=d93f0b \
    -f description="A check failed on main after merge (DOR-5121)" >/dev/null 2>&1 || true
}

# Open issues of the label, one compact JSON object {number, title, body} a line.
open_issues() {
  "$GH" api --paginate "repos/$REPO/issues?state=open&labels=$LABEL&per_page=100" \
    --jq '.[] | select(.pull_request == null) | {number, title, body: (.body // "")}'
}

# The body of issue <n> from open_issues output <json>.
body_of() { jq -r --argjson n "$2" 'select(.number == $n) | .body' <<<"$1"; }

# <body> with its first line starting <prefix> replaced by <line>; if none,
# <line> goes after the Last: line, else at the end. Everything else is kept.
set_line() {
  printf '%s\n' "$1" | P=$2 L=$3 awk '
    { line[NR] = $0 }
    !hit && index($0, ENVIRON["P"]) == 1 { hit = NR }
    !last && index($0, "Last: ") == 1 { last = NR }
    END {
      for (i = 1; i <= NR; i++) {
        print (i == hit ? ENVIRON["L"] : line[i])
        if (!hit && i == last) print ENVIRON["L"]
      }
      if (!hit && !last) print ENVIRON["L"]
    }
  '
}

hash12() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum; else /usr/bin/shasum -a 256; fi | cut -c1-12
}

# Print "test<TAB>key<TAB>class" for check <1> from log file <2>.
key_of() {
  local check=$1 log=$2 out test key class
  if out=$(bash "$FAILURE_KEY" "$check" <"$log" 2>/dev/null); then
    test=$(sed -n 's/^test: //p' <<<"$out")
    key=$(sed -n 's/^key: //p' <<<"$out")
    class=$(sed -n 's/^class: //p' <<<"$out")
  fi
  if ! [[ "${key:-}" =~ ^[0-9a-f]{12}$ ]]; then
    # The key script itself failed: key on the check alone, never fail the alert.
    test=-
    class='test'
    key=$(printf 'v1\n%s\n-\nlog unreadable' "$(sed -E 's/ \([0-9]+\/[0-9]+\)$//' <<<"$check")" | hash12)
  fi
  printf '%s\t%s\t%s\n' "${test:--}" "$key" "${class:-test}"
}

failed() {
  local run=$1 sha=$2 wf=$3 url=$4 pr author marker existing body title n
  [[ "$run" =~ ^[1-9][0-9]*$ ]] && [[ "$sha" =~ ^[0-9a-f]{40}$ ]] && [ -n "$wf" ] && [ -n "$url" ] || usage

  local line
  line=$("$GH" api "repos/$REPO/commits/$sha/pulls" \
    --jq '[.[] | select(.merged_at != null)] | first | if . == null then "" else "\(.number) \(.user.login)" end') ||
    err "could not read the PR behind ${sha:0:7}"
  read -r pr author <<<"$line"
  local range_note="" where=""
  [[ "${pr:-}" =~ ^[1-9][0-9]*$ ]] && where="#$pr"
  if [ "${ROLLING:-}" = 1 ]; then
    local meta wfid created prev prs count
    meta=$("$GH" api "repos/$REPO/actions/runs/$run" --jq '"\(.workflow_id) \(.created_at)"' 2>/dev/null) || meta=
    read -r wfid created <<<"$meta"
    prev=
    if [[ "${wfid:-}" =~ ^[0-9]+$ ]] && [ -n "${created:-}" ]; then
      prev=$("$GH" api "repos/$REPO/actions/workflows/$wfid/runs?branch=main&event=push&status=completed&per_page=30" \
        --jq "[.workflow_runs[] | select(.id != $run and .head_sha != \"$sha\" and .created_at < \"$created\")] | sort_by(.created_at) | last | .head_sha // empty" 2>/dev/null) || prev=
    fi
    prs=
    if [[ "$prev" =~ ^[0-9a-f]{40}$ ]]; then
      local c
      for c in $("$GH" api "repos/$REPO/compare/$prev...$sha" --jq '.commits[].sha' 2>/dev/null); do
        prs+=$("$GH" api "repos/$REPO/commits/$c/pulls" \
          --jq '[.[] | select(.merged_at != null)] | first | if . == null then "" else "#\(.number) (\(.user.login))" end' 2>/dev/null)$'\n'
      done
    fi
    prs=$(grep -v '^$' <<<"$prs" | sort -u)
    count=$(grep -c . <<<"$prs" || true)
    if [ "$count" -gt 1 ]; then
      range_note="This run covers $count merges since the previous full run (${prev:0:7}..${sha:0:7}): $(paste -sd, - <<<"$prs" | sed 's/,/, /g'). Any of them may have caused it."
      where="${prev:0:7}..${sha:0:7} ($count merges)"
      pr=
      author=
    elif [ "$count" -eq 0 ]; then
      range_note="Could not list the merges since the previous full run, so no author was named."
      where="an unlisted range of merges"
      pr=
      author=
    fi
  fi
  [ -n "$where" ] || where="no merged PR"

  local jobs others
  jobs=$("$GH" api --paginate "repos/$REPO/actions/runs/$run/jobs?per_page=100" \
    --jq '.jobs[] | select(.conclusion == "failure" or .conclusion == "timed_out") | "\(.id)\t\(.name)\t\(.conclusion)"') ||
    err "could not read the jobs of run $run"
  if [ -z "$jobs" ]; then
    echo "Run $run has no failed or timed-out job (cancelled, or it never started): nothing filed."
    return 0
  fi
  # The summary job only reports its siblings: skip it when one of them failed.
  others=$(awk -F'\t' -v w="$(tr '[:upper:]' '[:lower:]' <<<"$wf")" 'tolower($2) != w' <<<"$jobs")
  if [ -n "$others" ] && [ "$others" != "$jobs" ]; then
    echo "Skipped the summary job $wf: a sibling job failed."
    jobs=$others
  fi
  jobs=$(head -n "$MAX_GROUPS" <<<"$jobs")
  [[ "${pr:-}" =~ ^[1-9][0-9]*$ ]] || author=

  local open now id job conclusion check k test key class kmark first hits new_jobs="" seen=" " labelled=
  open=$(open_issues) || err "could not list the open $LABEL issues"
  now=$(date -u +%Y-%m-%dT%H:%MZ)
  LOGF=$(mktemp)
  ERRF=$(mktemp)
  trap 'rm -f "$LOGF" "$ERRF"' EXIT
  local logf=$LOGF errf=$ERRF
  while IFS=$'\t' read -r -u 3 id job conclusion; do
    [ -n "$job" ] || continue
    check="$wf / $job"
    local unreadable=
    # Job logs hold colour codes, and gh refuses a response with terminal
    # escapes unless it is told to allow them.
    if ! [[ "$id" =~ ^[0-9]+$ ]]; then
      echo "after-merge-alert: $check has no job id, so its log was not read." >&2
      : >"$logf"
      unreadable=1
    elif ! "$GH" api --allow-escape-sequences "repos/$REPO/actions/jobs/$id/logs" >"$logf" 2>"$errf"; then
      echo "after-merge-alert: could not read the log of $check: $(head -n 1 "$errf" | LC_ALL=C tr -cd '\040-\176' | sed -E 's/\?[^" ]*/?<query>/g' | cut -c1-300)" >&2
      : >"$logf"
      unreadable=1
    fi
    k=$(key_of "$check" "$logf")
    IFS=$'\t' read -r test key class <<<"$k"
    [ -n "$unreadable" ] && test=-
    # The test id is log text going into a public issue. Without backticks it
    # cannot leave its code span, so a mention, link or tag in it stays plain
    # text. The key is already made, so this changes no key.
    test=${test//\`/\'}
    # A job past its time limit can log only the cancel line, so GitHub's own
    # result decides there: a timeout is a failure and is always filed.
    if [ "$class" = cancelled ] && [ "$conclusion" != timed_out ]; then
      echo "$check was cancelled, not failed: no issue."
      continue
    fi
    if [[ "$seen" == *" $key "* ]]; then
      echo "$check has the same key ($key) as another job of this run: counted once."
      continue
    fi
    seen+="$key "
    kmark="<!-- ci-failure-key v1 k=$key -->"
    # The marker counts only as a whole line: a test id may contain its text.
    n=$(jq -r --arg m "$kmark" 'select(.body | split("\n") | map(rtrimstr("\r")) | index($m) != null) | .number' <<<"$open" | head -n 1)
    local last="Last: ${sha:0:7} after $where at $now, run $url"
    if [ -n "$n" ]; then
      body=$(body_of "$open" "$n")
      first=$(sed -n 's/^<!-- ci-failure-key-first \([0-9]*\) -->$/\1/p' <<<"$body" | head -n 1)
      # The run that opened the issue, alerted again: its key is still new.
      [ "$first" = "$run" ] && new_jobs+="$job"$'\n'
      if grep -qxF "<!-- ci-failure-key-run $run -->" <<<"$body"; then
        echo "#$n already counts run $run ($check)."
        continue
      fi
      hits=$(sed -n 's/^Hits: \([0-9][0-9]*\).*/\1/p' <<<"$body" | head -n 1)
      hits=$((${hits:-1} + 1))
      body=$(set_line "$body" "Hits: " "Hits: $hits")
      body=$(set_line "$body" "Last: " "$last")
      body=$(set_line "$body" "<!-- ci-failure-key-run " "<!-- ci-failure-key-run $run -->")
      "$GH" api --method PATCH "repos/$REPO/issues/$n" -f body="$body" >/dev/null ||
        err "could not update #$n"
      echo "Updated #$n in place (Hits: $hits): $check"
    else
      [ -n "$labelled" ] || { ensure_label; labelled=1; }
      title=$(title_for "$wf" "$job")
      local class_line=
      [ "$class" = infra ] && class_line=$'\nClass: infra (looks like an outage; step 4 groups these)'
      body="$kmark
<!-- ci-failure-key-first $run -->
<!-- ci-failure-key-run $run -->
\`$wf\` / \`$job\` failed on main at ${sha:0:7}${pr:+, after #$pr by @$author}.

Test: \`$test\`${unreadable:+ (log unreadable)}
Key: $key$class_line
Hits: 1
First: ${sha:0:7} after $where at $now, run $url
$last
${range_note:+
$range_note
}
One issue per failure key (DOR-5648): a repeat edits Hits and Last above instead of commenting. It closes itself when \`$wf\` is green on main again."
      local args=(-f title="$title" -f body="$body" -f "labels[]=$LABEL")
      [ -n "${author:-}" ] && [[ "$author" != *"[bot]" ]] && args+=(-f "assignees[]=$author")
      if ! n=$("$GH" api --method POST "repos/$REPO/issues" "${args[@]}" --jq .number 2>/dev/null); then
        # An author GitHub can't assign must not lose the alert.
        n=$("$GH" api --method POST "repos/$REPO/issues" -f title="$title" -f body="$body" \
          -f "labels[]=$LABEL" --jq .number) || err "could not open an issue for $title"
      fi
      new_jobs+="$job"$'\n'
      echo "Opened #$n: $title (key $key${unreadable:+, log unreadable})"
    fi
  done 3<<<"$jobs"

  if ! [[ "${pr:-}" =~ ^[1-9][0-9]*$ ]]; then
    if [ -n "$range_note" ]; then
      echo "Rolling run, no single PR to comment on. $range_note"
    else
      echo "No merged PR behind ${sha:0:7}; no PR comment."
    fi
    return 0
  fi
  new_jobs=$(grep -v '^$' <<<"$new_jobs")
  if [ -z "$new_jobs" ]; then
    echo "Every failure of run $run was already open before #$pr merged: no PR comment."
    return 0
  fi
  marker="<!-- after-merge-alert run=$run -->"
  existing=$("$GH" api --paginate "repos/$REPO/issues/$pr/comments?per_page=100" \
    --jq ".[] | select(.user.login == \"$BOT\") | select(.body | contains($(jq -Rn --arg m "$marker" '$m'))) | .id") ||
    err "could not read the comments of #$pr"
  if [ -n "$existing" ]; then
    echo "#$pr already has the alert for run $run."
    return 0
  fi
  body="$marker
@$author \`$wf\` failed on main after this PR merged (${sha:0:7}): $url

Failed: $(paste -sd, - <<<"$new_jobs" | sed 's/,/, /g').

Please fix forward with a new PR. If main is red, an auto-revert may follow."
  "$GH" api --method POST "repos/$REPO/issues/$pr/comments" -f body="$body" >/dev/null ||
    err "could not comment on #$pr"
  echo "Commented on #$pr."
}

passed() {
  local wf=$1 url=$2 prefix nums n
  [ -n "$wf" ] && [ -n "$url" ] || usage
  prefix="After merge: $wf / "
  nums=$("$GH" api --paginate "repos/$REPO/issues?state=open&labels=$LABEL&per_page=100" \
    --jq ".[] | select(.pull_request == null and (.title | startswith($(jq -Rn --arg p "$prefix" '$p')))) | .number") ||
    err "could not list the open $LABEL issues"
  for n in $nums; do
    "$GH" api --method POST "repos/$REPO/issues/$n/comments" -f body="Green on main again: $url" >/dev/null ||
      err "could not comment on #$n"
    "$GH" api --method PATCH "repos/$REPO/issues/$n" -f state=closed -f state_reason=completed >/dev/null ||
      err "could not close #$n"
    echo "Closed #$n."
  done
  [ -n "$nums" ] || echo "No open $LABEL issues for $wf."
}

# Open issues of one workflow, as open_issues prints them.
groups_of() {
  local all
  all=$(open_issues) || return 1
  jq -c --arg p "After merge: $1 / " 'select(.title | startswith($p))' <<<"$all"
}

# Set the line starting <prefix> to <line> in the body of every issue in
# <groups>; an issue whose body already reads so is left alone.
edit_groups() {
  local groups=$1 prefix=$2 line=$3 n body new
  for n in $(jq -r .number <<<"$groups"); do
    body=$(body_of "$groups" "$n")
    new=$(set_line "$body" "$prefix" "$line")
    if [ "$new" = "$body" ]; then
      echo "#$n already says: $line"
      continue
    fi
    "$GH" api --method PATCH "repos/$REPO/issues/$n" -f body="$new" >/dev/null || err "could not update #$n"
    echo "Edited #$n: $line"
  done
}

# Post <body> on issue or PR <n> unless a comment there already carries <marker>.
comment_once() {
  local n=$1 marker=$2 body=$3 existing
  existing=$("$GH" api --paginate "repos/$REPO/issues/$n/comments?per_page=100" \
    --jq ".[] | select(.user.login == \"$BOT\") | select(.body | contains($(jq -Rn --arg m "$marker" '$m'))) | .id") ||
    err "could not read the comments of #$n"
  if [ -n "$existing" ]; then
    echo "#$n already has $marker."
    return 0
  fi
  "$GH" api --method POST "repos/$REPO/issues/$n/comments" -f body="$marker
$body" >/dev/null || err "could not comment on #$n"
  echo "Commented on #$n."
}

blame() {
  local run=$1 sha=$2 wf=$3 url=$4 line pr author marker groups n
  [[ "$run" =~ ^[1-9][0-9]*$ ]] && [[ "$sha" =~ ^[0-9a-f]{40}$ ]] && [ -n "$wf" ] && [ -n "$url" ] || usage
  line=$("$GH" api "repos/$REPO/commits/$sha/pulls" \
    --jq '[.[] | select(.merged_at != null)] | first | if . == null then "" else "\(.number) \(.user.login)" end') ||
    err "could not read the PR behind ${sha:0:7}"
  read -r pr author <<<"$line"
  [[ "${pr:-}" =~ ^[1-9][0-9]*$ ]] || err "no merged PR behind ${sha:0:7}"
  # One marker per culprit: a later rolling failure that bisects to the same
  # merge says nothing new.
  marker="<!-- after-merge-alert bisect=$sha -->"
  comment_once "$pr" "$marker" "@$author \`$wf\` failed on main in a rolling run ($url), and a bisect found this PR (${sha:0:7}) as the first merge it fails on: the merge before it passed when tested after the failure.

Please fix forward with a new PR. If AUTO_REVERT is on, a revert PR follows."
  groups=$(groups_of "$wf") || err "could not list the open $LABEL issues"
  if [ -z "$groups" ]; then
    echo "No open $LABEL issues for $wf."
    return 0
  fi
  edit_groups "$groups" "Culprit: " "Culprit: #$pr by @$author (bisect of run $url)"
  if [[ "$author" != *"[bot]" ]]; then
    for n in $(jq -r .number <<<"$groups"); do
      "$GH" api --method POST "repos/$REPO/issues/$n/assignees" -f "assignees[]=$author" >/dev/null 2>&1 || true
    done
  fi
}

note() {
  local run=$1 wf=$2 url=$3 text=$4 groups
  [[ "$run" =~ ^[1-9][0-9]*$ ]] && [ -n "$wf" ] && [ -n "$url" ] && [ -n "$text" ] || usage
  groups=$(groups_of "$wf") || err "could not list the open $LABEL issues"
  if [ -z "$groups" ]; then
    echo "No open $LABEL issues for $wf. $text"
    return 0
  fi
  edit_groups "$groups" "Bisect: " "Bisect: $text Run: $url"
}

outside() {
  local run=$1 sha=$2 wf=$3 url=$4 groups n text
  [[ "$run" =~ ^[1-9][0-9]*$ ]] && [[ "$sha" =~ ^[0-9a-f]{40}$ ]] && [ -n "$wf" ] && [ -n "$url" ] || usage
  text="No merge can be blamed, so nothing is reverted (DOR-5122): ${sha:0:7}, the merge before the suspect, passed earlier and fails now. Look for something outside the commits: the date, a service, a runner image, or an unstable test."
  groups=$(groups_of "$wf") || err "could not list the open $LABEL issues"
  if [ -z "$groups" ]; then
    echo "No open $LABEL issues for $wf. $text"
    return 0
  fi
  edit_groups "$groups" "Bisect: " "Bisect: $text Run: $url"
  for n in $(jq -r .number <<<"$groups"); do
    comment_once "$n" "<!-- after-merge-alert outside=$run -->" "$text

\`$wf\` stays red on main until someone fixes it. Run: $url"
  done
}

superseded() {
  local run=$1 wfid newest
  wfid=$("$GH" api "repos/$REPO/actions/runs/$run" --jq .workflow_id) || err "could not read run $run"
  [[ "$wfid" =~ ^[1-9][0-9]*$ ]] || err "unexpected workflow of run $run"
  # A re-run keeps its created_at, so this is the newest commit's run.
  newest=$("$GH" api "repos/$REPO/actions/workflows/$wfid/runs?branch=main&event=push&per_page=30" \
    --jq '[.workflow_runs[]] | sort_by(.created_at, .id) | last | .id // empty') || err "could not read the push runs"
  if [ -n "$newest" ] && [ "$newest" != "$run" ]; then
    # An old run may be past the 30 newest; either way it is not the newest.
    echo yes
  else
    echo no
  fi
}

case "${1:-}" in
  failed) [ $# -eq 5 ] || usage; failed "$2" "$3" "$4" "$5" ;;
  passed) [ $# -eq 3 ] || usage; passed "$2" "$3" ;;
  blame) [ $# -eq 5 ] || usage; blame "$2" "$3" "$4" "$5" ;;
  superseded) [ $# -eq 2 ] && [[ "$2" =~ ^[1-9][0-9]*$ ]] || usage; superseded "$2" ;;
  outside) [ $# -eq 5 ] || usage; outside "$2" "$3" "$4" "$5" ;;
  note) [ $# -eq 5 ] || usage; note "$2" "$3" "$4" "$5" ;;
  *) usage ;;
esac
