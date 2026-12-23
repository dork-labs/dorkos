---
id: 261223-040000
title: The gate-start alarm fits its 120 s tick - one shared wait, no wait for heals, a 100 s budget, one retry
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

On Dec 23 an hourly tick ran past the 120 s limit of the skill's shell call and printed nothing.
Two other ticks that day were lost to TLS handshake timeouts. #5987 (ledger 261222-150000) had added a 30 s
wait before rereading any head that seemed to miss a gate. The heal check called the same read for
every superseded head, and a superseded head always misses gates (the new push cancelled them), so
each one waited 30 s too. The PR's current head was also read twice when it both healed and was
judged.

Now:

- Heads whose first read misses a gate wait together, once, after every PR is read, and then get the
  second look (by sha, by branch, then check-runs).
- A heal is judged from one read. A wrong answer there only adds or drops a `healed:` line.
- Past `BUDGET_SEC` (100 s) the tick stops with exit 2 ("could not finish"), which never reads as
  all clear. It no longer gets cut off with no output.
- Every GitHub call is retried once after `RETRY_SEC` (5 s). Output is printed only on success.
- A PR not updated since the start of the last tick's window is not read, since it has no push in
  either window.
- `SINCE` (the last tick that read GitHub, kept by the wrapper) moves every window's start back
  over the ticks that failed since, up to a day. Without it, a tick that failed left its window
  unjudged for good, a gap in the stateless design that predates this change (DorkOS Code, Dec 23).
  The `updated_at` skip uses the same widened start, so it never drops a PR the tick judges.

Pinned in `scripts/test-gate-start-alarm.sh` (60 pass): two suspect heads share one 30 s wait and both
are named; a heal waits for nothing; a clean tick waits for nothing; a wait that would pass the budget
exits 2 with no `never ran`; budget 0 exits 2 naming where it stopped; a call that fails once is
retried; one that fails twice exits 2; the `updated_at` skip holds both ways; a head pushed in a
failed tick's window is named by the next tick given `SINCE`, and not twice when the tick before was good. Live run on Dec 23 with
14 open PRs: 46 s, exit 3.

Evaluate Dec 30: no tick that week ends with no output, and the ticks' exit-2 lines are TLS-style
failures or budget stops, not a cut-off.
