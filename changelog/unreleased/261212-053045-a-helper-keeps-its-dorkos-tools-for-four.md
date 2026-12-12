---
covers:
  - "feat(server): C11-3, background work's DorkOS tool calls go through the run rule (DOR-5485)"
  - 'fix(server): C11-3 review fixes, seat check from live membership and first helper calls (DOR-5485)'
  - 'fix(server): C11-3 second review fixes (DOR-5485)'
  - "fix(server): C11-3 an older fork's first call is refused during a newer run (DOR-5485)"
  - 'fix(server): C11-3 frozen level and marks are columns on the run record (DOR-5485)'
  - "fix(server): C11-3 helper calls use the chat's live marks, and review fixes (DOR-5485)"
---

### Changed

- On Claude Code, a helper an agent starts can keep using DorkOS tools for up to four hours after the agent's reply ends. Its DorkOS tools stop working sooner when you stop or pause the agent, lower its level, remove it from the room, archive the room, or move the chat. A helper also loses them as soon as the agent starts its next reply in that chat.
