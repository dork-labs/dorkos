---
covers:
  - 'feat(api): scheduled tasks and runs, to-dos, promises, folders, commands, the team, projects, checkouts and what cannot wake come a page at a time (DOR-4982)'
  - 'fix(api): every promise pages, with no cap, and the qualify script reads the whole roster (DOR-4982)'
---

### Changed

- Ten lists in the DorkOS API now come a page at a time: scheduled tasks (`GET /api/tasks`) and their runs (`GET /api/tasks/runs`), to-dos (`GET /api/todos`), agents' promises (`GET /api/todo-promises`), the folders in a folder (`GET /api/directory`), slash commands (`GET /api/commands`), the team (`GET /api/team`), projects (`GET /api/projects`), the checkouts on disk (`GET /api/workspaces/disk-checkouts`) and the schedules and heartbeats that cannot wake (`GET /api/heartbeats/wakers-off`). The app reads every page and shows each list in the same order as before.
- If you call these lists from your own scripts: each answer now carries `nextCursor`. Send it back as `cursor`, with the same filters, to get the next page; it is `null` on the last one. `limit` sets the page size, 1 to 200, and is 50 when left out. Scheduled tasks used to come back as a bare list; they now come in `tasks`. Runs now come in `runs`, and `offset` is refused: page with `cursor`. For to-dos and promises, `limit` is now the page size, not the most the whole list holds.
- `dorkos task list` reads every page for you, and `dorkos task runs --limit` follows pages until it has that many.
- Something added or removed while you read the pages can show up twice or be skipped. Runs go newest first, so a run that starts while you read is never repeated.
- A cursor from another list, or one read with other filters, is refused with a clear message instead of starting over. A cursor for runs works only for the caller it was given to, since an agent reads only its own schedules' runs.
