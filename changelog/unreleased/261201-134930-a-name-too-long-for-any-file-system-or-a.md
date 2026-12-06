---
covers:
  - 'fix(protected-paths): a name too long for any file system, or a path through a file, names nothing'
  - "fix(shell-guard): every runtime refuses a shell write it can't read exactly, and Claude Code checks the whole protected list"
  - 'refactor(shell-guard): the desktop-data check takes its folders, so the shell guard keeps one import of the protected list'
  - 'fix(shell-guard): the sqlite3 program reads a protected database only with -safe and a read-only open'
  - "fix(shell-guard): a call's folder is known only from its full input, and an unknown one is judged from each word"
  - "fix(shell-guard): a climb out of a link with .. is found as the word's variables spell it too"
  - "fix(shell-guard): a shell's network file counts whatever runs, every guard path gets the same temp folder in tests, and the census lists CLAUDE_CODE_SHELL"
  - 'fix(shell-guard): the guard reads the output of basename, date and mktemp when it can be known (DOR-5469)'
  - 'fix(shell-guard): more shell forms are read or refused, and the person-only folders have a row each (DOR-5469)'
---

### Fixed

- An agent's shell command with a very long word in it, or a path that runs through a file, is no longer stopped as one DorkOS couldn't check.
- An agent's shell command that writes to a file named with `$(date …)`, `$(basename …)` or `$(mktemp …)` now runs when DorkOS can tell where the file goes, instead of being stopped.
