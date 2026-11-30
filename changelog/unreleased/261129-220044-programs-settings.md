---
covers:
  - 'feat(client): Settings shows your programs, and the Inbox names keys from before the update (DOR-5313)'
  - "feat(client): a program's row says when a remote tool last used it again (DOR-5313)"
  - 'fix(client): a carried-over program is kept at All chats in one save, and every pointer names Programs (DOR-5313)'
---

### Added

- Settings → Login & security now lists your programs: each API key, its level and which chats it may read. Make one there (its key is shown once), or open one to rename it, change its level or reach, turn on **Trust its words**, or revoke it. Giving a program more asks you to confirm it's you first. (DOR-5313)
- If you had API keys before programs, the Inbox names them until you set what each may read. To keep one reaching all chats, open it and save. (DOR-5313)

### Changed

- "API keys" in Login & security is now "Programs", and every pointer to it says so, including what an app on another device is told when its key is missing. `dorkos program list` sends you there to make or change one. Each row still shows when a remote tool last used the key and when it expires. (DOR-5313)

### Removed

- Making a program has no expiry choice; the old API key form offered one. A key made before keeps its expiry, shown on its row. Revoke a program when you no longer need it. (DOR-5313)
- Rows no longer show a key's first characters; tell programs apart by name. (DOR-5313)
