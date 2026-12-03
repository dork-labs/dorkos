---
covers:
  - 'feat(api): describe the remaining routes in the API document'
  - 'feat(api): describe the host settings and sign-in routes in the API document'
---

### Changed

- Twelve addresses in the DorkOS API now name a thing instead of an action. The app already uses the new ones. If you call the DorkOS API from your own scripts, change these calls. The old addresses now answer "not found".

  | Before                                                           | Now                                                                     |
  | ---------------------------------------------------------------- | ----------------------------------------------------------------------- |
  | `POST /api/admin/reset/prepare`                                  | `POST /api/admin/reset-tokens`                                          |
  | `POST /api/admin/reset`                                          | `POST /api/admin/resets`                                                |
  | `POST /api/cloud/seats/{seatId}/release`                         | `DELETE /api/cloud/seats/{seatId}/assignment`                           |
  | `GET /api/cloud/communities/sign-in`                             | `GET /api/cloud/communities/sign-in-hosts`                              |
  | `POST /api/extensions/{id}/forward/pending/{pendingId}/decline`  | `DELETE /api/extensions/{id}/forward/pending/{pendingId}`               |
  | `PUT /api/extensions/{id}/rooms/{roomId}/threads/{entryId}/read` | `PUT /api/extensions/{id}/rooms/{roomId}/threads/{entryId}/read-cursor` |
  | `POST /api/files/copy`                                           | `POST /api/files/copies`                                                |
  | `POST /api/relay/adapters/reload`                                | `POST /api/relay/adapters/reloads`                                      |
  | `POST /api/relay/bindings/{id}/test`                             | `POST /api/relay/bindings/{id}/tests`                                   |
  | `POST /api/remote-access/close`                                  | `POST /api/remote-access/closures`                                      |
  | `POST /api/sign-in-landings/{id}/retry`                          | `POST /api/sign-in-landings/{id}/retries`                               |
  | `GET /api/workspaces/resolve`                                    | `GET /api/workspaces/lookup`                                            |

- Who may use each one, and what it does, have not changed. A mini app's own code still calls `api.rooms.markRead()` as before.
- A tab left open from before the update can't use these. Reload it.
