---
covers:
  - 'feat(api): describe the browser viewer routes in the API document (DOR-5134)'
---

### Changed

- The address the app uses to copy text from a watched agent browser now names a thing instead of an action. The app already uses the new one, and nothing else can call it.

  | Before                                      | Now                                           |
  | ------------------------------------------- | --------------------------------------------- |
  | `POST /api/browser-viewers/{viewerId}/copy` | `POST /api/browser-viewers/{viewerId}/copies` |

- Who may use it and what it does have not changed. It still works only for the owner, on this computer.
- A tab left open from before the update can't copy from a watched browser. Reload it.
