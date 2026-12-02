---
covers:
  - 'fix(accounts): an automatic account move never lands on a folder that bills per token (DOR-3248)'
---

### Fixed

- When an agent's account runs out, DorkOS moves the work only to another account that bills its own plan. It no longer picks an account folder whose settings name an API key, a key helper or another endpoint, since those charge per use. When the agent's own folder sets an API key, the work stays where it is. (DOR-3248)
