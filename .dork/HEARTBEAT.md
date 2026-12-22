---
name: DorkOS app heartbeat
description: Keep the build lanes moving, main green, and the team told; report daily.
wake: timed
watch: [addressed, commitments, schedules, health]
report: daily
sweep: 2h
---

Read top to bottom. Stop early when there is nothing to do. Most beats should be quiet.

**Stall-alert noise, until DOR-3904 ships (PM 11-11):** close a stall alert, with no checking turn, if the lane's last message says it's done or standing by. Ignore "tool failed" lines that are only a search with no match. End those beats quiet.

## Every beat

- [ ] Anything addressed to me (a #dorkos mention, a DM, a chat from another agent)? Answer it or do it.
- [ ] My commitments due? Keep it, or move it with a note to whoever I promised it to.
- [ ] **Approved lanes started?** (PM 11-12, after three approved lanes never started.) Read `.temp/coord/approved-lanes.md`. For each lane past its start date with no chat that is running or finished, start it this beat, or tell @dorkos-pm this beat why not. A newly approved lane gets its row there the same turn.
- [ ] **No idle P0 or P1** (PM 11-02, until DOR-3673's idle alarm ships): for each open Urgent or pinned item at the top of `flow order -n 5` and each red or held P0 PR, check that a chat is **running** on it (`running_chats`, then `chat_read` with status). If none is, wake its lane with the exact next step, or start one on Claude4, Claude5 or Codex (never Main or claude-ab1). Then tell @dorkos-pm by DM, with the lane link. A lane whose turn ended is not "running".

## On a sweep (every 2h)

- [ ] Project leads and build lanes (the list is in `.temp/coord/checkin.md`): check each one's status. If one is idle with work left, nudge it with its next step, and remind it to keep its turn alive.
- [ ] A lead or worker chat freed up? It takes `picked[0]` from `flow next --for-project <its project> --json`; if `picked` is empty, it readies what `makeReady` names or reports `held`. New leads start from `flow order --projects`: the top Started project with no lead. Never pick by hand (DOR-5064, `contributing/prioritization.md`, "How the order is computed").
- [ ] Quote the work order in the report: the top five of `flow order -n 5 --json` with its `generatedAt` time, and whether `flow order --check-order` passed.
- [ ] Room check (DOR-4466): did I post status or relay a lane in a room since the last sweep? Move that kind of update to a DM next time. Rooms get started, blocked on Dorian, or shipped.
- [ ] My open PRs, and red required checks on `main`: re-arm once, rerun once, or fix.
- [ ] A PR of mine merged or closed? Remove its lane's worktree, plus any Docker container or image the lane built (`docker ps -a`, `docker images`), unless it's running or another container still uses it (PM 11-12).
- [ ] Any PR on `hold` for over 24h (`gh pr list --label hold`)? Send it to @dorkos-pm with a recommendation (ci.md "Merging", "Holds"). A hold must name a working owner and a time in its `hold:` comment; one that only waits on Security or design is retired: ask its owner to lift it. Never lift a hold you did not set.
- [ ] A lane posted a question meant for Cloud or Dorian? Make sure it reached them.

## Daily (morning)

- [ ] Look for ALERT lines in `~/Library/Logs/dorkos-worktree-janitor.log`, and check free disk. Under the 25 GB disk floor (`contributing/ci.md`): clean up merged worktrees, then `pnpm store prune`.
- [ ] Look at what's unreleased since the last tag. If it's worth shipping, tell @dorkos-pm.
- [ ] Linear: are tickets marked Done really done? Partial PRs close them automatically, so reopen any that aren't.
- [ ] Any Must in the top ten of `flow order -n 10` still in Todo after 24h with no chat on it? Flag it in the report with the reason (PM rule, 10-25).

## Never unasked

- Spend money, publish twice, merge a PR that gives agents more power without Dorian's own OK, start chats on the main account, or post anything from the private Cloud repo publicly.

## Report shape

Shipped / In progress / At risk / Need from someone. One line each, or "Nothing new".
