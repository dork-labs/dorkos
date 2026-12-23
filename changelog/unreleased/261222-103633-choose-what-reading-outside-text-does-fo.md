---
covers:
  - 'feat(permissions): choose what reading outside text does, for everyone or one agent (fewer asks 3, part B)'
  - "feat(permissions): Outside text stop notes name what still asks, and a why for agents you didn't make (fewer asks 3, part B)"
  - 'feat(permissions): a read the Outside text switch let through survives a restart, and only placeable starts take the switch (fewer asks 3, part B)'
  - 'feat(permissions): Off runs through the one carried-hold check; flagged schedules and outside-room posts stay kept (fewer asks 3, part B)'
  - 'feat(permissions): flag existing schedules a marked turn or an agent touched, and new agent approvals (fewer asks 3, part B)'
  - 'feat(permissions): a trust-setting approval flags a schedule only when it was waiting (fewer asks 3, part B)'
  - 'feat(permissions): a trust-setting approval never flags a schedule (fewer asks 3, part B)'
  - 'fix(tasks): a schedule an agent makes or edits over HTTP counts a read the switch let through (fewer asks 3)'
  - "fix(turn-power): an Off read that can't read the saved row notes Record only (fewer asks 3)"
---

### Added

- Choose what happens after an agent reads text DorkOS can't vouch for, such as a web page. Ask first keeps today's behaviour. Flag only and Don't ask let the agent ask you less, and Activity still records what it read. Changes to setup, other agents, spending and anything sent outside your team still ask. Set it for everyone in Settings → Permissions, or for one agent on its page. Agents you didn't make stay at Ask first until you change them, and messages from outside your team always ask first.
