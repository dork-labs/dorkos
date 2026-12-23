---
id: 261222-211331
title: 'pr-create-guard holds only dork-labs/dorkos to open-pr.sh'
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

`pr-create-guard.mjs` refused every `gh pr create`, whatever repository it aimed at. Its job is this repo's road (`scripts/open-pr.sh`), but a session started in dorkos runs these hooks everywhere, so on Dec 22 it stopped a dorkos agent from opening dork-labs/marketplace#221, whose own rule is `gh pr create`; another agent had to open it. The guard now refuses only a create aimed at dork-labs/dorkos: a `-R`/`--repo` or `GH_REPO` naming it (any case, `owner/name`, `host/owner/name` or a URL), or none while any git remote of the folder the command runs in (payload cwd plus every `cd` before it) points at it. Unknown still fails closed: an unreadable `-R` or `GH_REPO`, an unresolvable `cd`, or a folder git can't list remotes for counts as dorkos. The REST create endpoint follows the same rule for `{owner}/{repo}` and a literal owner/name; the GraphQL `createPullRequest` mutation stays refused everywhere, since its target is an opaque id.

Baseline: a create aimed at another dork-labs repo from a dorkos session was refused every time (no fixture allowed one). Target: the pr-create fixtures pass (95 to 124 cases), including real-repo cases for a marketplace checkout (allowed), a dorkos checkout and a fork with a dorkos upstream (refused), and no refused marketplace or loop PR open by the evaluation date, 2027-01-05. Nothing on the pipeline's timings should move. Revert if a dorkos PR opens without open-pr.sh through a spelling the fixtures miss.
