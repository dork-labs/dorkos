---
covers:
  - 'docs(changelog): name the API operation ids that changed'
---

### Note for people upgrading

- If you generate a client from DorkOS's API document, eleven operation ids have new names, so regenerate it and update the method names you call. The paths stay the same:
  - `connectors.createConnectionsEventsSubscriptions` is now `connectors.add_event_subscription`
  - `sessions.createContinue` is now `sessions.continue`
  - `sessions.createWait` is now `sessions.wait_for_reset`
  - `sessions.reloadPlugins` is now `sessions.reload_plugins`
  - `sessions.createProcessSwitch` is now `sessions.switch_now`
  - `sessions.listCanvas` is now `sessions.list_canvas`
  - `sessions.createCanvas` is now `sessions.open_canvas_document`
  - `sessions.getCanvas` is now `sessions.read_canvas_document`
  - `sessions.updateCanvas` is now `sessions.update_canvas_document`
  - `sessions.deleteCanvas` is now `sessions.close_canvas_document`
  - `sessions.createCanvasEditing` is now `sessions.set_canvas_editing`
