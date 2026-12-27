---
covers:
  - 'feat(api): mailboxes, chat route tests, canvas discussions and room merges move onto the capability mount'
  - 'feat(api): mailboxes, chat route tests, chat claims, canvas discussions and room merges move onto the capability mount'
  - 'refactor(relay): claiming a waiting chat keeps its own route'
  - 'fix(api): a mailbox removal that fails answers and logs in plain, fixed words'
  - 'fix(api): testing a chat route counts as a read for a key, and says it only checks'
  - 'refactor(server): leave out a front-door subject nothing on this branch uses'
---

### Changed

- Reading and removing a Relay mailbox, testing a chat route, discussing a canvas document and merging work into a room now go through the same door as DorkOS's other actions. An agent whose access you turned off can't remove a mailbox or test a chat route. Testing a chat route or opening a discussion with a request body that is not a JSON object is refused with `400`.
