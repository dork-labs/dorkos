---
covers:
  - 'feat(api): turning a chat connection back on and taking back a confirm move onto the capability mount (DOR-4978)'
---

### Changed

- Turning a chat connection back on, and taking back a confirm of its settings, now go through the same door as DorkOS's other actions. The addresses, who may do it, when "Confirm it's you" asks, and every answer stay the same. One small change: an agent whose permission level is capped at read-only is now refused turning a connection back on, even when it is on already.
- In the API document, `relay.enable_adapter` is now `relay.turn_on_connection`, and `relay.deleteAdaptersConfirmReferences` is now `relay.withdraw_setting_confirmation`. A generated client needs regenerating.
