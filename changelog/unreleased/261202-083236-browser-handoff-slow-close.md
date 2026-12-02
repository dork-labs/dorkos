---
covers:
  - 'fix(server): a browser handoff waits for the agent window to finish closing (DOR-4820)'
---

### Fixed

- When an agent hands you its browser to sign in, the sign-in window now opens even if the agent's window is slow to close. Before, on a busy Mac it could fail with "The browser is still closing". If you press Disconnect or Take over while it waits, your choice wins and no sign-in window opens.
