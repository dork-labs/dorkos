---
covers:
  - 'feat(api): terminals, chat claims, document events and app updates move onto the capability mount'
  - "feat(api): a key's terminal request must name the key"
---

### Changed

- Opening a terminal, checking whether a message to an agent arrived, claiming a waiting chat, sending an event from a document's page, finishing a document's file save and choosing an app's updates now go through the same door as DorkOS's other actions. An agent whose access you turned off can't open a terminal, claim a chat, send a document's event or finish its save. If what a mini app may read changes while its updates wait for "Confirm it's you", they are not set up.
- An API key set to **Ask first** or **Act** can now ask to open a terminal. Each time, a card names the key and the folder, and nothing opens until you approve it. A script gets `202` with an approval to retry with. To open terminals without being asked, set the key to **Full autonomy** in Settings → Login & security → Programs. Read only keys can't open one.
- Claiming a waiting chat with an API key follows the key's level: Read only can't, **Ask first** waits for you, and **Act** and **Full autonomy** go ahead. No key can claim a chat with a permission mode looser than the default. Do that in the app.
