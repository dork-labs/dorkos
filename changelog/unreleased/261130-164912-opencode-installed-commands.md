---
covers:
  - 'feat(opencode): OpenCode chats run installed package slash commands (DOR-4440)'
  - "feat(turns): a person's installed command crosses the turn port, refused at the door (DOR-4440)"
  - "feat(commands): only a person's own chat lists its installed commands, on the capability mount (DOR-4440)"
---

### Added

- Run the slash commands a marketplace package installs in your project from an OpenCode chat. Type one or pick it from the / menu, and it runs as that package's command (DOR-4440).

### Changed

- An installed command that was removed or changed since you picked it is not sent as plain words. The chat tells you, so you can pick it again (DOR-4440).
