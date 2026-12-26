---
covers:
  - 'fix(chats): agents start new chats without asking first'
  - 'refactor(chats): keep two launch helpers inside their module'
---

### Fixed

- Agents can start new chats without waiting for your OK. Before, if an agent had read words from outside your team, such as a web page, DorkOS showed you a card for each new chat and held it for up to 10 minutes. Now the new chat starts right away, with the same limits as the chat that started it.
