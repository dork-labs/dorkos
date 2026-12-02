---
covers:
  - 'feat(api): describe the operator debug, load gate and admin routes in the API document'
---

### Changed

- The two addresses behind Settings → Reset now name a thing instead of an action. The app already uses the new ones. If you call the DorkOS API from your own scripts, change these calls. The old addresses now answer "not found".

  | Before                          | Now                            |
  | ------------------------------- | ------------------------------ |
  | `POST /api/admin/reset/prepare` | `POST /api/admin/reset-tokens` |
  | `POST /api/admin/reset`         | `POST /api/admin/resets`       |

- Who may reset and what it deletes have not changed. It still takes the owner, in the app, on this computer, and a one-time token. A device on your network is still refused.
- A tab left open from before the update can't reset DorkOS. Reload it.
