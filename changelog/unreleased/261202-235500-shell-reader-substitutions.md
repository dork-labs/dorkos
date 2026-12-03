---
covers:
  - 'fix(shell): the shell reader reads substitutions and heredocs the way bash does'
---

### Fixed

- The shell command check reads a command run inside another one, like `$(…)`, the way bash does: inside double quotes, with parentheses inside it, and inside a heredoc that bash fills in. A `#` right after one stays part of the word.
- A `cd` inside a subshell, a `$(…)`, a pipe, a background job or another shell no longer moves the folder later commands are read from.
- A heredoc's delimiter and its closing line are read exactly as bash reads them.
- A commit message or pull request body written with `"$(cat <<'EOF' … EOF)"` still reads as plain text.
- `touch`, `tee`, `cp` and similar commands aimed at a wildcard that matches nothing now name the file bash creates.
- Some very long commands are read much faster.
