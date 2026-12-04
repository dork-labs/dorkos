---
covers:
  - 'feat(api): describe the agent, runtime, connector request and feedback routes in the API document'
---

### Changed

- Three API addresses now name a thing instead of an action. The app already uses the new ones. If you call the DorkOS API from your own scripts, change these calls. The old addresses now answer "not found".

  | Before                                                  | Now                                                      |
  | ------------------------------------------------------- | -------------------------------------------------------- |
  | `POST /api/agents/resolve`                              | `POST /api/agents/lookups`                               |
  | `POST /api/runtimes/{type}/credential/check`            | `POST /api/runtimes/{type}/credential/checks`            |
  | `POST /api/runtimes/opencode/provider/credential/check` | `POST /api/runtimes/opencode/provider/credential/checks` |

- Who may use each one and what it does have not changed. Trying a key still works only at this computer and saves nothing.
- A tab left open from before the update can't look up agents by folder or test a key. Reload it.
