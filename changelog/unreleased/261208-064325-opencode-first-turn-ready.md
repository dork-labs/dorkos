---
covers:
  - "fix(opencode): a new agent's first OpenCode turn no longer stalls or drops a shell ask"
---

### Fixed

- A new OpenCode agent's first message no longer waits minutes in silence and then fails. OpenCode installs a support package the first time it opens a folder, and that install used to run inside the first turn. DorkOS now runs it before OpenCode starts.
- When OpenCode is slow to get ready, the chat now says "OpenCode is getting ready. The first message can take a few minutes." If it still isn't ready after 10 minutes, the turn ends and asks you to check your connection, then send it again.
- Stopping an OpenCode turn while it is still getting ready now stops it for good. Before, the message could still be sent later to a chat nobody was watching, and a request to run a command waited forever with no answer.
