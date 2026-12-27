---
covers:
  - 'feat(runs): send to an agent directly with POST /api/messages, and read or stop its run by id (DOR-5319)'
  - "fix(runs): match who may stop a run to the key's level"
---

### Added

- A program can now send words to one of your agents with `POST /api/messages`, naming the agent by its id. DorkOS picks the chat: send the same `conversationKey` to keep one conversation going, or leave it out to start a new chat each time. A chat it opens is titled "From" and the program's name. The answer comes at once with the run's id; read the reply later with `GET /api/runs/{runId}`. Send an `idempotencyKey` so a retry never starts the work twice. This is a preview: its shape may still change.
- A program's message runs at the program's own level (Read only until you change it in Settings, under Login & security → Programs) and never above the agent's. Its words reach the agent marked as coming from outside unless you turned on **Trust its words**. By default only you and your own programs may send to an agent.
- `POST /api/runs/{runId}/halt` stops a run: one still waiting leaves the line, and one running is stopped. Only that run stops; messages waiting behind it in the same chat stay in line. A program below Act can stop only the runs it started.
- A reply comes back to the program that sent the message. At Read only an agent still reads files without asking, so what it read can be in its reply. Give a program a key of its own, and only the reach it needs.

### Changed

- `POST /api/relay/messages` no longer takes a program's message to an agent. Send to an agent with `POST /api/messages` instead. You in the app, and your agents, use the route as before.
