---
covers:
  - "feat(runs): an agent's chat whose account is out goes on in a new chat on another account"
---

### Added

- When an agent's chat is on an account that is out of usage or signed out, the agent's next message there now goes on in a new chat on another account instead of stopping. The new chat starts with a summary of the old one, and both chats link to each other. This covers a message one agent sends another and a scheduled task that picks up its chat again. A chat never changes account in place, and nothing moves onto your main sign-in unless you allowed it. (DOR-5190)
