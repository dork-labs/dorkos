---
covers:
  - 'feat(api): cancelling a held action and a link in progress name a thing instead of an action (DOR-5515)'
  - 'fix(client): a failed link cancel says nothing once the flow ended anyway (DOR-5515)'
  - 'fix(api): the Wi-Fi reach baseline names the cancel nouns'
---

### Changed

- Two more API addresses now name a thing instead of an action. The app already uses the new ones. If you call the DorkOS API from your own scripts, change these calls. The old addresses now answer "not found".

  | Before                                       | Now                                     |
  | -------------------------------------------- | --------------------------------------- |
  | `POST /api/connectors/holds/{holdId}/cancel` | `DELETE /api/connectors/holds/{holdId}` |
  | `POST /api/cloud/link/cancel`                | `DELETE /api/cloud/link-flows/current`  |

- Who may use each one and what it does have not changed. A device on your Wi-Fi may still use both. Their operation names in the API document changed, so a client built from the document needs rebuilding.
- When nothing is waiting under a held action's id, the answer now carries its own code, `hold_not_waiting`, instead of the general "not found".

### Fixed

- **Cancel** on a held action says "Too late to cancel" only when the server says the action is no longer waiting. Any other failure says "Couldn't cancel. Try again." so you know the action may still run.
- If cancelling a DorkOS account link fails, the code stays on screen with a short note, instead of vanishing while DorkOS keeps waiting for it.
