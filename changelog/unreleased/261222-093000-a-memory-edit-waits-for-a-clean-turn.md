---
covers:
  - "feat(memory): a memory edit from a marked turn waits for the agent's next clean turn"
---

### Changed

- When an agent tries to change or remove one of its memory notes right after reading words DorkOS can't vouch for, the change is no longer thrown away. It waits, and the agent's next turn that read nothing like that can save it or drop it. A saved change still says it came from that turn.
