---
covers:
  - 'feat(api): read one message sent to the calling chat, with the sender DorkOS recorded (DOR-3040)'
---

### Added

- A script an agent runs can check who sent a message to its chat, instead of trusting the message's words. `dorkos call chat.view_received_message --input '{"messageId":"…"}'` (or `GET /api/chat-messages/{messageId}`) answers one message sent to the calling chat, with the sending agent's id as DorkOS recorded it. Only the chat's own turn can ask; every other caller is refused, and an id that isn't a message to that chat reads as not found (DOR-3040).
