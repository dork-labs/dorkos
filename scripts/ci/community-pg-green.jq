# community-pg-green.jq — did the space server's Postgres suite pass on this commit?
#
# Input: {sha, runs: [{id, event, status, conclusion, head_branch, head_sha, display_title,
#   jobs: [{name, status, conclusion}]}]}, the test.yml runs at `sha` and the latest attempt of
#   each run's jobs. Output: one line, `PASS <run id>` or `FAIL <reason>`.
#
# Counts only a run that tested this commit as a verdict on main: a `push` to main (the rolling
# run) or a `schedule` canary, on this exact commit. Never a pull request, a merge-queue build
# or any dispatch: a bisect dispatch posts on main's head while it tests an older merge.
# A suite that has not finished is a FAIL, not a wait.
def verdict_runs($sha):
  [.runs[]
    | select(.event == "push" or .event == "schedule")
    | select(.head_branch == "main" and .head_sha == $sha)
    | select((.display_title // "") | startswith("bisect ") | not)];

.sha as $sha
| verdict_runs($sha) as $runs
| [$runs[] | . as $run | .jobs[]? | select(.name == "community-pg") | {run: $run.id, status, conclusion}] as $jobs
| if ($runs | length) == 0 then
    "FAIL no push or canary run of test.yml on main has tested \($sha)"
  elif ($jobs | length) == 0 then
    "FAIL no community-pg job in the test.yml runs on \($sha)"
  elif any($jobs[]; .status == "completed" and .conclusion == "success") then
    "PASS \(first($jobs[] | select(.status == "completed" and .conclusion == "success")).run)"
  elif any($jobs[]; .status != "completed") then
    "FAIL community-pg has not finished on \($sha); run this job again once it has passed"
  else
    "FAIL community-pg did not pass on \($sha) (\([$jobs[].conclusion] | unique | join(", ")))"
  end
