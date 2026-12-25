---
covers:
  - 'feat(api): remote access setup, mode, close and turning off your own tunnel move onto the capability mount (DOR-4978)'
  - "feat(api): remote access and a connection's event subscriptions move onto the capability mount (DOR-4978, DOR-5520)"
  - "fix(api): turning remote access off finds the tunnel first, and a connection's event source counts as outside text (DOR-4978)"
  - "fix(api): a connection's notification doors answer the connector store's 503 first, like every other connection door (DOR-4978)"
  - 'feat(api): a capability can hold "Confirm it''s you" through the hand routes'' own hold helpers and answer its route''s own 400; spending writes move onto the mount (DOR-4978)'
  - "fix(api): a step-up hold keeps only the input's hash; spending writes pin every caller kind (DOR-4978)"
  - 'feat(api): a capability can require a person at this computer in its own words; the backups list moves onto the mount (DOR-4978)'
  - "fix(client): the backups list reads the mount's answer as its own shape (DOR-4978)"
---

### Changed

- Starting remote access setup, choosing how this computer is reached, closing managed remote access and turning off your own tunnel now go through the same door as DorkOS's other actions. Nothing changes for you: the addresses, who may do them, "Confirm it's you" and every answer are the same.
- A connected app's updates in Settings work the same way now too: seeing what updates an app offers, the ones you set up, where they come in, and removing one. Only you can do these, as before.
- In the API document, eight operation names change: `remoteAccess.createEnrolment` is now `remote-access.start_setup`, `remoteAccess.createMode` is `remote-access.select_mode`, `remoteAccess.createClosures` is `remote-access.close`, `tunnel.delete` is `tunnel.close_tunnel`, `connectors.listConnectionsEventsDefinitions` is `connectors.list_event_definitions`, `connectors.listConnectionsEventsSubscriptions` is `connectors.list_event_subscriptions`, `connectors.getConnectionsEventsSource` is `connectors.get_event_source`, and `connectors.deleteConnectionsEventsSubscriptions` is `connectors.remove_event_subscription`. A generated client needs regenerating.
