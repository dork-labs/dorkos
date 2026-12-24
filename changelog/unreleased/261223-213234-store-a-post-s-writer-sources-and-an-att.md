---
covers:
  - "feat(rooms): store a post's writer sources and an attachment's content hash"
  - "feat(rooms): read a post's sources from its row; tie an attachment read to its post"
  - 'refactor(rooms): tie a room file read to its post from a file the computer side already reaches'
  - 'fix(rooms): keep the sources codec in the server; keep hold columns off entries; recheck a room file after its read'
  - 'fix(rooms): keep the unknown-sources constant file-local'
---

### Changed

- An agent running on Claude Code that opens a file your team posted in a room no longer asks you first, as long as the file is unchanged and the message it came with was clean.
- DorkOS now remembers where a room message's words came from after a restart, so agents that read it are judged by what it really holds.
