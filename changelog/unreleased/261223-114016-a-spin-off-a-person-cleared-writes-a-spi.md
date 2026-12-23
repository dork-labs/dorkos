---
covers:
  - 'feat(turn-power): a spin-off a person cleared writes a spin-off-cleared start row, and its card one audit row'
  - "feat(turn-power): a cleared spin-off's read of a file its launcher changed carries the launcher's sources"
  - "feat(spin-off): a marked chat's spin-off asks a person once, and a yes starts it without the carried mark"
  - "refactor(spin-off): the cleared state lives with the chat's outside words, and the card reads its launcher through the start's services"
  - "fix(spin-off): the card's one audit row is written even when the launch fails before its first turn"
  - "fix(spin-off): a cleared spin-off still fails closed after a restart, read from its card's audit row"
  - 'fix(spin-off): a cleared spin-off stays failed-closed through renames, restarts and loaded instruction files, and its card shows the exact seed'
---

### Added

- When an agent starts a new chat from a chat that read words from outside your team, DorkOS asks you once first. The card shows the whole first message and background, and where the starting chat's words came from. Allow it, and the new chat starts without the outside-text mark. Say no, or leave it, and the new chat starts marked, as before. A file the starting chat changed after it read those words still marks the new chat when the new chat reads it.
