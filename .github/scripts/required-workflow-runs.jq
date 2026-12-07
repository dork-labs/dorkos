# required-workflow-runs.jq: finds the runs of the workflows an organization
# ruleset can require by their workflow ids, never by name.
#
# Ruleset 28474099 ("Require workflows to pass", an organization rule) requires
# .github/workflows/pr-gates.yml, not-held.yml and release-window.yml from main.
# While it is on, in evaluate mode too, GitHub runs the ruleset's own copy of
# each on pull requests and merge groups, and the repository's own copy stops
# running there. The ruleset copy has its own workflow id, with the same name,
# the same path and this repository (1155842647). So
# `actions/workflows/<file>/runs` lists only the repository's copy, and a name
# cannot tell the two copies apart (found Dec 1, 2026).
#
# The ids below are the one place either copy is named. A re-run acts on both
# copies. A decision counts the ruleset copy's runs when there are any (it is
# the copy the ruleset requires), else the repository copy's. If the ruleset
# is re-created, its copies get new ids: read them from a PR head's runs
# (`actions/runs?head_sha=<sha>`, `workflow_id` of the run with that name) and
# update them here.
#
# Load it with `jq -L .github/scripts 'include "required-workflow-runs"; ...'`.
# Used by .github/workflows/security-verdict.yml,
# scripts/release-window-check.sh (rerun-list), required-check-state.jq
# (queue-reentry.sh, release-window-enqueue.sh) and
# scripts/release-gate.sh (which reads main's copy through the API).
# Fixtures: scripts/test-required-workflow-runs.sh.

def required_workflows: {
  "pr-gates":       {repo: 428209666, ruleset: 436948047},
  "not-held":       {repo: 428192937, ruleset: 436948046},
  "release-window": {repo: 428197485, ruleset: 436948048}
};

# The workflow ids of $name's two copies: what a re-run may act on.
def rerun_ids($name): required_workflows[$name] | [.repo, .ruleset];

# Of an array of runs (REST workflow_run objects), the runs of $name's copies.
def runs_of($name):
  rerun_ids($name) as $ids | map(select(.workflow_id | IN($ids[])));

# Of an array of items whose workflow id `f` gives, the ones whose results
# count for $name: the ruleset copy's when any item is from it, else the
# repository copy's. Items from any other workflow never count.
def counted($name; f):
  required_workflows[$name] as $w
  | (if any(.[]; f == $w.ruleset) then $w.ruleset else $w.repo end) as $id
  | map(select(f == $id));

# Up to $max finished runs of $name's copies that did not pass, newest first,
# as run ids: what security-verdict.yml re-runs after a pass.
def unpassed_reruns($name; $max):
  runs_of($name)
  | map(select(.status == "completed"
               and (.conclusion | IN("success", "skipped", "neutral") | not)))
  | sort_by(.created_at) | reverse | .[:$max] | map(.id);
