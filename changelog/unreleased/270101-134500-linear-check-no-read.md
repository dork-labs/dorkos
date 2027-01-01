---
covers:
  - 'fix(connections): let agents without Read stop holding up the Linear sync check'
---

### Fixed

- Stop an agent without Read access from holding up DorkOS's check of your Linear account when it only reads an issue
- Say on the Linear account's page when the check needs an agent with Read access, or is waiting for an agent to use Linear
