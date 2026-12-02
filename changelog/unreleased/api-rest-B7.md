---
covers:
  - 'feat(api): describe the chat connection and Relay message routes in the API document'
---

### Changed

- Two addresses for chat connections now name a thing instead of an action. The app already uses the new ones. If you call the DorkOS API from your own scripts, change these calls. The old addresses now answer "not found".

  | Before                               | Now                                   |
  | ------------------------------------ | ------------------------------------- |
  | `POST /api/relay/adapters/reload`    | `POST /api/relay/adapters/reloads`    |
  | `POST /api/relay/bindings/{id}/test` | `POST /api/relay/bindings/{id}/tests` |

- Who may use each one, and what it does, have not changed. A device on your network is still refused both.
- A tab left open from before the update can't test a chat route. Reload it.
