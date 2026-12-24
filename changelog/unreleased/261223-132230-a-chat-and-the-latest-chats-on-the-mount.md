---
covers:
  - 'feat(api): a chat and the latest chats across agents move onto the capability mount (DOR-4978)'
  - 'refactor(api): the chat reads share one id check and one caller read (DOR-4978)'
  # Reverted in this PR (06f971b64f); it changes nothing for anyone.
  - "fix(api): the http.stepUp hold joins confirm-first.ts, so the computer side's closure holds (DOR-4978)"
---

### Changed

- Reading one chat, and the list of the latest chats across your agents, now go through the same door as DorkOS's other actions. Nothing changes for you: the addresses and the answers are the same.
- In the API document, `sessions.listRecent` is now `sessions.list_recent`. A generated client needs regenerating. `sessions.get` keeps its name.
