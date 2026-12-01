---
covers:
  - "feat(api): the trusted code sources and a project's agent-file status are read through the capability mount"
---

### Changed

- The list of code sources you trust and a project's agent-file status in Settings read the same as before, with the same answers and messages. They now go through the same door as DorkOS's other actions, so an agent can also read them with `dorkos call`.
