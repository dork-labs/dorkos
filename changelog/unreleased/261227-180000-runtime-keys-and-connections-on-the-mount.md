---
covers:
  - 'feat(api): runtime keys and five connected-app changes move onto the capability mount'
---

### Changed

- These go through the same door as DorkOS's other actions, at the same addresses: saving and trying a runtime's key, saving a key for reaching apps, saving an app's signing secret, letting agents write back to an app without asking, cancelling a waiting action, and asking for an account review.
- An API key at **Act** can cancel an action waiting in a connected app. At **Ask first** it has to wait for your yes: the answer is `202` with `status: "approval_required"`, and the cancel happens only once you approve and the key sends the call again. The action itself still runs when its 60 seconds are up, so both must happen before then. You can also press Cancel on its notification. The card names the action, its app and the agent that asked for it. At **Read only** it gets a `403`.
- The audit log names each of these by its capability, as `capability.invoked`, or `capability.failed` when the action refuses once it runs. No row carries a key.

### Note for people upgrading

- An API key needs **Full autonomy** to try a runtime's key or ask for an account review. A key at any other level gets a `403`. To let a script do this, open Settings → Login & security → Programs and set its key to Full autonomy.
- If you filter the audit log for these actions, filter on `capability.invoked` and `capability.failed`.
- If you generate a client from DorkOS's API document, regenerate it and update the method names you call. The paths stay the same. Five operation ids have new names (old → new):
  - `connectors.updateConnectionsEventsSource` → `connectors.configure_event_source`
  - `connectors.updateConnectionsWritesBack` → `connectors.set_writes_back`
  - `connectors.cancel_hold` → `connectors.cancel_held_action`
  - `connectors.updateProvidersCredential` → `connectors.save_provider_key`
  - `connectors.createReviews` → `connectors.request_review`
