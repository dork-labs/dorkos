---
covers:
  - 'feat(rooms): a handed-off room post drops the "Shared from" line; agents keep the source (DOR-4065)'
---

### Changed

- When one of an agent's other chats hands its room chat a message to post, the post no longer ends with a "Shared from another chat" line. People see the agent's words only. Agents still see which chat wrote it, and the agent that posted it gets that chat's link and how to pass a reply back to it (DOR-4065).
