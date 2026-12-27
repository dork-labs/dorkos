---
covers:
  - 'feat(server): name five more things a confirm hold may guard'
  - 'refactor(server): list the owner sentences for unlinking and model setup'
  - 'refactor(server): let the front-door bar guard eight more things'
  - 'refactor(server): let the front-door bar guard adding and removing a package source'
  - 'refactor(shared): list what a decision bar may guard besides permissions'
  - "refactor(server): run a decision bar's declared subject on the mount"
  - 'refactor(api): closed lists for how a capability answers and what it learns of its caller'
  - "refactor(api): split a capability's input and answer out of the mount"
  - 'refactor(api): a capability may pick its success status per call'
  - 'refactor(api): a capability may declare what its answer varies on'
  - "refactor(api): a capability's refusal may say how long to wait"
  - 'refactor(api): a capability may ask for a sign-in first'
  - "refactor(api): a capability's path segment may hold slashes"
  - 'refactor(api): a capability may take its whole JSON body as one field'
  - 'refactor(api): a capability may declare its own rate limit'
  - "refactor(api): a chat route's caller keeps its own name on the mount"
  - 'refactor(api): a capability may read which window called it'
  - 'refactor(api): a capability may read who is at the app'
  - 'refactor(api): a capability may read where an answer comes from'
  - 'refactor(api): what a capability opens may end with its sign-in'
  - 'refactor(api): a document capability gets its actor from the server'
  - 'refactor(api): a step-up hold may be bound to what the ask worked out'
  - "fix(api): a capability's declared headers go out on every refusal its handler gives"
  - 'refactor(server): give package sources a caller bar of their own'
  - 'refactor(server): the shared mount pieces pass the import and person-bar checks'
  - 'feat(api): mailboxes, chat route tests, canvas discussions and room merges move onto the capability mount'
  - 'feat(api): mailboxes, chat route tests, chat claims, canvas discussions and room merges move onto the capability mount'
  - 'refactor(relay): claiming a waiting chat keeps its own route'
  - 'fix(api): a mailbox removal that fails answers and logs in plain, fixed words'
  - 'fix(api): testing a chat route counts as a read for a key, and says it only checks'
  - 'refactor(server): leave out a front-door subject nothing on this branch uses'
---

### Changed

- Reading and removing a Relay mailbox, testing a chat route, discussing a canvas document and merging work into a room now go through the same door as DorkOS's other actions. An agent whose access you turned off can't remove a mailbox or test a chat route. Testing a chat route or opening a discussion with a request body that is not a JSON object is refused with `400`.
- Removing a mailbox now follows an API key’s level. A Read only key can’t do it, and an Ask first key waits for your yes each time. A key with no level counts as Read only. To keep using a key for this, give it a higher level in Settings → Login & security → Programs, or do it in the app.
