---
covers:
  - 'feat(api): approvals, sign-in requests, grants, holds and undos get addresses that name a thing (DOR-4982)'
---

### Changed

- Ten more API addresses now name a thing instead of an action. Saying yes or no to a request now goes to one address, with your answer in the body. The app already uses the new ones. If you call the DorkOS API from your own scripts, change these calls. The old addresses now answer "not found".

  | Before                                                     | Now                                                                                                     |
  | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
  | `POST /api/approvals/{id}/grant`                           | `POST /api/approvals/{id}/decision` with `{ "answer": "once" }` or `{ "answer": "always" }`             |
  | `POST /api/approvals/{id}/deny`                            | `POST /api/approvals/{id}/decision` with `{ "answer": "deny" }` and an optional `"reason"`              |
  | `POST /api/devices/sign-in-requests/{id}/approve`          | `POST /api/devices/sign-in-requests/{id}/decision` with `{ "answer": "approve" }` and the passkey check |
  | `POST /api/devices/sign-in-requests/{id}/decline`          | `POST /api/devices/sign-in-requests/{id}/decision` with `{ "answer": "decline" }`                       |
  | `POST /api/canvas/docs/{id}/routes/{routeId}/approve`      | `PUT /api/canvas/docs/{id}/routes/{routeId}/grant`                                                      |
  | `POST /api/canvas/docs/{id}/routes/{routeId}/revoke`       | `DELETE /api/canvas/docs/{id}/routes/{routeId}/grant`                                                   |
  | `POST /api/canvas/docs/{id}/work/{batchId}/clear`          | `PATCH /api/canvas/docs/{id}/work/{batchId}` with `{ "status": "set-aside" }`                           |
  | `POST /api/connectors/mini-app-access/{approvalId}/revoke` | `DELETE /api/connectors/mini-app-access/{approvalId}`                                                   |
  | `POST /api/connectors/access-changes/{changeId}/undo`      | `POST /api/connectors/access-changes/{changeId}/reversal`                                               |
  | `POST /api/permissions/history/{eventId}/undo`             | `POST /api/permissions/history/{eventId}/reversal`                                                      |

- A decision with no answer, or an answer the address does not take, is refused and changes nothing. Who may use each one, and what it does, has not changed. `dorkos permissions undo` uses the new address. Some operation names in the API document changed with them, so a client built from the document needs rebuilding.
- Cancelling an agent's held action keeps its address, `POST /api/connectors/holds/{holdId}/cancel`, for now. It moves once an app tab left open from before a server update has been reloaded.
