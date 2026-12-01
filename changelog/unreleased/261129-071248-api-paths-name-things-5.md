---
covers:
  - 'feat(api): sign-in checks, the approvals passkey start and the hub link name a thing instead of an action (DOR-4982)'
---

### Changed

- Six more API addresses now name a thing instead of an action. The app already uses the new ones. If you call the DorkOS API from your own scripts, change these calls. The old addresses now answer "not found".

  | Before                                          | Now                                            |
  | ----------------------------------------------- | ---------------------------------------------- |
  | `POST /api/owner-factors/authenticator/start`   | `POST /api/owner-factors/authenticator-setups` |
  | `POST /api/owner-factors/authenticator/confirm` | `POST /api/owner-factors/authenticators`       |
  | `POST /api/owner-factors/passkeys/finish`       | `POST /api/owner-factors/passkeys`             |
  | `POST /api/session-relay/passkeys/start`        | `POST /api/session-relay/passkeys/options`     |
  | `POST /api/session-relay/link`                  | `POST /api/session-relay/hub-link`             |
  | `DELETE /api/session-relay/link`                | `DELETE /api/session-relay/hub-link`           |

- Confirming an authenticator app now takes `{ setupId, code }`. `setupId` is the `id` the setup answered with. Any other field is refused.
- Who may use each one, what it does, and what waits for you to confirm it's you have not changed. A device on your Wi-Fi is refused the same ones as before. Some operation names in the API document changed with them, so a client built from the document needs rebuilding.
- A tab left open from before the update says the action failed. Reload it to use the new addresses.
