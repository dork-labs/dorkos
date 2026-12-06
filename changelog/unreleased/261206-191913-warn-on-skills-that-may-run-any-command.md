---
covers:
  - 'feat(marketplace): warn on skills that may run any command, and say so before install (DOR-3059)'
---

### Added

- `dorkos package validate` now warns when a skill or command's `allowed-tools` lets the agent run any command without asking: a bare `Bash`, `Bash(*)` or `*`. The package still validates. The warning, `BROAD_COMMAND_ALLOW`, names the file and suggests allowing only the commands the skill needs, like `Bash(git status:*)` (DOR-3059)

### Changed

- Before you install a package, its summary line now says when a skill can run commands without asking, including when it can run any command. Before, a package whose skill was allowed `Bash` still read "Declares no commands". A skill that can run any command is marked as a warning on the install card and in `dorkos install` (DOR-3059)
