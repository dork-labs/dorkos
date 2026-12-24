---
covers:
  - 'feat(spin-off): a person can start a spin-off clean after reading exactly what it will be told (fewer asks 12)'
  - 'feat(turn-power): a spin-off a person cleared writes a spin-off-cleared start row, and its card one audit row'
  - "feat(turn-power): a cleared spin-off's read of a file its launcher changed carries the launcher's sources"
  - "feat(spin-off): a marked chat's spin-off asks a person once, and a yes starts it without the carried mark"
  - "refactor(spin-off): the cleared state lives with the chat's outside words, and the card reads its launcher through the start's services"
  - "fix(spin-off): the card's one audit row is written even when the launch fails before its first turn"
  - "fix(spin-off): a cleared spin-off still fails closed after a restart, read from its card's audit row"
  - 'fix(spin-off): a cleared spin-off stays failed-closed through renames, restarts and loaded instruction files, and its card shows the exact seed'
  - "fix(spin-off): stored-word DorkOS reads count as carried, so a cleared child's launcher has no first outside time"
  - "fix(turn-power): stored words a DorkOS read returns (to-dos, memory, pages, rooms, tool answers) leave the reader's first outside time unknown"
  - 'fix(spin-off): a cleared spin-off checks the Claude config folder of the account it launches on'
  - 'fix(spin-off): a cleared spin-off follows CLAUDE.md @ imports before it trusts them'
  - 'feat(db): session_metadata.spin_off_start, backfilled legacy for agent launches'
  - "fix(spin-off): a cleared spin-off's start lives on its own row, so no record means not known clean"
  - "refactor(spin-off): the start record's writers stay inside its module, and the merge sits with the other row merges"
  - "refactor(spin-off): the read classifier reaches the cleared-chat checks through a port, so the computer side's closure holds"
  - 'fix(spin-off): a cleared spin-off follows the @ imports of every Claude memory file, .claude/CLAUDE.md and rules included'
  - "fix(spin-off): name the spin-off's origin at its start call, and let the cleared-chat change detector read install siblings"
---

### Added

- When an agent starts a new chat from a chat that read words from outside your team, DorkOS can ask you first. The card names the agent and shows everything the new chat is given, plus where the starting chat's words came from. Allow it, and the new chat starts without the limits those outside words set. Say no, or leave it, and the new chat starts with those limits, as before.
- The new chat takes the limits back as soon as it reads a file the starting chat may have changed since it read those words. In a real project that is usually its first search or shell command, because DorkOS can't check every file there.
