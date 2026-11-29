---
covers:
  - 'feat(api): access changes and what an agent may use through an API key come a page at a time'
---

### Changed

- Three more lists in the DorkOS API now come a page at a time: the access changes agents made on your apps (`GET /api/connectors/access-changes`), and, for scripts that use a personal API key, the accounts an agent may use (`GET /api/connectors/accessible`) and one account's operations (`GET /api/connectors/accessible/{connectionId}/operations`).
- Each answer now carries `nextCursor`. Send it back as `cursor` to get the next page; it is `null` on the last one. `limit` sets the page size, 1 to 200, and is 50 when left out. Before, a script got every account and every operation in one answer.
- In the generated API client, those two API key reads are now named `connectors.listAccessible` and `connectors.listAccessibleOperations` (they were `connectors.getAccessible` and `connectors.getAccessibleOperations`).
- `dorkos connections list` and `dorkos connections schema` read every page, so they still show the whole list.
- A cursor from another list, or from another agent's list, is refused with a clear message instead of starting over.
