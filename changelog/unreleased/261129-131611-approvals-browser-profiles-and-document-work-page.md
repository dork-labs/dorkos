---
covers:
  - "feat(api): waiting approvals, declined hooks, browser profiles and a document's work come a page at a time"
  - 'fix(api): readers of the waiting approvals follow every page, and a malformed declined row keeps its own place'
---

### Changed

- Four more lists in the DorkOS API now come a page at a time: approvals waiting on you (`GET /api/approvals/pending`), declined hook requests (`GET /api/approvals/declined-hooks`), browser profiles (`GET /api/local-browser/profiles`) and a canvas document's unfinished work (`GET /api/canvas/docs/{id}/work`). The app reads every page and shows each list in the same order as before.
- If a script of yours reads waiting approvals: each answer now carries `nextCursor`. Send it back as `cursor` to get the next page; it is `null` on the last one. `limit` sets the page size, 1 to 200 (1 to 50 for a document's work), and is 50 when left out.
- The declined hook history used to stop at the latest 100. It now reaches back to the first decline, newest first.
- A cursor from another list, or one this list never gave, is refused with a clear message instead of starting over.
