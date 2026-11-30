---
covers:
  - 'fix(runtimes): keep project chat lists coherent (DOR-3605)'
  - "feat(client): a project chat list keeps the stream's changes it has not read yet (DOR-3605)"
---

### Fixed

- Show a title for Doe chats, even when their first message is blank.
- Keep Codex chats visible when you open the same project through a symlink.
- Keep a new or renamed chat in a project's chat list when the list reloads at the same moment (DOR-3605).
