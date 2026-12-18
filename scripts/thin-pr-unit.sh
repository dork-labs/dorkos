#!/usr/bin/env bash
# Run one shard of a thin plan's unit tests and record what happened, for the
# thin pull request shadow lane (DOR-5579 step 4, ledger 261216-123440).
# check-thin-pr-shadow.yml's unit job runs this with the plan scripts/thin-pr-plan.sh
# wrote.
#
# IT NEVER FAILS. It exits 0 whatever the tests do, so a red test shows in the
# evidence and never on the pull request. GitHub runs a `run:` step under
# `bash -eo pipefail`, where a failing pipeline would end the step before its
# exit code was written down; this script has its own shell and handles every
# exit code itself.
#
# WHAT IT RECORDS, in <out>/unit-timing.json:
#   exit_code   the runner's exit code (124 when the time limit stopped it;
#               null when nothing ran: no plan, or nothing in it to run)
#   timed_out   true when THIN_TIMEOUT stopped it, so a slow plan still has a
#               time on record instead of a cancelled job with none
#   seconds     wall time of the run, the build of what the suites import
#               included
#   whole       [{package, why}]: the packages scripts/pr-related-tests.sh ran
#               whole instead of by import, read from its log
#   chosen      ["<dir>\t<test>"]: every test file the import graph chose, from
#               a wrapper around scripts/related-tests.mjs
# and the runner's output in <out>/unit.log.
#
# THE RECORD IS UNTRUSTED. This runs the pull request's own code, which can
# rewrite <out> before the upload. Read pass or fail from the job and the
# queue, not from here; plan.json comes from the separate plan job.
#
# Usage: scripts/thin-pr-unit.sh <plan.json> <shard k/n> <out dir>
#   PR, PR_HEAD: recorded beside the result.
#   THIN_TIMEOUT (default 30m), THIN_RUNNER (default
#   `bash scripts/pr-related-tests.sh`) and THIN_RELATED (default
#   `node scripts/related-tests.mjs`) are for scripts/test-thin-pr-plan.sh.

set -uo pipefail

note() {
  echo "thin-pr-unit: $1"
}

if [ $# -ne 3 ]; then
  note 'usage: thin-pr-unit.sh <plan.json> <shard k/n> <out dir>'
  exit 0
fi
planfile=$1
shard=$2
out=$3
root=$(pwd)
mkdir -p "$out" || exit 0
: >"$out/unit.log"
: >"$out/chosen.tsv"

record() {
  local code=$1 timed_out=$2 started=$3 finished=$4
  jq -nc --arg shard "$shard" --argjson code "$code" --argjson timed_out "$timed_out" \
    --argjson started "$started" --argjson finished "$finished" \
    --arg pr "${PR:-}" --arg head "${PR_HEAD:-}" \
    --rawfile log "$out/unit.log" --rawfile chosen "$out/chosen.tsv" \
    --argjson packages "$(jq -c '.unit.packages // []' "$planfile" 2>/dev/null || echo '[]')" \
    '{pr: (if $pr == "" then null else ($pr | tonumber? // null) end), pr_head: $head,
      shard: $shard, exit_code: $code, timed_out: $timed_out,
      started: $started, finished: $finished, seconds: ($finished - $started),
      packages: $packages,
      whole: [$log | split("\n")[] | capture("^pr-related-tests: (?<package>[^ ]+) runs its whole suite: (?<why>.*)$")?],
      chosen: ($chosen | split("\n") | map(select(length > 0)) | unique)}' >"$out/unit-timing.json" ||
    note 'could not write unit-timing.json'
}

# Nothing ran: exit_code null, so a reader leaves these runs out of the time
# measure instead of counting them as fast green ones.
now=$(date -u +%s)
if ! files=$(jq -ce '.unit.files | select(type == "array" and length > 0)' "$planfile" 2>/dev/null); then
  echo 'no plan, or the plan has no unit files; nothing ran' >"$out/unit.log"
  record null false "$now" "$now"
  exit 0
fi
# One argument holds the whole list, and Linux caps one at 128 KiB.
if [ ${#files} -gt 100000 ]; then
  echo "the plan's file list is ${#files} bytes, over what one argument can carry; nothing ran" >"$out/unit.log"
  record null false "$now" "$now"
  exit 0
fi
PACKAGES=$(jq -r '.unit.packages | join(" ")' "$planfile")
DIRS=$(jq -r '.unit.dirs | join(" ")' "$planfile")
export PACKAGES DIRS

# The wrapper pr-related-tests.sh calls for each package's graph: it passes the
# chosen tests through and writes each down with its package directory.
wrapper=$out/related-tee.sh
cat >"$wrapper" <<'EOF'
#!/usr/bin/env bash
set -o pipefail
${THIN_RELATED_CMD} "$@" | while IFS= read -r test; do
  printf '%s\n' "$test"
  printf '%s\t%s\n' "${PWD#"$THIN_ROOT"/}" "${test#"$PWD"/}" >>"$THIN_CHOSEN"
done
EOF
export THIN_RELATED_CMD=${THIN_RELATED:-node $root/scripts/related-tests.mjs}
export THIN_ROOT=$root THIN_CHOSEN=$out/chosen.tsv
export RELATED_TESTS="bash $wrapper"

# GNU timeout is on every Linux runner; a Mac running the fixture suite may
# have it as gtimeout, or not at all, and then runs with no limit.
limit=()
if command -v timeout >/dev/null 2>&1; then
  limit=(timeout "${THIN_TIMEOUT:-30m}")
elif command -v gtimeout >/dev/null 2>&1; then
  limit=(gtimeout "${THIN_TIMEOUT:-30m}")
fi

started=$(date -u +%s)
# shellcheck disable=SC2086 # THIN_RUNNER is a command line on purpose.
"${limit[@]+"${limit[@]}"}" ${THIN_RUNNER:-bash scripts/pr-related-tests.sh} "$shard" "$files" >"$out/unit.log" 2>&1
code=$?
finished=$(date -u +%s)
cat "$out/unit.log"

timed_out=false
[ "$code" -ne 124 ] || timed_out=true
record "$code" "$timed_out" "$started" "$finished"
note "shard $shard exited $code in $((finished - started))s (timed out: $timed_out). This never gates; the artifact records it."
exit 0
