---
covers:
  - 'feat(permissions): keep a record of only the choices a person made for each agent'
  - 'refactor(permissions): keep a constant private to its file'
---

### Changed

- When you change one permission for an agent, DorkOS remembers just that choice as yours. Limits an agent sets for itself stay its own.
- If you remove an agent and add it back, the limits you set for it stay, or get stricter. Anything you had set to Allowed starts over.
