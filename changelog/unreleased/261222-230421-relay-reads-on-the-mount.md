---
covers:
  - "feat(api): Relay's message reads, mailboxes, dead-letter reads and four connection doors move onto the capability mount (DOR-4978)"
  - 'feat(api): fourteen Relay routes move onto the capability mount (DOR-4978)'
---

### Changed

- Relay's message lists, mailboxes, dead letters, delivery traces and counts, and four chat connection actions (re-read the saved connections, turn one off, its event log and the chats it has seen) now go through the same door as DorkOS's other actions. The addresses, who may call them and the answers stay the same, with Relay on or off.
- In the API document, fourteen operation names change: `relay.listMessages` is now `relay.list_messages`, `relay.getMessages` is `relay.get_message`, `relay.getMessagesTrace` is `relay.get_message_trace`, `relay.getConversations` is `relay.list_exchanges`, `relay.listEndpoints` is `relay.list_mailboxes`, `relay.createEndpoints` is `relay.add_mailbox`, `relay.getDeadLetters` is `relay.list_dead_letters`, `relay.getDeadLettersAggregated` is `relay.group_dead_letters`, `relay.getMetrics` is `relay.get_bus_metrics`, `relay.getTraceMetrics` is `relay.get_delivery_metrics`, `relay.createAdaptersReloads` is `relay.reload_connections`, `relay.deleteAdaptersEnabled` is `relay.turn_off_connection`, `relay.listAdaptersEvents` is `relay.list_connection_events` and `relay.listAdaptersChats` is `relay.list_connection_chats`. A generated client needs regenerating.
