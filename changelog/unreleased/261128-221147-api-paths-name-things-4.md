---
covers:
  - 'feat(api): extensions, chat connections, sign-ins and the tunnel name a thing instead of an action (DOR-4982)'
  - "fix(api): the last callers of the old extension on/off, and the binding move's negative rows (DOR-4982)"
---

### Changed

- Seventeen more API addresses now name a thing instead of an action. The app already uses the new ones. If you call the DorkOS API from your own scripts, change these calls. The old addresses now answer "not found".

  | Before                                               | Now                                                         |
  | ---------------------------------------------------- | ----------------------------------------------------------- |
  | `POST /api/extensions/{id}/enable`                   | `PUT /api/extensions/{id}/enabled`                          |
  | `POST /api/extensions/{id}/disable`                  | `DELETE /api/extensions/{id}/enabled`                       |
  | `POST /api/extensions/{id}/approve`                  | `PUT /api/extensions/{id}/run-approval`                     |
  | `POST /api/extensions/{id}/revoke`                   | `DELETE /api/extensions/{id}/run-approval`                  |
  | `POST /api/extensions/{id}/remove`                   | `DELETE /api/extensions/{id}/installation`                  |
  | `POST /api/extensions/reload`                        | `POST /api/extensions/rescans`                              |
  | `POST /api/connectors/reconciliation/apply`          | `POST /api/connectors/reconciliation/revisions`             |
  | `POST /api/relay/adapters/{id}/enable`               | `PUT /api/relay/adapters/{id}/enabled`                      |
  | `POST /api/relay/adapters/{id}/disable`              | `DELETE /api/relay/adapters/{id}/enabled`                   |
  | `POST /api/relay/adapters/test`                      | `POST /api/relay/adapters/config-tests`                     |
  | `POST /api/relay/bindings/{id}/move`                 | `PATCH /api/relay/bindings/{id}` with only `{ "agentId" }`  |
  | `POST /api/relay/unclaimed-chats/{id}/claim`         | `POST /api/relay/unclaimed-chats/{id}/binding`              |
  | `POST /api/runtimes/claude-code/accounts/{id}/probe` | `POST /api/runtimes/claude-code/accounts/{id}/usage-checks` |
  | `POST /api/runtimes/claude-code/signins/{id}/accept` | `PUT /api/runtimes/claude-code/signins/{id}/confirmation`   |
  | `POST /api/runtimes/opencode/openrouter/oauth/start` | `POST /api/runtimes/opencode/openrouter/oauth-flows`        |
  | `POST /api/tunnel/start`                             | `PUT /api/tunnel`                                           |
  | `POST /api/tunnel/stop`                              | `DELETE /api/tunnel`                                        |

- Moving a chat to another agent now goes through the same address as changing the chat's other settings. Send `agentId` on its own: sent with any other setting, it is refused. A move still waits for you to confirm it's you.
- Who may use each one, what it does, and what waits for you to confirm it's you have not changed. A device on your Wi-Fi is refused the same ones as before. Some operation names in the API document changed with them, so a client built from the document needs rebuilding.
- A tab left open from before the update says the action failed. Reload it to use the new addresses.
