---
covers:
  - "feat(accounts): accounts_usage_breakdown reads who used a Claude account's window, by agent and by chat (DOR-3590)"
---

### Added

- Ask an agent where a Claude account's usage went: it can now split the current 5-hour or weekly window by agent and by chat, with each one's tokens and an estimated share. Work a chat handed off to another chat counts toward the chat that started it (DOR-3590).
