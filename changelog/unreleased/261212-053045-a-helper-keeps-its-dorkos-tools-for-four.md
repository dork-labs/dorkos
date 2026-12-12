---
covers:
  - "feat(server): C11-3, background work's DorkOS tool calls go through the run rule (DOR-5485)"
---

### Changed

- A helper an agent starts can keep using DorkOS tools for up to four hours after the agent's reply ends. After that, or once you stop or pause the agent, lower its level, or remove it from the room, the helper's DorkOS tools stop working. A helper also loses them as soon as the agent starts its next reply in that chat.
