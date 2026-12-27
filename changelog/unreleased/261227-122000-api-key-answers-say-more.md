---
covers:
  - "fix(auth): refuse what a key or level can't do before asking"
---

### Changed

- An API key can't add or change an agent's to-dos or promises, at any level. It's refused right away, with no approval card. Your agents can do it in their own chats, and you can in the app.
- An agent outside a chat that asks to start a chat above its own level is refused right away, with no approval card.
- A key set to **Its own chats** that asks for something wider, like your schedules or activity, is told how to fix it: set **What it may read** to **All chats** in Settings → Login & security → Programs.
- In a program's settings, **Full autonomy** says that risky steps through MCP and `dorkos call` still ask you, like deleting a schedule.
- The app and docs say that any key can claim work for itself and release it.
