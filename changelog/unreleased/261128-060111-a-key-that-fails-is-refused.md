---
covers:
  - "chore(db): a program's row and the legacy key's mark, and the audit log's program actor (DOR-5313)"
  - 'chore(server): a presented key is always checked, and the server sets who is calling (DOR-5313)'
  - "chore(server): one rule for what a request presents, and the review round's fixes (DOR-5313)"
  - 'chore(server): a production server answers 404 at the test doors, and program fixtures name their key (DOR-5313)'
---

### Changed

- With login off, a request that sends an API key must now send a working one, as `Authorization: Bearer <key>`. A key DorkOS can't use (one you revoked or turned off, one that expired, one it never made), a key sent in an `X-Api-Key` header, another scheme such as `Token`, or a malformed value now gets 401 instead of being treated as you. (DOR-5313)
- With login off, a script with a working key is now a program, not you, so it no longer sees what only you see, such as owner-only updates on the live event stream. (DOR-5313)
- The audit log now names the program when a script calls with one of your API keys, instead of recording the call as yours. (DOR-5313)

### Fixed

- Behind a tunnel that asks for a password, your browser's tunnel sign-in no longer counts as a script. You can now do the things only you can do, such as changing settings or answering a "Confirm it's you" prompt. (DOR-5313)

### Note for people upgrading

- If a script or the command line starts getting "did not accept your API key", check that it sends a working key as `Authorization: Bearer <key>`. Make a new key in Settings, under Login & security, if you need one. (DOR-5313)
