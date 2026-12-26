---
covers:
  - 'fix(relay): hardening for replies to outside chats'
---

### Changed

- When you send a message through `POST /api/relay/messages`, only you and your agents can have the answer sent to a chat outside DorkOS, such as Telegram or Slack. Any other program gets a `403`, and so does an API key at any level. Leave `replyTo` out, or use an address of your own such as `relay.inbox.my-script`.
