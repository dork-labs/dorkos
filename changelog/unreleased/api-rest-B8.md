---
covers:
  - 'feat(api): describe the DorkOS account routes in the API document'
---

### Changed

- Two addresses for your DorkOS account now name a thing instead of an action. The app already uses the new ones. If you call the DorkOS API from your own scripts, change these calls. The old addresses now answer "not found".

  | Before                                   | Now                                           |
  | ---------------------------------------- | --------------------------------------------- |
  | `POST /api/cloud/seats/{seatId}/release` | `DELETE /api/cloud/seats/{seatId}/assignment` |
  | `GET /api/cloud/communities/sign-in`     | `GET /api/cloud/communities/sign-in-hosts`    |

- Who may use each one, and what it does, have not changed. Only you can hand a seat back, from the DorkOS app.
- A tab left open from before the update can't hand a seat back. Reload it.
