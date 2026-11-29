---
covers:
  - "feat(runs): a web message's words that wait for a slot are kept across a restart (DOR-5505)"
  - "fix(runs): a continued chat message keeps its sender's limits (DOR-5505)"
  - 'fix(runs): a chain lookup that fails holds the message, never unbounds it (DOR-5505)'
---

### Fixed

- A message you send from the web that has to wait for a free slot is now kept if DorkOS restarts while it waits. It runs once a slot frees, with the words you sent. Before, a restart while it waited lost the message. (DOR-5505)
