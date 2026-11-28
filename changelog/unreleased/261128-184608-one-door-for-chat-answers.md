---
covers:
  - 'feat(api): one door answers what a chat waits on, and a person stops a chat through the capability mount (DOR-4982, DOR-4978)'
---

### Changed

- Answering what a chat is waiting on now goes through one API address. The body says which kind of answer it is, in `kind`. The app and the desktop app already use it. If you call the DorkOS API from your own scripts, change these calls. The old addresses now answer "not found".

  | Before                                       | Now                                                                         |
  | -------------------------------------------- | --------------------------------------------------------------------------- |
  | `POST /api/sessions/{id}/approve`            | `POST /api/sessions/{sessionId}/answers` with `{ "kind": "approve" }`       |
  | `POST /api/sessions/{id}/deny`               | `POST /api/sessions/{sessionId}/answers` with `{ "kind": "deny" }`          |
  | `POST /api/sessions/{id}/batch-approve`      | `POST /api/sessions/{sessionId}/answers` with `{ "kind": "approve-batch" }` |
  | `POST /api/sessions/{id}/batch-deny`         | `POST /api/sessions/{sessionId}/answers` with `{ "kind": "deny-batch" }`    |
  | `POST /api/sessions/{id}/submit-answers`     | `POST /api/sessions/{sessionId}/answers` with `{ "kind": "answer" }`        |
  | `POST /api/sessions/{id}/submit-elicitation` | `POST /api/sessions/{sessionId}/answers` with `{ "kind": "elicitation" }`   |

- Each answer keeps its other fields and its checks. A body that mixes two kinds is refused.
- Stopping a chat, stopping one of its background tasks, and reading its waiting messages now work only for a person. An agent, or a program sending its own key, is told only a person can do this. An agent that tries is told to stop the other chat with its chat stop tool instead.
- In the API document, every chat address names its chat as `sessionId`. The addresses themselves did not change. A client built from the document needs rebuilding.
