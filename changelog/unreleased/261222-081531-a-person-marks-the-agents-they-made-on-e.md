---
covers:
  - "feat(permissions): a person marks the agents they made, on each agent's page and in one list"
  - 'fix(permissions): a failed package lookup says so instead of hiding a package'
  - 'fix(permissions): Made by you sits after the no-tools note, and Origin unknown says why'
  - 'fix(permissions): a moved agent in the question says Folder moved, and the footer reads in one row'
  - 'fix(permissions): Agents you made pages its list, and the CLI and checks know the new mark'
  - 'fix(permissions): Agents you made is a capability read, and its two writes are classified for the network'
---

### Added

- Tell DorkOS which agents you made. Each agent's Permissions page has a "Made by you" switch, and Settings → Permissions lists every agent with where it came from. After the update, your Inbox asks once which agents are yours. Only a person can change this, and each change can be undone from the history.
