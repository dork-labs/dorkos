---
covers:
  - 'feat(a2a): A2A runs on agent.send, with no Relay and no task table (DOR-5324)'
  - 'feat(a2a): a key that reaches only its own chats can use A2A, and sees only its own tasks (DOR-5324)'
---

### Changed

- A2A now runs on the same direct send as every other way in: a peer's message starts a run on the agent, and its task id is that run's id. There is no two-minute time limit any more; the agent works until it is done (DOR-5324).
- Outside agents that sign in to A2A with the shared key (`MCP_API_KEY`) or the local token are no longer let in by default. You choose which agents they can reach (DOR-5324).
- An outside agent that asks for an agent it can't reach now reads that the owner of this DorkOS chooses who can send. It reads the same for an agent that does not exist (DOR-5324).
- `POST /api/messages`, `GET /api/runs/{runId}`, `POST /api/runs/{runId}/halt`, the run's stream and the four program routes are now stable. A change to them will be treated as a breaking change (DOR-5324).

### Note for people upgrading

- **If you already use A2A, check your outside agents after this update.** Any that sign in with the shared key (`MCP_API_KEY`) or the local token can no longer reach your agents. To let them back in, open each agent's **Permissions** page and find **Who can message this agent directly**. Then turn on **Outside peers**. You set this for each agent. Outside peers always run at the lowest level.
- Outside agents that use one of your own keys, made in Settings under Login & security → Programs, still reach every agent, unless you limited that. That includes keys that only reach their own chats: each one sees only its own tasks. Their messages run at that key's level, which is Read only until you raise it. A key for each outside agent is the better choice: you can see and stop each one alone.
- An A2A task from before the upgrade is gone: asking for it answers `TaskNotFoundError`. A peer that sends an old `contextId` starts a new chat.
