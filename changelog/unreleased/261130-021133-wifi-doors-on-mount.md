---
covers:
  - 'feat(api): marking the Inbox read, push devices, crash reports and the port check move onto the capability mount, keeping their Wi-Fi reach'
  - 'fix(api): the reviewed network list names the six handler-rules doors, and the CORS tests serve the moved crash intake'
---

### Changed

- Marking your Inbox read, adding or removing a device for push notifications, sending a crash report and checking whether a dev server is running all work as before, from Wi-Fi too, with the same answers and messages. They now go through the same door as DorkOS's other actions.
- An agent whose access was turned off is now refused on these four actions, with a clear refusal that its permissions block them. Before, it got a different refusal on some and could still send a crash report or check a port.
