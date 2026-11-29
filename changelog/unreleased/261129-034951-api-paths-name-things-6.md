---
covers:
  - 'feat(api): the account link, account exports, space restores and the local browser name a thing instead of an action (DOR-4982)'
---

### Changed

- Eleven more API addresses now name a thing instead of an action. The app already uses the new ones. If you call the DorkOS API from your own scripts, change these calls. The old addresses now answer "not found".

  | Before                                              | Now                                                      |
  | --------------------------------------------------- | -------------------------------------------------------- |
  | `POST /api/cloud/link/start`                        | `POST /api/cloud/link-flows`                             |
  | `GET /api/cloud/link/status`                        | `GET /api/cloud/account-link`                            |
  | `POST /api/cloud/link/check`                        | `POST /api/cloud/account-link/checks`                    |
  | `POST /api/cloud/unlink`                            | `DELETE /api/cloud/account-link`                         |
  | `POST /api/cloud/account/export`                    | `POST /api/cloud/account/exports`                        |
  | `POST /api/cloud/communities/{communityId}/restore` | `POST /api/cloud/communities/{communityId}/restorations` |
  | `POST /api/cloud/communities/moves/{moveId}/upload` | `PUT /api/cloud/communities/moves/{moveId}/file`         |
  | `POST /api/local-browser/open`                      | `POST /api/local-browser/windows`                        |
  | `POST /api/local-browser/sign-in`                   | `POST /api/local-browser/sign-in-window`                 |
  | `POST /api/local-browser/sign-in/done`              | `DELETE /api/local-browser/sign-in-window`               |
  | `POST /api/local-browser/handoff/stop`              | `DELETE /api/local-browser/handoff`                      |

- Who may use each one, what it does, and what waits for you to confirm it's you have not changed. A device on your Wi-Fi is refused the same ones as before. Some operation names in the API document changed with them, so a client built from the document needs rebuilding.
- A tab left open from before the update says the action failed. Reload it to use the new addresses.
