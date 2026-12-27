---
covers:
  - 'fix(auth): hardening for API key levels, continued'
  - 'fix(auth): API key levels cover turning off remote access'
---

### Changed

- An API key's level decides what a script can change when it calls a DorkOS action at its own web address, such as `POST /api/agents/{agentId}/pause`. A key with no level set, or set to **Read only**, gets a `403` when it tries to change something there. A key set to **Ask first** waits for your yes each time, and a key set to **Act** waits only for risky changes. To fix a script that stops working, open Settings → Login & security → Programs, pick its key, and set the level it needs.
- API key levels cover turning off remote access. You and your agents can turn it off as before.
- The key saved for the command line keeps working at these addresses on the computer DorkOS runs on, except for room changes. From another device it can only read there.
