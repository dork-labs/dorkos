---
covers:
  - "fix(runtimes): a held turn's folder edits are refused whichever id the turn is known by (DOR-4896)"
---

### Fixed

- A turn that may not edit a dev-linked folder or its agent's own mini apps is refused there, from its file tools and its shell, whichever id the chat is known by. A later turn that is free to edit a folder linked since is no longer refused.
