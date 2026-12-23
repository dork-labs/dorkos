---
covers:
  - 'feat(api): remote access setup, mode, close and turning off your own tunnel move onto the capability mount (DOR-4978)'
---

### Changed

- Starting remote access setup, choosing how this computer is reached, closing managed remote access and turning off your own tunnel now go through the same door as DorkOS's other actions. Nothing changes for you: the addresses, who may do them, "Confirm it's you" and every answer are the same.
- In the API document, four operation names change: `remoteAccess.createEnrolment` is now `remote-access.start_setup`, `remoteAccess.createMode` is `remote-access.select_mode`, `remoteAccess.createClosures` is `remote-access.close`, and `tunnel.delete` is `tunnel.close_tunnel`. A generated client needs regenerating.
