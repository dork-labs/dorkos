---
covers:
  - "feat(api): a person's changes to a room's files move onto the capability mount"
  - 'fix(api): room file writes run only on the home, and two operations stay stable'
  - "fix(server): a room's file changes answer alike on the path and by id"
---

### Changed

- Saving, moving and deleting a room's files, keeping a file from the chat, and dealing with changes made outside DorkOS now go through the same door as DorkOS's other actions. Nothing changes in a room. The activity log names who did each one and in which room, never the file.
- In the API document, `rooms.updateFilesContent` is now `rooms.save_file`, `rooms.createFilesFromAttachment` is now `rooms.create_file_from_attachment` and `rooms.createRepoMainRepair` is now `rooms.repair_files`. A generated client needs regenerating.
