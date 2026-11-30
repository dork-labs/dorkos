---
covers:
  - 'feat(fleet): account moves and resumes start through the turn port (DOR-5511)'
  - 'fix(fleet): the resume mark comes from its owner; the contract proof uses a real chat (DOR-5511)'
---

### Changed

- When an account runs out of usage and DorkOS resumes a chat by itself after the reset, the resume now waits its turn if the computer is already running as many chats as it allows, then starts on its own. Before, it tried again every minute. If DorkOS restarts while it waits, the resume is kept and runs once. If you continue or cancel the chat first, the waiting resume is dropped. (DOR-5511)
