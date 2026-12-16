---
id: 261208-155500
title: Desktop Smoke's live-site browser legs run daily, not on every push
kind: incident-fix
status: proposed
actor: agent
gates: [wf.desktop-smoke.packaged-runtime]
prs: []
hypothesis:
  metric: gate.wf.desktop-smoke.packaged-runtime.failure_rate
  baseline: 0.5
  baseline_source: 'Dec 7 2026: 3 of about 6 Desktop Smoke push runs on main failed in the public Chrome proof (runs 47825514749, 47840342253, 47851188640), at the live-site legs: "That site didn’t respond" and "did not reach its expected page". The packaged-runtime smoke and the local echo leg passed in each.'
  target: 0.1
  after_days: 14
ratchet-release: []
field-changes: []
---

The public Chrome proof (`apps/desktop/scripts/local-browser-ci/public-chrome.mts`) visits three
pages: a local echo server, browserscan.net's bot check and GoDaddy's sign-in page. The last
two are live third-party sites, and on Dec 7 they failed half the push runs on main without
any change on our side. A push run's red reaches auto-revert and after-merge-alert, so a live
site's bad minute can revert a good merge or page its author.

The live legs now run only when `DORKOS_PUBLIC_CHROME_LIVE_SITES=1`. `desktop-smoke.yml` sets it
on scheduled runs and on manual runs unless the `live_sites` input is off, and adds a daily
schedule (06:23 UTC) in its own concurrency group, so it never replaces a pending push run.
Push runs keep the echo leg, which proves the same identity, handoff, quit and cookie path
against a page we control. The handoff's Stop is proven in the GoDaddy leg, so it is now proven
daily rather than on every push; `result.json` records `liveSites` and says so.
Scheduled runs revert nothing and alert no author (both read push runs only); the red-main
alarm opens a `main schedule is red: Desktop Smoke` issue after 2 red scheduled runs in a row
(ledger 261208-154120).

Cost: one extra macOS run a day (~6 minutes).

Evaluate Dec 22: Desktop Smoke runs on main (push and the one daily run) fail under 10% of the time, and the daily
run's live legs pass on most days. If the live legs are red most days, they no longer prove
anything and should be retired or pointed at a page we host.
