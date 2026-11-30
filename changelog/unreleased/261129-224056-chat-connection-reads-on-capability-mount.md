---
covers:
  - 'feat(api): five chat-connection reads move onto the capability mount (DOR-4978)'
  - 'refactor(server): the MCP-server-management deps move out of the capabilities step'
---

### Changed

- Five reads about your chat apps now come from the same place as DorkOS's other reads: the list of chat connections, the kinds you can set up, one connection, the list of chat routes, and one chat route. Their addresses, answers and readers are the same. Two of them were missing from the API document before.
- In the API document, these reads have new operation names: `relay.listAdapters` is now `relay.list_connections`, `relay.listAdaptersCatalog` is now `relay.list_connection_kinds` and `relay.listBindings` is now `relay.list_chat_routes`. A generated client needs regenerating.
- The API document now lists `queuedMessages` in a connection's status, as the answer already carries it.
- With chat apps turned off, these five addresses now answer that they aren't on this computer, still with a 404.
