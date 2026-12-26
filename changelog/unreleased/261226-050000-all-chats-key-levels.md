---
covers:
  - 'fix(auth): one gate for API key levels (DOR-5325)'
---

### Changed

- Hardening for API keys. On DorkOS's web API, a key set to **All chats** now needs **Full autonomy** to edit an agent or to do more than read through a mini app. To change a key's level, open Settings → Login & security → Programs. The command line's own saved key still works on the computer DorkOS runs on. `dorkos agent update` with another key in `DORKOS_API_KEY` needs Full autonomy too.
