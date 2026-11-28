---
covers:
  - 'feat(cloud-api): the front door of a cloud home, and what wakes one (DOR-5464)'
---

### Added

- `@dork-labs/cloud-api` now spells out the front door of your DorkOS in the cloud. It names the paths only the front door answers, the two paths a computer may reach without your sign-in, and the front door's two cookies, which your DorkOS never logs or passes on. It adds three refusals, `sign_in_required`, `hub_starting_failed` and `hub_unavailable`, and an optional `serving` field in the health answer. An older copy still reads everything it read before, and an older app shows the new refusals as a plain error. Nothing in the app uses these yet, so nothing you see changes (DOR-5464).

### Changed

- The contract's list of what wakes a sleeping DorkOS in the cloud now says how often each wake may start it. You, a page read and a computer may each start it at most once a minute and 30 times an hour. A request for an agent wakes it only when it comes from you (DOR-5465).
- The contract now says your DorkOS in the cloud stays awake for at least a minute after the last request it served. If it stops with an error, it is started again up to three times in a row; after that it waits for the next wake (DOR-5465).
