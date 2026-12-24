---
covers:
  - "feat(api): saving a reviewed canvas file moves to the review's own path and onto the capability mount (DOR-4978)"
---

### Changed

- Putting a reviewed file back in a member's working copy moved, from `PUT /api/rooms/{id}/canvas/{documentId}/diff` to `PUT /api/rooms/{id}/canvas/documents/{documentId}/diff`, the same address that reads the review. Who may do it and what it answers stay the same. Each save now also leaves a line in the audit log naming who did it, the room and the document, even when it is refused.
- In the API document, `rooms.updateCanvasDiff` is now `rooms.update_canvas_diff`. A generated client needs regenerating.
