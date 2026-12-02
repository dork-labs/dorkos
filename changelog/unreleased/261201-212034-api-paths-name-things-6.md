---
covers:
  - 'feat(api): signing out everywhere else and adding an approvals passkey name a thing; device and hub lists page'
---

### Changed

- Some API paths changed name; the app and CLI are updated. If you call the DorkOS API from your own scripts, change these calls. The old addresses now answer "not found".

  | Before                                    | Now                                              |
  | ----------------------------------------- | ------------------------------------------------ |
  | `POST /api/devices/sign-out-all`          | `DELETE /api/devices/sessions`                   |
  | `POST /api/session-relay/passkeys/finish` | `POST /api/session-relay/passkeys/registrations` |

- Who may use each one, and what waits for you to confirm it's you, has not changed. A device on your network is refused the same ones as before.
- Your signed-in devices, a hub's linked computers and an agent's chats on a linked computer now come a page at a time. Pass `nextCursor` back as `cursor` for the next page. The app reads every page, so it still shows them all.
