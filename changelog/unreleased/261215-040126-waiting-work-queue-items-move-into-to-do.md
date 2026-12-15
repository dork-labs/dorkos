---
covers:
  - 'feat(todos): waiting work-queue items move into to-dos; the item table, API and tools retire (DOR-5704)'
---

### Changed

- Work waiting in an agent's Work queue becomes to-dos when you update, in the same order, with its full instructions and folder kept. Each starts when the agent has room, except work an agent queued for itself: that becomes its own to-do and waits for it. (DOR-5704)

### Removed

- The Work queue's own list of items, and the agent tools that added, removed, reordered or re-queued them. Give an agent work as a to-do instead. (DOR-5704)

### Note for people upgrading

- An agent you had switched off keeps that setting only if work was waiting for it. "Stop every agent's to-dos" starts cleared; any agent it was holding work for is switched off instead, so nothing starts until you say so. (DOR-5704)
