---
covers:
  - 'feat(api): describe the mini app secrets, settings and forward routes in the API document'
  - 'feat(api): describe the remaining routes in the API document'
---

### Changed

- The address the app uses when you say no to sending a mini app's comment to an agent now names a thing instead of an action. The app already uses the new one.

  | Before                                                          | Now                                                       |
  | --------------------------------------------------------------- | --------------------------------------------------------- |
  | `POST /api/extensions/{id}/forward/pending/{pendingId}/decline` | `DELETE /api/extensions/{id}/forward/pending/{pendingId}` |

- Who may use it and what it does have not changed. It still works only for you, signed in, from your own window of the app, and a device on your network is still refused.
- A tab left open from before the update can't drop a comment it kept. Reload it.
