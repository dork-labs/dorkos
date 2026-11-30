---
covers:
  - 'feat(client): Settings shows your programs, and the Inbox names keys from before the update (DOR-5313)'
  - "feat(client): a program's row says when a remote tool last used it again (DOR-5313)"
---

### Added

- Settings → Login & security now lists your programs: each API key, its level and which chats it may read. Make one there (its key is shown once), or open one to rename it, change its level or reach, turn on **Trust its words**, or revoke it. Giving a program more asks you to confirm it's you first. (DOR-5313)
- If you had API keys before programs, the Inbox names them until you set what each may read. (DOR-5313)

### Changed

- "API keys" in Login & security is now "Programs". `dorkos program list` sends you there to make or change one. (DOR-5313)
