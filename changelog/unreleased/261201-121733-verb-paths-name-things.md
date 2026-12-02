---
covers:
  - 'feat(api): 8 actions get noun paths, and relay messages use one id name'
---

### Changed

- Some API paths changed name; the app and the CLI are updated. If you call the DorkOS API from your own scripts, change these calls. The old paths now answer "not found".

  | Before                                                   | Now                                                         |
  | -------------------------------------------------------- | ----------------------------------------------------------- |
  | `POST /api/agents/{agentId}/mcp-servers/{name}/enable`   | `PUT /api/agents/{agentId}/mcp-servers/{name}/enabled`      |
  | `POST /api/agents/{agentId}/mcp-servers/{name}/disable`  | `DELETE /api/agents/{agentId}/mcp-servers/{name}/enabled`   |
  | `POST /api/agents/{agentId}/mcp-servers/{name}/test`     | `POST /api/agents/{agentId}/mcp-servers/{name}/checks`      |
  | `POST /api/computers/start`                              | `PUT /api/computers/running`                                |
  | `POST /api/computers/stop`                               | `DELETE /api/computers/running`                             |
  | `POST /api/computers/sign-in`                            | `POST /api/computers/sign-in-window`                        |
  | `POST /api/connectors/connections/{connectionId}/remove` | `DELETE /api/connectors/connections/{connectionId}/listing` |
  | `POST /api/marketplace/packages/{name}/preview`          | `POST /api/marketplace/packages/{name}/previews`            |
  | `POST /api/sessions/{sessionId}/tasks/{taskId}/stop`     | `DELETE /api/sessions/{sessionId}/tasks/{taskId}`           |

- Who may use each one and what it does have not changed, from this computer or from a device on your Wi-Fi.
- Reading one relay message, or its trace, now names its id `messageId` in the API document, as the delivery status already did.
