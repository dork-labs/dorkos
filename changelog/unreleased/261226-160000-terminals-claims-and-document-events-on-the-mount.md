---
covers:
  - 'feat(api): terminals, chat claims, document events and app updates move onto the capability mount'
---

### Changed

- Opening a terminal, checking whether a message to an agent arrived, claiming a waiting chat, sending an event from a document's page, finishing a document's file save and choosing an app's updates now go through the same door as DorkOS's other actions. An agent whose access you turned off can't open a terminal, claim a chat, send a document's event or finish its save. If what a mini app may read changes while its updates wait for "Confirm it's you", they are not set up.
