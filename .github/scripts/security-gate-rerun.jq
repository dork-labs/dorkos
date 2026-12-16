# security-gate-rerun.jq: which security-gate run security-review-initialize
# re-runs after it writes a verdict (the "Re-run security-gate for this head" step).
#
# The runs are listed by head sha, and a sha is not a pull request: anyone can
# open a fork PR at the same commit, and its security-gate run would then be the
# newest one on that sha. The step re-ran that run and left this PR's red gate
# alone (Security's Should on #5394 and marketplace #215, Dec 12, 2026). So only a
# run from this repository's branch that GitHub links to this PR counts. A fork
# PR's runs carry no linked PR, so a dispatched fork PR's gate is re-run by hand.
#
# Input: the `actions/workflows/security-gate.yml/runs` response.
# Output: `id<TAB>status<TAB>conclusion` of the newest such run, or nothing.
#
# Load it with `jq -L .github/scripts --arg repo <owner/name> --argjson pr <n>
# 'include "security-gate-rerun"; newest_gate_run($repo; $pr)'`.
# Fixtures: .github/scripts/security-gate-rerun.test.mjs.

def newest_gate_run($repo; $pr):
  [.workflow_runs[]?
    | select(.head_repository.full_name == $repo)
    | select(any(.pull_requests[]?; .number == $pr))]
  | sort_by(.created_at)
  | last
  | select(. != null)
  | [.id, .status, (.conclusion // "")]
  | @tsv;
