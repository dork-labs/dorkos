---
covers:
  - 'fix(sessions): a chat with a job in the heavy-job line keeps its place'
---

### Fixed

- A chat with a background job waiting for its turn, or already running, is no longer the first one closed when another chat needs room. Before, the job stopped with the chat and had to start again at the back of the line
