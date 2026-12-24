---
id: 261223-222053
title: The daily release dispatches the post-publish check itself, once per publish run's finish while a check is due
kind: experiment
status: proposed
actor: agent
gates:
  - wf.daily-release.postpub-due
  - wf.daily-release.postpub-wake
prs: []
hypothesis:
  metric: tracked.release-postpub-verdict-minutes
  baseline: 76
  baseline_source: 'v0.161.0 (Dec 23 2026): the GitHub release was published at 20:56:19Z, the last publish run (Update Homebrew Formula) finished at 20:58:01Z, and no release-postpub run started until a person dispatched run 51450420946 at 22:12:17Z (76 minutes). Its one workflow_run (51429385167, from the community image tag push) came at 20:20Z, before the release was out; the desktop, Docker and Homebrew runs were all dispatched by github-actions[bot], so their finish started none; and the :43 cron did not fire between 18:13Z and 22:12Z. v0.159.0 on Dec 22 went the same way (hand dispatch 51165641946).'
  target: 15
  after_days: 14
ratchet-release: []
field-changes: []
---

Every release gets its post-publish check within minutes of its last publish run, with no
person, even when GitHub drops the hourly ticks.

Why it was missed: GitHub starts no `workflow_run` for a run that `GITHUB_TOKEN` dispatched,
and no `release: published` for a release `GITHUB_TOKEN` published. `daily-release` dispatches
the desktop release, the Docker image and the Homebrew formula with `GITHUB_TOKEN` (the
merge-tail app has no Actions: write yet), so of `release-postpub.yml`'s wakes only the
community image's tag push and the cron were left, and the cron fires a few times a day.
`daily-release` itself wakes many times an hour through its own `workflow_run` sources.

- `scripts/release/release-postpub.sh wake`, read-only: `wake=true` only when `due` (asked as
  an event asks, so a FAIL is re-checked) says `true` or `record`; `update-homebrew.yml` has a
  dispatch on main since the release was published (before that the Homebrew row fails on the
  old formula); none of the five publish workflows has a run going (its finish is the next
  wake); and `release-postpub.yml` has no run created since T, the later of `published_at` and
  the newest publish run's finish. So each publish finish gets at most one check, as the
  `workflow_run` trigger meant, and a PASS (marker artifact or marker comment) ends the wakes.
  A failed read is a warning and no wake, never a red release run; `due`'s own error lines are
  left to `release-postpub.yml` to raise.
- `daily-release.yml`: `postpub-due` (after `advance`, live only, never on a rehearsal;
  contents, issues and actions read) runs it; `postpub-wake` (actions write only, no checkout,
  no script) runs one literal `gh workflow run release-postpub.yml --repo "$REPO" --ref main`.
  A `GITHUB_TOKEN` dispatch does start a run, and nothing waits on that run's finish.
- `release-postpub.yml` is unchanged apart from its header; its `due` already says due on a
  hand dispatch. The cron stays as the net, and the 24-hour alarm stays its own.
- Fixtures: `scripts/test-release-postpub.sh` (the wake cases, Dec 23 replayed: one dispatch,
  none once it shows, none after a PASS, a FAIL re-checked only after a new publish finish) and
  `scripts/test-daily-release.sh` (the two jobs' shape and permissions).

Measure: on the next 5 releases, minutes from the release's `published_at` to the first
release-postpub PASS or FAIL comment, with no hand dispatch (target under 15 on every one), and
`workflow_dispatch` runs of `release-postpub.yml` by github-actions[bot] per release (expected
1 to 3).

Revert if one release gets more than 6 dispatches from `postpub-wake`, if a dispatched check
records a FAIL that the next publish finish turns into a PASS (it ran too early), or if
`postpub-due` turns a `daily-release` run red.
