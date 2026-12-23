---
name: DorkOS app heartbeat
description: Keep the project leads moving and main green; report daily.
wake: events
watch: [addressed, commitments, schedules, health]
report: daily
sweep: 2h
---

Read top to bottom. Stop early when there is nothing to do. Most beats should be quiet.

How we work together: working-as-a-team. Merging: landing-prs. Leads and worker chats: leading-projects. This Mac: sharing-the-mac.

**Stall-alert noise, until DOR-3904 ships (PM 11-11):** close a stall alert, with no checking turn, if the chat's last message says it's done or standing by. Ignore "tool failed" lines that are only a search with no match. End those beats quiet.

## Every beat

- [ ] Anything addressed to me (a #dorkos mention, a DM, a chat from another agent)? Answer it or do it.
- [ ] My commitments due? Keep it, or move it with a note to whoever I promised it to.
- [ ] **Approved worker chats started?** (PM 11-12, after three approved ones never started.) Read `.temp/coord/approved-lanes.md`. For each row past its start date with no chat that is running or finished, start it this beat, or tell @dorkos-pm this beat why not. A newly approved one gets its row there the same turn.
- [ ] **No idle P0 or P1** (PM 11-02, until DOR-3673's idle alarm ships): for each open Urgent or pinned item at the top of `flow order -n 5`, check that a chat is **running** on it (`running_chats`, then `chat_read` with status). If none is, wake its lead with the exact next step, or start one. Then tell @dorkos-pm by DM, with the link. A chat whose turn ended is not "running".

## On a sweep (every 2h)

- [ ] Project leads (the list is in `.temp/coord/checkin.md`): check each one's status. If one is idle with work left, nudge it with its next step.
- [ ] A lead or worker chat freed up? It picks by leading-projects. A new lead goes to the top Started project with no lead.
- [ ] Quote the work order in the report: the top five of `flow order -n 5 --json` with its `generatedAt` time, and whether `flow order --check-order` passed.
- [ ] Red required checks on `main` that `ci-auto-revert` didn't undo? Make sure whoever broke it is fixing it.

## Daily (morning)

- [ ] Look for ALERT lines in `~/Library/Logs/dorkos-worktree-janitor.log`, and check free disk. Under the floor (sharing-the-mac): clean up merged worktrees, then `pnpm store prune`.
- [ ] Look at what's unreleased since the last tag. If it's worth shipping, tell @dorkos-pm.
- [ ] Linear: are tickets marked Done really done? Partial PRs close them automatically, so reopen any that aren't.
- [ ] Any Must in the top ten of `flow order -n 10` still in Todo after 24h with no chat on it? Flag it in the report with the reason (PM rule, 10-25).

## Report shape

Shipped / In progress / At risk / Need from someone. One line each, or "Nothing new".
