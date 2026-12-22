---
id: 261221-185230
title: The Community attach waits in its own job for the daily release's draft
kind: incident-fix
status: proposed
actor: agent
gates:
  - wf.publish-community.build-and-publish
  - wf.publish-community.attach-to-release
prs: []
hypothesis:
  metric: gate.wf.publish-community.attach-to-release.failure_rate
  baseline: 1
  baseline_source: "publish-community.yml attempt 1 failed in 'Wait for the draft release and attach the signed manifest' on all five of v0.155.0 to v0.158.1 (runs 50129466577, 50312875303, 50545253714, 50702645956, 50855792223); each passed only on a hand re-run. The draft did not exist yet: daily-release's surfaces step creates it after npm publish, and its wait ended first. v0.157.0: SURFACES at 22:29:54Z (tag push ~22:01Z). v0.158.0: wait 00:57:59-01:08:08Z, SURFACES at 01:11:52Z (run 50705777558), re-run found the draft at 01:28:38Z and uploaded both assets at 01:28:40-42Z, 20 minutes before publication at 01:48:50Z. v0.158.1: wait 17:33:33-17:43:42Z, SURFACES at 17:56:03Z (run 50863219243). The release's created_at (16:14:17Z) is its tagged commit's date, not the draft's."
  target: 0
  after_days: 14
ratchet-release: []
field-changes: []
---

The Community attach finds the draft on the first try on the next two releases, with no re-run.

The cause was timing, not visibility. `gh release view` finds a draft with
GITHUB_TOKEN (gh's FetchRelease races `GET /releases/tags/{tag}` with a
GraphQL `release(tagName:)` draft lookup; the v0.158.0 re-run found and
uploaded to the draft before it was published). The 30 x 20 s wait inside
build-and-publish ended about 17 minutes after the tag push, and the daily
release creates the draft about 30 to 40 minutes after it.

- The attach moves to its own job, `attach-to-release`: contents: write only,
  the same strict tag guard and `v*` job condition. It downloads the manifest
  and bundle build-and-publish already attested and verified, and uploaded as
  the workflow artifact (now before the attach, not after). The workflow file,
  its trigger and the attestations' signer and source ref are unchanged.
- `scripts/publish-community-wait-for-release.sh` waits up to two hours (120 x 60 s),
  matching tag_name exactly in the paginated release list (drafts included),
  refuses two releases for one tag, and still refuses to create a release.
  `scripts/test-publish-community-wait-for-release.sh` covers it.
- A hand re-run now re-runs only the attach job, never the image build.

Measure: attempt 1 of attach-to-release on the next two releases (target: both
pass, no re-run). Revert if a release's draft routinely comes later than two
hours, so the job only holds a runner and still fails; then the draft should
come from the cut or tag step instead.
