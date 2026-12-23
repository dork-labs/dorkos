---
covers:
  - 'fix(chats): a chat with messages still waiting no longer reads as done'
  - 'fix(chats): stopping a chat with nothing running no longer throws away its waiting messages'
  - 'fix(chats): waiting messages keep a chat running, and an idle stop drops nothing'
  - "fix(chats): keep a stop's withdraw of unstarted hand-overs; fit the ratchets"
---

### Fixed

- When an agent finished a reply but its helpers kept working, messages sent to it could wait hours for that work. All that time the chat said it was done. Another agent reading "done" could stop the chat, and the stop threw away every waiting message. Now a chat with messages still waiting says it is running until they start.
- Stopping a chat with nothing running reported that nothing was stopped, but it still threw away the messages other agents had sent it. Now a stop with nothing to stop changes nothing.
