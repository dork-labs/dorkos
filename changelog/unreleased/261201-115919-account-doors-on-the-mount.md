---
covers:
  - "feat(api): the DorkOS account's held writes and the spend limit read run through the capability mount"
  - "fix(api): the account doors' first answers need no wiring, and the spend read starts with the connector doors"
---

### Changed

- Only the owner of this DorkOS can see the monthly spend limit for connected apps now. Agents, API keys and other signed-in accounts are refused.
