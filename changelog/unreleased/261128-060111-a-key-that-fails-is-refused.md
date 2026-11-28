---
covers:
  - 'chore(server): a presented key is always checked, and the server sets who is calling (DOR-5313)'
---

### Changed

- With login off, a script that sends an API key DorkOS can't use (one you revoked or turned off, one that expired, or one it never made) is now refused, instead of being treated as you. Make a new key in Settings, under Login & security, and use that. (DOR-5313)
- The audit log now names the program when a script calls with one of your API keys, instead of recording the call as yours. (DOR-5313)

### Note for people upgrading

- If a script or the command line stops working with "did not accept your API key" after this update, its key no longer works. Scripts with a working key are not affected. (DOR-5313)
