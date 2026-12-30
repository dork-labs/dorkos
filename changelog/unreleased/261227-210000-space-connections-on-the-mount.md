---
covers:
  - 'feat(api): space connections move onto the capability mount'
---

### Changed

- Connecting to a space, disconnecting, and the order your spaces show in go through the same door as DorkOS's other actions. Only you can use them: an agent or an API key is refused. Connecting asks you to confirm it's you.

### Note for people upgrading

- To cancel a pending space connection through the API, use `DELETE /api/community-connections/{ref}/pairing`. It replaces `POST /api/community-connections/{ref}/cancel`.
- To move a space up or down through the API, use `PATCH /api/community-connections/navigation/order`. It replaces `POST /api/community-connections/navigation/move`.
- If you generate a client from DorkOS's API document, regenerate it and update the method names you call. Twelve operation ids have new names (old → new):
  - `communityConnections.list` → `space-connections.list`
  - `communityConnections.create` → `space-connections.connect`
  - `communityConnections.get` → `space-connections.get`
  - `communityConnections.poll` → `space-connections.poll`
  - `communityConnections.cancel` → `space-connections.cancel_pairing`
  - `communityConnections.getDisconnectImpact` → `space-connections.get_disconnect_impact`
  - `communityConnections.delete` → `space-connections.disconnect`
  - `communityConnections.getNavigation` → `space-connections.get_navigation`
  - `communityConnections.moveNavigation` → `space-connections.move_in_navigation`
  - `communityConnections.updateNavigationInstallation` → `space-connections.save_last_page`
  - `communityConnections.updateNavigationDestination` → `space-connections.save_last_room`
  - `communityConnections.getNavigationDestination` → `space-connections.get_last_room`
