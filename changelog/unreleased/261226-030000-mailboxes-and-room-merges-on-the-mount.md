---
covers:
  - 'feat(api): mailboxes, chat route tests, chat claims, canvas discussions and room merges move onto the capability mount'
  - 'refactor(relay): claiming a waiting chat keeps its own route'
  - 'fix(api): a mailbox removal that fails answers and logs in plain, fixed words'
---

### Changed

- Reading and removing a Relay mailbox, testing a chat route, discussing a canvas document and merging work into a room now go through the same door as DorkOS's other actions. Who can do each stays the same, and so do the answers, with two exceptions. An agent whose access was turned off is refused when it removes a mailbox or tests a chat route. And testing a chat route or opening a discussion with a request body that is not a JSON object is refused with `400`.
