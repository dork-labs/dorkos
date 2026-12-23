---
covers:
  - 'feat(relay): a Relay webhook only sends; its inbound route is removed (DOR-5171)'
  - 'feat(relay): Relay webhooks only send; the inbound route is gone (DOR-5171)'
---

### Removed

- Relay webhooks no longer accept incoming posts. A webhook still sends your messages to its web address, signed as before. To let an outside service reach DorkOS, connect it under Connections and use its events. A webhook saved with incoming settings keeps working for sending; DorkOS removes the old incoming secret from its settings file the first time it starts (DOR-5171).
