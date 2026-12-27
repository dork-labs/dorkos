---
covers:
  - 'fix(auth): hold API key levels on every hand-written route (DOR-5325)'
---

### Changed

- Hardening for API keys. On DorkOS's web API, a key now needs **Full autonomy** for most changes. A key at any level can still read, message an agent with `POST /api/messages`, and use the tools on `/mcp`, which ask you first when the key's level says to. Actions in your connected services follow the key's level too. To change a key's level, open Settings → Login & security → Programs. The command line's own saved key still works on the computer DorkOS runs on.
