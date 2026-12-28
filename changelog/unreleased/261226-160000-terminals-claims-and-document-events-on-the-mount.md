---
covers:
  - 'feat(api): terminals, chat claims, document events and app updates move onto the capability mount'
  - "feat(api): a key's terminal request must name the key"
  - 'feat(api): opening a terminal and claiming a chat need a key at Full autonomy'
---

### Changed

- Opening a terminal, checking whether a message to an agent arrived, claiming a waiting chat, sending an event from a document's page, finishing a document's file save and choosing an app's updates now go through the same door as DorkOS's other actions. An agent whose access you turned off can't open a terminal, claim a chat, send a document's event or finish its save. If what a mini app may read changes while its updates wait for "Confirm it's you", they are not set up.

### Note for people upgrading

- An API key needs **Full autonomy** to open a terminal or claim a waiting chat. No key can claim a chat with a permission mode looser than the default. Do that in the app.
- To change a key's level, open Settings → Login & security → Programs.
