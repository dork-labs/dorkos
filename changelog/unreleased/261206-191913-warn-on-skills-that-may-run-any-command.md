---
covers:
  - 'feat(marketplace): warn on skills that may run any command, and say so before install (DOR-3059)'
  - 'feat(marketplace): count shells and wrappers as broad, and let a skill say why (DOR-3059)'
  - 'fix(marketplace): read broad command allows conservatively, and parse allowed-tools in one pass (DOR-3059)'
  - 'fix(marketplace): approval card shows broad allows and the reason; close review round 3 gaps (DOR-3059)'
  - 'fix(marketplace): show a reason-only change on the update card, word a narrowed skill whole (DOR-3059)'
  - 'fix(marketplace): a shell under a relative path is still a shell (DOR-3059)'
  - 'fix(marketplace): a wrapper on a path that leaves the package is broad (DOR-3059)'
  - "fix(marketplace): the designer's wording for shell allows, and a showcase (DOR-3059)"
  - 'fix(marketplace): no dotAll regex flag, the site targets ES2017 (DOR-3059)'
  - "fix(marketplace): skills' tool access gets its own section on the install card (DOR-3059)"
---

### Added

- `dorkos package validate` now warns when a skill or command's `allowed-tools` lets the agent run any shell command without asking. That covers a bare `Bash`, `Bash(*)` or `*`, and a wildcard that starts with a shell, an interpreter or a wrapper, like `Bash(sh:*)` or `Bash(sudo:*)`. The package still validates. The warning, `BROAD_COMMAND_ALLOW`, names the file and suggests allowing only the commands the skill needs, like `Bash(git status:*)` (DOR-3059)
- A skill can say why it needs its tools in `metadata.allowed-tools-reason`. The install card and `dorkos install` show that reason as the package's own words, cut at 200 characters (DOR-3059)

### Changed

- Before you install a package, its summary line now says when a skill in it can run shell commands without asking, and whether it can run any shell command. Before, a package whose skill was allowed `Bash` still read "Declares no commands". A skill that can run any shell command is marked as a warning on the install card, on the approval card and in `dorkos install` (DOR-3059)

### Note for people upgrading

- If an installed plugin's skill writes a comma or brackets inside `Bash(...)` in a one-line `allowed-tools`, or leaves a bracket unclosed, DorkOS now splits that line differently. A global plugin like that is held back until you approve it again, once (DOR-3059)
