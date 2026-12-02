---
covers:
  - 'feat(api): removing a chat connection asks the owner first, and the mini app approval lists run through the capability mount'
  - 'fix(api): chat route removal answers wherever its routes run, and names its caller'
---

### Changed

- Removing a chat connection now asks you to confirm it's you, once your DorkOS has an owner. Agents can no longer remove one.
- Removing a chat route now records who removed it, whether a person or an agent did, and an agent is told when the route doesn't exist.
- Removing a chat route through the API now meets the same permission check an agent's chat route tool does.
