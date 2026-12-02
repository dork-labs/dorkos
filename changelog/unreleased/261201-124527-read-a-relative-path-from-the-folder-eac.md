---
covers:
  - 'fix(shell-guard): read a relative path from the folder each shell call starts in'
  - "refactor(shell-guard): keep the call-folder helper and a test's tool-call events in their own files"
  - 'fix(shell-guard): read zsh qualifiers and `<>` from the parse, for the shell that runs the command'
  - 'fix(shell-guard): the dry run names the stage and error kind when it stops, and skips a bad line'
  - 'refactor(shell-guard): the dry run splits protected-list writes by place, and database reads from writes'
  - 'feat(shell-guard): a refused shell write says how to go on, and its reason is recorded for counting'
  - 'fix(shell-guard): a name given several exact values reads as the set of them'
---

### Fixed

- DorkOS now checks an agent's shell command from the folder that command runs in.
