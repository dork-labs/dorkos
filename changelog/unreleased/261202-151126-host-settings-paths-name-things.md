---
covers:
  - 'feat(api): describe the host settings and sign-in routes in the API document'
---

### Changed

- Three addresses the app uses now name a thing instead of an action. The app already uses the new ones.

  | Before                                      | Now                                        |
  | ------------------------------------------- | ------------------------------------------ |
  | `POST /api/remote-access/close`             | `POST /api/remote-access/closures`         |
  | `POST /api/sign-in-landings/{id}/retry`     | `POST /api/sign-in-landings/{id}/retries`  |
  | `GET /api/workspaces/resolve?path=<folder>` | `GET /api/workspaces/lookup?path=<folder>` |

- Who may use them and what they answer have not changed. A script that called an old address gets "not found": use the new one.
- A tab left open from before the update can't close remote access, try a sign-in again, or show a chat's workspace. Reload it.
