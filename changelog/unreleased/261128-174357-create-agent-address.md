---
covers:
  - 'feat(api): POST /api/agents/create becomes POST /api/agents (DOR-4982)'
  - 'feat(api): the register door writes SOUL.md and NOPE.md too, never over a file (DOR-4982)'
---

### Changed

- Creating an agent through the DorkOS API now uses `POST /api/agents`. It was `POST /api/agents/create`, which now answers "not found". The app and the `dorkos` command already use the new address. The request and the answer are the same as before.
- The older `POST /api/agents` that made a folder you already have into an agent is gone. To do that, use `POST /api/mesh/agents` with the folder as `path`. A folder it makes into an agent now also gets the starting files a new agent has: its personality, its safety limits, its notes, and a heartbeat file where its runtime uses one. Files the folder already has are never replaced.
