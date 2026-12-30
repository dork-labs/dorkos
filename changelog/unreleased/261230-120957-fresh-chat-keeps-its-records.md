---
covers:
  - 'fix(chats): a chat that goes on in another runtime keeps its records'
  - 'fix(chats): a chat that goes on under another account keeps its records'
  - "fix(rooms): a room agent's fresh chat keeps the old chat's records"
---

### Fixed

- When a chat that started in Telegram or Slack moves to a new chat, agents may ask you before sending something it passed on outside DorkOS.
