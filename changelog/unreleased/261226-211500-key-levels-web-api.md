---
covers:
  - 'fix(auth): hold API key levels on every hand-written route (DOR-5325)'
---

### Changed

- **Check your scripts if they use an API key.** On DorkOS's web API, a key now needs **Full autonomy** for many changes, such as creating a scheduled task. This includes keys you already have, and a key with no level set counts as **Read only**. A change it may not make gets a `403`. To change a key's level, open Settings → Login & security → Programs. A key at any level can still read and message an agent with `POST /api/messages`. It can also use the tools on `/mcp`, where the key's level decides whether a change is refused, asks you first or just runs. Actions in your connected services follow the key's level too. The command line's own saved key still works on the computer DorkOS runs on.
