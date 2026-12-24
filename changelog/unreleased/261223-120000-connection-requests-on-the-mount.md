---
covers:
  - "feat(api): agents' requests, the access preview, Undo and an app's actions move onto the capability mount (DOR-4978)"
---

### Changed

- Agents' requests for a connected app, the preview of who may use an account, Undo of an agent's access change, and the list of what an app lets agents do now go through the same door as DorkOS's other actions. The addresses, who may call them and the answers stay the same. Undo still waits for you to confirm it's you.
- In the API document, four operation names change: `connectors.listAgentRequests` is now `connectors.list_agent_requests`, `connectors.getAgentRequests` is `connectors.get_agent_request`, `connectors.createReconciliationPreviews` is `connectors.preview_reconciliation` and `connectors.getAppsActions` is `connectors.list_app_actions`. A generated client needs regenerating.
