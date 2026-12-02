---
covers:
  - 'feat(api): describe the chat and file byte routes in the API document'
---

### Changed

- The address for copying a file or folder now names a thing instead of an action. The app already uses the new one.

  | Before                 | Now                      |
  | ---------------------- | ------------------------ |
  | `POST /api/files/copy` | `POST /api/files/copies` |

- What it does and who may use it have not changed. A script that called the old address must call the new one.
- A tab left open from before the update can't copy files in the file browser. Reload it.
