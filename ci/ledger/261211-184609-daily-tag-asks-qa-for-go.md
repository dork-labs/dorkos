---
id: 261211-184609
title: When the daily tag waits for QA's GO, a release-ok issue asks QA for it
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

After 261211-165252 the daily `tag` step waits until the release gate says
SHIP, and the gate checks QA's GO last. A wait for the GO alone showed only in
the run summary, so nobody heard of it and a release could sit at WAIT for good
(DOR-5689 review, PM decision of Dec 11).

The plan job now reads its decision with `scripts/release/qa-go-ask.sh parse`
and outputs `qa_go` (`<X.Y.Z> <P>`) only when the tag waits for the GO and
nothing else, with the version and P agreeing. A new `qa-ask` job, with the
run's own token and `issues: write` only, finds the open `release-ok` issue
titled `QA GO needed: v<X.Y.Z> at <P>` or opens it, and links it from the run
summary. The gate reads GO comments on those same issues, so QA answers there;
QA's heartbeat reads open ones. The body never holds the GO line itself. It
skips on a rehearsal and when the release is not live, like `advance`. No new
secret and no call out of GitHub.

The GO comment must now also carry DorkOS QA's agent provenance line (PM, Dec 11): every agent posts through the same GitHub login, so the author check alone passes for any agent. It catches a process mistake, not a forgery.

When there is no GO for this P but there is one for this version at another commit (PM, Dec 11: #5538 merged after 0.151.0's P while the release waited), the gate now says so: it names the commit QA checked and every PR that merged after it, and asks QA to check the new P or the release to go back. Main is not frozen for a release (ledger 261206-013548 keeps MERGE_FREEZE for incidents); the exact-P GO already refuses, and this makes the refusal say why.

No required check, trigger or timing changes: hygiene. Revert if it opens a
second issue for a version and P that already has an open one, or opens one
when the tag waits for anything but the GO.
