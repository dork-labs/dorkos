---
covers:
  - 'feat(api): describe the mini app data, lifecycle and rooms routes in the API document'
---

### Changed

- The address a mini app uses to mark a room thread read now names a thing instead of an action. The app already uses the new one, and a mini app's own code still calls `api.rooms.markRead()` as before. The old address now answers "not found".

  | Before                                                           | Now                                                                     |
  | ---------------------------------------------------------------- | ----------------------------------------------------------------------- |
  | `PUT /api/extensions/{id}/rooms/{roomId}/threads/{entryId}/read` | `PUT /api/extensions/{id}/rooms/{roomId}/threads/{entryId}/read-cursor` |

- Who may use it and what it does have not changed. Only the person, in their own window of DorkOS, can mark a thread read.
- A tab left open from before the update can't mark a mini app's room thread read. Reload it.
