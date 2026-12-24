---
covers:
  - 'feat(relay): Relay webhooks only send; the inbound route is gone (DOR-5171)'
  - 'feat(extensions): a rebuilt mini app asks a person again before it reads a connection, in plain words (DOR-5171)'
  - 'fix(relay): the webhook rewrite saves through the queue and deletes the stored inbound secret (DOR-5171)'
  - "refactor(relay): the manager's loads and saves all go through the queued save (DOR-5171)"
  - "fix(relay,extensions): meet Security's O4+O6 conditions (DOR-5171)"
---

### Changed

- A mini app that is rebuilt asks you again before it reads a connection. Until you approve it, the agent hears "<App> changed. Approve it again in Settings to keep watching." (DOR-5171).

### Removed

- Relay webhooks no longer accept incoming posts. A webhook still sends your messages to its web address, signed as before. To let an outside service reach DorkOS, connect it under Connections and use its events. A webhook saved with incoming settings keeps working for sending; DorkOS removes the old incoming secret from its settings file the first time it starts (DOR-5171).
