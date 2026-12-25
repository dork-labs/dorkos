---
covers:
  - 'fix(server): the send card and agent package names follow the rules beside them'
---

### Fixed

- When an agent asks before sending a message to a connected chat, and the connection covers several chats, the card now says so, such as "Telegram: one of the chats in “Team chat”". The details button shows the chat's id.
- An agent package can't be named `dorkbot`, since DorkOS uses that name for DorkBot.
